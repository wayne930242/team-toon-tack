/**
 * GitLab plain issues of one project, through the REST API v4
 * (lib/adapters/forge). Reads are here; writes are in gitlab-writes.ts and
 * the claim in forge/claim.ts. A ticket is the issue's IID, never its
 * global id; the project is named by its URL-encoded path (nested groups
 * included). Incidents, test cases, and tasks are not tickets: they are
 * dropped from lists and refused by number. Merge requests live apart
 * from issues at GitLab, so an issue number never names one. Absent is not
 * failed: a 404 on an issue is null, every other failure throws.
 */
import type { UserConfig } from "../../utils.js";
import type { ForgeClaimIssue } from "./forge/claim.js";
import { ForgeLabelApi } from "./forge/labels.js";
import { forgeIssueFilter } from "./forge/list.js";
import { quickActionRefusal } from "./forge/quick-actions.js";
import {
	type ForgeLabels,
	forgeStatuses,
	forgeStatusOf,
} from "./forge/status-map.js";
import {
	type ForgeRepo,
	issueNumberOf,
	notPlainIssue,
	parseForgeTicket,
} from "./forge/ticket-ref.js";
import { type ForgeTransport, fetchAllPages } from "./forge/transport.js";
import {
	assigneeLogins,
	type GlIssue,
	type GlNote,
	type GlProject,
	type GlUser,
	gitlabOk,
} from "./gitlab-types.js";
import * as writes from "./gitlab-writes.js";
import type {
	ClaimOutcome,
	CreateIssueOptions,
	GetIssuesOptions,
	InitData,
	PullRequestState,
	SourceComment,
	SourceCycle,
	SourceIssue,
	SourceLabel,
	SourceStatus,
	SourceTeam,
	SourceUser,
	SourceWrite,
	TaskSourceAdapter,
	UpdateIssueFields,
} from "./types.js";

export class GitLabAdapter implements TaskSourceAdapter {
	readonly type = "gitlab" as const;
	readonly supportsEstimate = false;

	private labelList: Promise<SourceLabel[]> | undefined;

	constructor(
		private readonly repo: ForgeRepo,
		private readonly labels: ForgeLabels,
		private readonly transport: ForgeTransport,
		private readonly users: Record<string, UserConfig> = {},
		/** source.gitlab.multi_assignee: an issue keeps several assignees */
		private readonly multiAssignee = false,
	) {}

	/** What the writes (gitlab-writes.ts) work through. */
	private get writeContext(): writes.GitLabWriteContext {
		return {
			repo: this.repo,
			labels: this.labels,
			transport: this.transport,
			users: this.users,
			multiAssignee: this.multiAssignee,
			base: this.base,
			readRaw: (iid) => this.readRaw(iid),
			toIssue: (raw) => this.toIssue(raw),
			repoLabels: () => {
				this.labelList ??= this.getLabels(this.repo.project);
				return this.labelList;
			},
		};
	}

	private get base(): string {
		return `projects/${encodeURIComponent(this.repo.project)}`;
	}

	/** The project, as the login reads it; one it cannot read throws. */
	async readProject(): Promise<GlProject> {
		const response = await this.transport.request("GET", this.base);
		return gitlabOk(
			response,
			`reading ${this.repo.project} on ${this.repo.host} (does this login have access?)`,
		) as GlProject;
	}

	/**
	 * True when the login can read the project. A project it cannot read
	 * throws, naming it: it is never reported as "not found".
	 */
	async validateConnection(): Promise<void> {
		await this.readProject();
	}

	/** The user the transport is authenticated as. */
	async currentLogin(): Promise<GlUser> {
		return gitlabOk(
			await this.transport.request("GET", "user"),
			"reading the logged-in user",
		) as GlUser;
	}

	/**
	 * Whether the project's namespace is on a plan whose issues keep several
	 * assignees. GitLab shows the plan only to some members; unknown is
	 * false, so a claim never replaces an assignee it could not keep.
	 */
	async multiAssigneePlan(project: GlProject): Promise<boolean> {
		const id = project.namespace?.id;
		if (id === undefined) return false;
		const response = await this.transport.request("GET", `namespaces/${id}`);
		if (response.status < 200 || response.status >= 300) return false;
		const plan = (response.body as { plan?: unknown } | null)?.plan;
		return typeof plan === "string" && plan !== "" && plan !== "free";
	}

	async getTeams(): Promise<SourceTeam[]> {
		const project = await this.readProject();
		const name = this.repo.project.split("/").pop() ?? this.repo.project;
		return [{ id: String(project.id), name }];
	}

	/** The project's users (members, inherited ones too), by username. */
	async getUsers(_teamId: string): Promise<SourceUser[]> {
		const users = await fetchAllPages<GlUser>(
			this.transport,
			`${this.base}/users`,
			"listing the project's users",
		);
		return users.map((user) => ({
			id: String(user.id),
			login: user.username,
			displayName: user.name || user.username,
		}));
	}

	async getStatuses(_teamId: string): Promise<SourceStatus[]> {
		return forgeStatuses(this.labels);
	}

	async getLabels(_teamId: string): Promise<SourceLabel[]> {
		return new ForgeLabelApi(this.repo, this.transport).list();
	}

	async getCurrentCycle(_teamId: string): Promise<SourceCycle | null> {
		return null;
	}

	/**
	 * Plain issues by status, label, assignee username, and text in the title
	 * or description; other issue types are dropped. Every page is read, up
	 * to `limit` issues.
	 */
	async getIssues(options: GetIssuesOptions): Promise<SourceIssue[]> {
		const filter = forgeIssueFilter(options, forgeStatuses(this.labels));
		const { state, onlyAssignee, unassigned, needLabels } = filter;
		const plain = (raw: GlIssue) => (raw.issue_type ?? "issue") === "issue";
		const matching = (items: GlIssue[]) =>
			items
				.filter(plain)
				.map((raw) => this.toIssue(raw))
				.filter(filter.keep);
		const query = [
			`state=${state === "open" ? "opened" : state}`,
			"issue_type=issue",
			...(onlyAssignee
				? [`assignee_username=${encodeURIComponent(onlyAssignee)}`]
				: []),
			...(unassigned ? ["assignee_id=None"] : []),
			...(needLabels.length > 0
				? [`labels=${needLabels.map(encodeURIComponent).join(",")}`]
				: []),
			...(options.text
				? [`search=${encodeURIComponent(options.text)}`, "in=title,description"]
				: []),
		].join("&");
		const raw = await fetchAllPages<GlIssue>(
			this.transport,
			`${this.base}/issues?${query}`,
			"listing issues",
			{ until: (items) => filter.enough(matching(items).length) },
		);
		return filter.take(matching(raw));
	}

	/**
	 * One issue with its comments (notes GitLab wrote itself left out), by
	 * IID. Null when the project has no such issue; another kind is refused.
	 */
	async getIssue(issueId: string): Promise<SourceIssue | null> {
		const iid = this.iidOf(issueId);
		const raw = await this.readRaw(iid);
		if (!raw) return null;
		const issue = this.toIssue(raw);
		const notes = await fetchAllPages<GlNote>(
			this.transport,
			`${this.base}/issues/${iid}/notes?sort=asc&order_by=created_at`,
			`listing the comments of #${iid}`,
		);
		issue.comments = notes
			.filter((note) => !note.system)
			.map(
				(note): SourceComment => ({
					id: String(note.id),
					body: note.body ?? "",
					createdAt: note.created_at,
					user: note.author?.username,
				}),
			);
		return issue;
	}

	/**
	 * The issue without its notes, as GitLab has it now; null when the
	 * project has no such issue. An incident or task throws.
	 */
	async readRaw(iid: number): Promise<GlIssue | null> {
		const response = await this.transport.request(
			"GET",
			`${this.base}/issues/${iid}`,
		);
		if (response.status === 404) return null;
		const raw = gitlabOk(response, `reading issue #${iid}`) as GlIssue;
		const kind = raw.issue_type ?? "issue";
		if (kind !== "issue") {
			throw new Error(`${this.repo.key}-${iid} ${notPlainIssue(kind)}.`);
		}
		return raw;
	}

	/** An issue by its ticket id (SKALD-42) or IID; never the search API. */
	async searchIssue(identifier: string): Promise<SourceIssue | null> {
		return this.getIssue(identifier);
	}

	async getInitData(_teamId?: string): Promise<InitData> {
		const [teams, users, labels] = await Promise.all([
			this.getTeams(),
			this.getUsers(this.repo.project),
			this.getLabels(this.repo.project),
		]);
		return { teams, users, labels, statuses: forgeStatuses(this.labels) };
	}

	updateIssueStatus(sourceId: string, statusId: string): Promise<SourceWrite> {
		return writes.updateIssueStatus(this.writeContext, sourceId, statusId);
	}

	refuseText(body: string): string | undefined {
		return quickActionRefusal(body);
	}

	addComment(sourceId: string, body: string): Promise<SourceWrite> {
		return writes.addComment(this.writeContext, sourceId, body);
	}

	createIssue(
		options: CreateIssueOptions,
	): Promise<SourceWrite & { issue?: SourceIssue }> {
		return writes.createIssue(this.writeContext, options);
	}

	updateIssue(
		sourceId: string,
		fields: UpdateIssueFields,
	): Promise<SourceWrite> {
		return writes.updateIssue(this.writeContext, sourceId, fields);
	}

	claimIssue(
		issue: Pick<SourceIssue, "id" | "sourceId">,
		me: string,
	): Promise<ClaimOutcome> {
		return writes.claimIssue(this.writeContext, issue, me);
	}

	claimTargetOf(
		sourceId: string,
		me: string,
	): Promise<{ issue: ForgeClaimIssue; label: string }> {
		return writes.claimTargetOf(this.writeContext, sourceId, me);
	}

	pullRequestOf(number: number): Promise<PullRequestState | null> {
		return writes.pullRequestOf(this.writeContext, number);
	}

	readPullBody(number: number): Promise<string | null> {
		return writes.readPullBody(this.writeContext, number);
	}

	writePullBody(number: number, body: string): Promise<void> {
		return writes.writePullBody(this.writeContext, number, body);
	}

	cancelIssue(sourceId: string): Promise<SourceWrite> {
		return writes.cancelIssue(this.writeContext, sourceId);
	}

	/** The IID an id names; another project's id throws. */
	private iidOf(issueId: string): number {
		if (/^\d+$/.test(issueId)) return Number(issueId);
		const parsed = parseForgeTicket(issueId, this.repo);
		if (!parsed.ok) throw new Error(parsed.reason);
		const iid = issueNumberOf(parsed.id);
		if (iid === undefined) throw new Error(`No issue number in ${issueId}.`);
		return iid;
	}

	private toIssue(raw: GlIssue): SourceIssue {
		const labels = raw.labels ?? [];
		const status = forgeStatusOf({ state: raw.state, labels }, this.labels);
		const assignees = raw.assignees ?? (raw.assignee ? [raw.assignee] : []);
		return {
			id: `${this.repo.key}-${raw.iid}`,
			sourceId: String(raw.iid),
			title: raw.title,
			description: raw.description ?? undefined,
			status: status.name,
			statusId: status.id,
			statusType: status.type,
			createdAt: raw.created_at,
			dueDate: raw.due_date ?? undefined,
			assigneeId: assignees[0] ? String(assignees[0].id) : undefined,
			assignees: assigneeLogins(raw),
			ref: {
				provider: "gitlab",
				host: this.repo.host,
				project: this.repo.project,
				number: raw.iid,
			},
			priority: 0,
			labels,
			url: raw.web_url,
		};
	}
}
