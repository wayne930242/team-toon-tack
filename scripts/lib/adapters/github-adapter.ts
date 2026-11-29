/**
 * GitHub issues of one repository, through the REST API (lib/adapters/forge).
 * Reads are here; writes are in github-writes.ts and the claim in
 * forge/claim.ts. Pull requests share the issue numbers: they are filtered
 * out of lists and refused as tickets. Absent is not failed: a 404 on an
 * issue is null, every other failure throws.
 */
import type { UserConfig } from "../../utils.js";
import {
	type ForgeLabels,
	forgeStatuses,
	forgeStatusOf,
} from "./forge/status-map.js";
import {
	type ForgeRepo,
	issueNumberOf,
	parseForgeTicket,
} from "./forge/ticket-ref.js";
import {
	expectOk,
	type ForgeResponse,
	type ForgeTransport,
	fetchAllPages,
} from "./forge/transport.js";
import {
	assigneeLogins,
	type GhComment,
	type GhIssue,
	type GhLabel,
	type GhUser,
	labelName,
} from "./github-types.js";
import * as writes from "./github-writes.js";
import type {
	ClaimOutcome,
	CreateIssueOptions,
	GetIssuesOptions,
	InitData,
	SourceComment,
	SourceCycle,
	SourceIssue,
	SourceLabel,
	SourceStatus,
	SourceTeam,
	SourceUser,
	TaskSourceAdapter,
	UpdateIssueFields,
} from "./types.js";

const ok = (response: ForgeResponse, what: string) =>
	expectOk(response, what, "GitHub");

export class GitHubAdapter implements TaskSourceAdapter {
	readonly type = "github" as const;
	readonly supportsEstimate = false;

	private labelList: Promise<SourceLabel[]> | undefined;

	constructor(
		private readonly repo: ForgeRepo,
		private readonly labels: ForgeLabels,
		private readonly transport: ForgeTransport,
		private readonly users: Record<string, UserConfig> = {},
	) {}

	/** What the writes (github-writes.ts) work through. */
	private get writeContext(): writes.GitHubWriteContext {
		return {
			repo: this.repo,
			labels: this.labels,
			transport: this.transport,
			users: this.users,
			readRaw: (number) => this.readRaw(number),
			toIssue: (raw) => this.toIssue(raw),
			repoLabels: () => {
				this.labelList ??= this.getLabels(this.repo.project);
				return this.labelList;
			},
		};
	}

	private get base(): string {
		return `repos/${this.repo.project}`;
	}

	/**
	 * True when the login can read the repo. A repo it cannot read throws,
	 * naming the repo: it is never reported as "not found".
	 */
	async validateConnection(): Promise<boolean> {
		const response = await this.transport.request("GET", this.base);
		ok(
			response,
			`reading ${this.repo.project} on ${this.repo.host} (does this login have access?)`,
		);
		return true;
	}

	/** The login the transport is authenticated as. */
	async currentLogin(): Promise<GhUser> {
		const body = ok(
			await this.transport.request("GET", "user"),
			"reading the logged-in user",
		);
		return body as GhUser;
	}

	async getTeams(): Promise<SourceTeam[]> {
		await this.validateConnection();
		const name = this.repo.project.split("/").pop() ?? this.repo.project;
		return [{ id: this.repo.project, name }];
	}

	/** The repo's assignable users, by login. */
	async getUsers(_teamId: string): Promise<SourceUser[]> {
		const users = await fetchAllPages<GhUser>(
			this.transport,
			`${this.base}/assignees`,
			"listing assignable users",
		);
		return users.map((user) => ({
			id: String(user.id),
			login: user.login,
			displayName: user.login,
		}));
	}

	async getStatuses(_teamId: string): Promise<SourceStatus[]> {
		return forgeStatuses(this.labels);
	}

	async getLabels(_teamId: string): Promise<SourceLabel[]> {
		const labels = await fetchAllPages<GhLabel>(
			this.transport,
			`${this.base}/labels`,
			"listing labels",
		);
		return labels.map((label) => ({
			id: String(label.id),
			name: label.name,
			color: label.color ? `#${label.color}` : undefined,
		}));
	}

	async getCurrentCycle(_teamId: string): Promise<SourceCycle | null> {
		return null;
	}

	/**
	 * Issues by status, label, and assignee login; pull requests are
	 * dropped. Every page is read, up to `limit` issues.
	 */
	async getIssues(options: GetIssuesOptions): Promise<SourceIssue[]> {
		const statuses = forgeStatuses(this.labels);
		const wanted = options.statusNames?.filter(Boolean);
		const closedWanted =
			!wanted ||
			statuses.some(
				(s) =>
					wanted.includes(s.name) &&
					(s.type === "completed" || s.type === "canceled"),
			);
		const lower = (values: string[] | undefined) =>
			new Set((values ?? []).map((v) => v.toLowerCase()));
		const labelNames = lower(options.labelNames);
		const excluded = lower(options.excludeLabels);
		const assignees = lower(options.assigneeEmails);
		const limit = options.limit ?? Number.POSITIVE_INFINITY;

		const keep = (issue: SourceIssue): boolean => {
			if (issue.isPullRequest) return false;
			if (wanted && !wanted.includes(issue.status)) return false;
			const names = issue.labels.map((l) => l.toLowerCase());
			if (labelNames.size > 0 && !names.some((n) => labelNames.has(n))) {
				return false;
			}
			if (names.some((n) => excluded.has(n))) return false;
			if (
				assignees.size > 0 &&
				!issue.assignees.some((a) => assignees.has(a.toLowerCase()))
			) {
				return false;
			}
			return true;
		};

		const matching = (items: GhIssue[]) =>
			items.map((raw) => this.toIssue(raw)).filter(keep);
		// One login is asked of GitHub; several are matched here
		const [only] = assignees.size === 1 ? [...assignees] : [];
		const byAssignee = only ? `&assignee=${encodeURIComponent(only)}` : "";
		const raw = await fetchAllPages<GhIssue>(
			this.transport,
			`${this.base}/issues?state=${closedWanted ? "all" : "open"}${byAssignee}`,
			"listing issues",
			{ until: (items) => matching(items).length >= limit },
		);
		const found = matching(raw);
		return found.slice(0, limit);
	}

	/**
	 * One issue with its comments, by number. Null when the repo has no
	 * such issue; a pull request's number is refused.
	 */
	async getIssue(issueId: string): Promise<SourceIssue | null> {
		const number = this.numberOf(issueId);
		const raw = await this.readRaw(number);
		if (!raw) return null;
		const issue = this.toIssue(raw);
		const comments = await fetchAllPages<GhComment>(
			this.transport,
			`${this.base}/issues/${number}/comments`,
			`listing the comments of #${number}`,
		);
		issue.comments = comments.map(
			(c): SourceComment => ({
				id: String(c.id),
				body: c.body ?? "",
				createdAt: c.created_at,
				user: c.user?.login,
			}),
		);
		return issue;
	}

	/**
	 * The issue without its comments, as GitHub has it now; null when the
	 * repo has no such issue. A pull request's number throws.
	 */
	async readRaw(number: number): Promise<GhIssue | null> {
		const response = await this.transport.request(
			"GET",
			`${this.base}/issues/${number}`,
		);
		if (response.status === 404 || response.status === 410) return null;
		const raw = ok(response, `reading issue #${number}`) as GhIssue;
		if (raw.pull_request) {
			throw new Error(
				`${this.repo.key}-${number} is a pull request; ttt tickets are issues.`,
			);
		}
		return raw;
	}

	/** An issue by its ticket id (SKALD-42) or number; never the search API. */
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

	updateIssueStatus(
		sourceId: string,
		statusId: string,
	): Promise<{ success: boolean; error?: string }> {
		return writes.updateIssueStatus(this.writeContext, sourceId, statusId);
	}

	addComment(
		sourceId: string,
		body: string,
	): Promise<{ success: boolean; error?: string }> {
		return writes.addComment(this.writeContext, sourceId, body);
	}

	createIssue(
		options: CreateIssueOptions,
	): Promise<{ success: boolean; issue?: SourceIssue; error?: string }> {
		return writes.createIssue(this.writeContext, options);
	}

	updateIssue(
		sourceId: string,
		fields: UpdateIssueFields,
	): Promise<{ success: boolean; error?: string }> {
		return writes.updateIssue(this.writeContext, sourceId, fields);
	}

	claimIssue(
		issue: Pick<SourceIssue, "id" | "sourceId">,
		me: string,
	): Promise<ClaimOutcome> {
		return writes.claimIssue(this.writeContext, issue, me);
	}

	cancelIssue(sourceId: string): Promise<{ success: boolean; error?: string }> {
		return writes.cancelIssue(this.writeContext, sourceId);
	}

	/** The issue number an id names; another repo's id throws. */
	private numberOf(issueId: string): number {
		if (/^\d+$/.test(issueId)) return Number(issueId);
		const parsed = parseForgeTicket(issueId, this.repo);
		if (!parsed.ok) throw new Error(parsed.reason);
		const number = issueNumberOf(parsed.id);
		if (number === undefined) throw new Error(`No issue number in ${issueId}.`);
		return number;
	}

	private toIssue(raw: GhIssue): SourceIssue {
		const labels = (raw.labels ?? []).map(labelName);
		const status = forgeStatusOf(
			{ state: raw.state, stateReason: raw.state_reason, labels },
			this.labels,
		);
		const assignees = raw.assignees ?? (raw.assignee ? [raw.assignee] : []);
		const logins = assigneeLogins(raw);
		return {
			id: `${this.repo.key}-${raw.number}`,
			sourceId: String(raw.number),
			title: raw.title,
			description: raw.body ?? undefined,
			status: status.name,
			statusId: status.id,
			assigneeId: assignees[0] ? String(assignees[0].id) : undefined,
			assignees: logins,
			ref: {
				provider: "github",
				host: this.repo.host,
				project: this.repo.project,
				number: raw.number,
			},
			...(raw.pull_request ? { isPullRequest: true } : {}),
			priority: 0,
			labels,
			url: raw.html_url,
		};
	}
}
