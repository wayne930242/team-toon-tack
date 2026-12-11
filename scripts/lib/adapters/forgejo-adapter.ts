import { failedWrite, TttError } from "../machine/index.js";
import { type ClaimRead, claimOnForge } from "./forge/claim.js";
import {
	type ForgeLabels,
	forgeStatuses,
	forgeStatusOf,
} from "./forge/status-map.js";
import { issueNumberOf } from "./forge/ticket-ref.js";
import { ForgeHttpError } from "./forge/transport.js";
import {
	FORGEJO_LOGIN,
	type ForgejoIdentity,
	type ForgejoRepo,
	parseForgejoTicket,
} from "./forgejo-config.js";
import { ForgejoTransport } from "./forgejo-transport.js";
import {
	type ClaimOutcome,
	detectPriorityFromLabels,
	type InitData,
	type PullRequestState,
	type SourceComment,
	type SourceIssue,
	type SourceLabel,
	type SourceStatus,
	type SourceTeam,
	type SourceUser,
	type SourceWrite,
	type TaskSourceAdapter,
} from "./types.js";

type Row = Record<string, unknown>;
interface User {
	login: string;
	id: number;
}
interface IssueLabel {
	id: number;
	name: string;
	exclusive: boolean;
}
interface Issue {
	id: number;
	repoId: number;
	state: "open" | "closed";
	labels: IssueLabel[];
	assignees: User[];
	title: string;
	body: string;
	url: string;
}

const malformed = () =>
	new TttError(
		"refused",
		"Forgejo returned malformed or off-target data; cannot verify the operation.",
	);
const unsupported = (): SourceWrite => ({
	success: false,
	error:
		"Forgejo only supports standalone issue reads, claims and confirmed handoffs.",
});
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

function row(value: unknown): Row {
	if (!value || typeof value !== "object" || Array.isArray(value))
		throw malformed();
	return value as Row;
}

function text(value: unknown): string {
	if (typeof value !== "string") throw malformed();
	return value;
}

function positive(value: unknown): number {
	if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0)
		throw malformed();
	return value;
}

function user(value: unknown): User {
	const raw = row(value);
	const login = text(raw.login);
	if (!FORGEJO_LOGIN.test(login)) throw malformed();
	return { login, id: positive(raw.id) };
}

function label(value: unknown): IssueLabel {
	const raw = row(value);
	const name = text(raw.name);
	if (
		!name ||
		/\p{Cc}/u.test(name) ||
		(raw.exclusive !== undefined && typeof raw.exclusive !== "boolean")
	)
		throw malformed();
	return { id: positive(raw.id), name, exclusive: raw.exclusive === true };
}

function labels(value: unknown): IssueLabel[] {
	if (!Array.isArray(value)) throw malformed();
	const decoded = value.map(label);
	if (new Set(decoded.map((entry) => entry.id)).size !== decoded.length)
		throw malformed();
	return decoded;
}

function users(value: unknown, first: unknown): User[] {
	if (value == null && first == null) return [];
	if (!Array.isArray(value)) throw malformed();
	const decoded = value.map(user);
	const one = first == null ? undefined : user(first);
	if (
		new Set(decoded.map((u) => u.id)).size !== decoded.length ||
		new Set(decoded.map((u) => u.login.toLowerCase())).size !==
			decoded.length ||
		(one && !decoded.some((u) => u.id === one.id && same(u.login, one.login)))
	)
		throw malformed();
	return decoded;
}

function state(value: unknown): "open" | "closed" {
	if (value !== "open" && value !== "closed") throw malformed();
	return value;
}

function absent(error: unknown): boolean {
	return error instanceof ForgeHttpError && error.status === 404;
}

export class ForgejoAdapter implements TaskSourceAdapter {
	readonly type = "forgejo" as const;
	readonly supportsEstimate = false;
	private readonly api: ForgejoTransport;
	private readonly root: string;
	private handoffActor?: User;

	constructor(
		private readonly repo: ForgejoRepo,
		private readonly mapping: ForgeLabels,
	) {
		this.api = new ForgejoTransport(repo);
		this.root = `repos/${repo.project}`;
	}

	private number(ticket: string): number {
		const input = parseForgejoTicket(ticket, this.repo);
		if (!input.ok) throw new TttError("refused", input.reason);
		return issueNumberOf(input.id) as number;
	}

	private path(number: number): string {
		return `${this.root}/issues/${number}`;
	}

	private issueUrl(number: number): string {
		return `${this.repo.origin}/${this.repo.project}/issues/${number}`;
	}

	private matchesIssueUrl(value: unknown, number: number): boolean {
		const actual = text(value);
		return same(actual, this.issueUrl(number));
	}

	private decodeIssue(value: unknown, number: number): Issue | null {
		const raw = row(value);
		const repo = row(raw.repository);
		if (
			positive(raw.number) !== number ||
			!same(text(repo.full_name), this.repo.project)
		)
			throw malformed();
		if (raw.pull_request != null) {
			row(raw.pull_request);
			return null;
		}
		if (!this.matchesIssueUrl(raw.html_url, number)) throw malformed();
		return {
			id: positive(raw.id),
			repoId: positive(repo.id),
			state: state(raw.state),
			labels: labels(raw.labels),
			assignees: users(raw.assignees, raw.assignee),
			title: text(raw.title),
			body: text(raw.body),
			url: this.issueUrl(number),
		};
	}

	private async read(number: number): Promise<Issue | null> {
		try {
			return this.decodeIssue(
				await this.api.request("GET", this.path(number), 200),
				number,
			);
		} catch (error) {
			if (absent(error)) return null;
			throw error;
		}
	}

	private comment(
		value: unknown,
		number: number,
	): { comment: SourceComment; author?: User } {
		const raw = row(value);
		if (
			!this.matchesIssueUrl(raw.issue_url, number) ||
			(raw.pull_request_url !== undefined && raw.pull_request_url !== "")
		)
			throw malformed();
		const when = text(raw.created_at);
		if (!Number.isFinite(Date.parse(when))) throw malformed();
		// Imported comments and deleted users cannot authenticate a ttt block.
		if (
			raw.original_author_id !== undefined &&
			(typeof raw.original_author_id !== "number" ||
				!Number.isSafeInteger(raw.original_author_id) ||
				raw.original_author_id < 0)
		)
			throw malformed();
		if (raw.original_author !== undefined) text(raw.original_author);
		const imported = Boolean(raw.original_author_id || raw.original_author);
		const author =
			!imported && raw.user != null && row(raw.user).id !== -1
				? user(raw.user)
				: undefined;
		if (
			author &&
			this.handoffActor &&
			same(author.login, this.handoffActor.login) !==
				(author.id === this.handoffActor.id)
		)
			throw malformed();
		return {
			comment: {
				id: String(positive(raw.id)),
				body: text(raw.body),
				createdAt: when,
				...(author ? { user: author.login, authorId: String(author.id) } : {}),
			},
			author,
		};
	}

	async getIssue(ticket: string): Promise<SourceIssue | null> {
		const number = this.number(ticket);
		const issue = await this.read(number);
		if (!issue) return null;
		const comments = await this.api.list(
			`${this.path(number)}/comments`,
			(value) => this.comment(value, number).comment,
			(comment) => Number(comment.id),
		);
		const names = issue.labels.map((entry) => entry.name);
		const status = forgeStatusOf(
			{ state: issue.state, labels: names },
			this.mapping,
		);
		return {
			id: `${this.repo.key}-${number}`,
			sourceId: `${this.repo.project}#${number}`,
			title: issue.title,
			description: issue.body,
			status: status.name,
			statusId: status.id,
			assignees: issue.assignees.map((entry) => entry.login),
			priority: detectPriorityFromLabels(names),
			labels: names,
			url: issue.url,
			ref: {
				provider: this.type,
				host: this.repo.host,
				project: this.repo.project,
				number,
			},
			comments,
		};
	}

	searchIssue(ticket: string): Promise<SourceIssue | null> {
		return this.getIssue(ticket);
	}
	private async viewer(): Promise<User> {
		return user(await this.api.request("GET", "user", 200));
	}
	async validateConnection(): Promise<void> {
		await this.viewer();
	}

	private async requireActor(expected: ForgejoIdentity): Promise<User> {
		const actor = await this.viewer();
		if (
			!same(actor.login, expected.login) ||
			(expected.id !== undefined && String(actor.id) !== expected.id)
		) {
			throw new TttError(
				"auth",
				"Authenticated Forgejo login/id does not match the configured current_user.",
			);
		}
		return actor;
	}

	async authenticateActor(login: string, id?: string): Promise<void> {
		this.handoffActor = await this.requireActor({ login, id });
	}

	async postHandoff(sourceId: string, body: string): Promise<SourceWrite> {
		try {
			const actor = this.handoffActor;
			if (!actor)
				throw new TttError("auth", "Forgejo handoff actor was not verified.");
			const number = this.number(sourceId);
			const posted = this.comment(
				await this.api.request("POST", `${this.path(number)}/comments`, 201, {
					body,
				}),
				number,
			);
			if (
				!posted.author ||
				!same(posted.author.login, actor.login) ||
				posted.author.id !== actor.id ||
				posted.comment.body !== body
			)
				throw malformed();
			return { success: true };
		} catch (error) {
			return failedWrite(error);
		}
	}

	async pullRequestOf(number: number): Promise<PullRequestState | null> {
		positive(number);
		try {
			const pr = row(
				await this.api.request("GET", `${this.root}/pulls/${number}`, 200),
			);
			if (positive(pr.number) !== number || typeof pr.merged !== "boolean")
				throw malformed();
			const base = row(pr.base);
			const head = row(pr.head);
			const baseRepo = row(base.repo);
			const headRepo = row(head.repo);
			const baseId = positive(baseRepo.id);
			const headId = positive(headRepo.id);
			if (
				!same(text(baseRepo.full_name), this.repo.project) ||
				(base.repo_id !== undefined && base.repo_id !== baseId) ||
				(head.repo_id !== undefined && head.repo_id !== headId)
			)
				throw malformed();
			const branch = text(head.ref);
			const headSha = text(head.sha);
			if (!branch || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(headSha))
				throw malformed();
			return {
				open: state(pr.state) === "open" && !pr.merged,
				branch,
				sameRepo:
					baseId === headId &&
					same(text(headRepo.full_name), this.repo.project),
				headSha,
			};
		} catch (error) {
			if (absent(error)) return null;
			throw error;
		}
	}

	async claimIssue(
		issue: Pick<SourceIssue, "id" | "sourceId">,
		me: string,
		id?: string,
	): Promise<ClaimOutcome> {
		const number = this.number(issue.sourceId);
		const actor = await this.requireActor({ login: me, id });
		const mapped = this.mapping.in_progress;
		if (!mapped)
			return {
				kind: "refused",
				reason: "No Forgejo in-progress label is mapped.",
			};
		const endpoint = this.path(number);
		let first: Issue | undefined;
		let labelId: number | undefined;
		let preservedAssignees: User[] | undefined;
		let assignmentConfirmed = false;
		const pastLabels = [this.mapping.in_review, this.mapping.canceled].filter(
			(name): name is string => name !== undefined,
		);
		const movedOn = (issue: Issue) =>
			issue.state !== "open" ||
			issue.labels.some((l) => pastLabels.some((p) => same(l.name, p)));
		const hasUsers = (assignees: User[], required: User[]) =>
			required.every((u) =>
				assignees.some(
					(after) => u.id === after.id && same(u.login, after.login),
				),
			);
		const hasActor = (issue: Issue) => hasUsers(issue.assignees, [actor]);
		const validateActor = (issue: Issue) => {
			if (
				issue.assignees.some((u) => same(u.login, me) !== (u.id === actor.id))
			)
				throw malformed();
		};
		// Bind all reads, including cleanup reads, to the original issue and actor.
		const read = async (): Promise<Issue | null> => {
			const issue = await this.read(number);
			if (!issue) return null;
			if (first && (issue.id !== first.id || issue.repoId !== first.repoId))
				throw malformed();
			validateActor(issue);
			first ??= issue;
			return issue;
		};
		const present = async (): Promise<Issue> => {
			const issue = await read();
			if (!issue)
				throw new TttError(
					"not_found",
					"Forgejo issue disappeared during claim.",
				);
			return issue;
		};
		const hasClaimLabel = (issue: Issue) =>
			issue.labels.some((l) => l.id === labelId && same(l.name, mapped));
		const snapshot = async (): Promise<ClaimRead | null> => {
			const fresh = await read();
			if (
				fresh &&
				labelId !== undefined &&
				(movedOn(fresh) ||
					!hasClaimLabel(fresh) ||
					(preservedAssignees &&
						!hasUsers(fresh.assignees, preservedAssignees)))
			) {
				throw new TttError(
					"conflict",
					"Forgejo issue changed during claim; check its state and assignees before repeating the claim.",
				);
			}
			return (
				fresh && {
					open: fresh.state === "open",
					labels: fresh.labels.map((l) => l.name),
					assignees: fresh.assignees.map((u) => u.login),
				}
			);
		};
		const assignment = async (add: boolean): Promise<void> => {
			// Forgejo only supports replacing the whole list, not adding/removing one user.
			const fresh = await present();
			if (
				add &&
				(movedOn(fresh) ||
					!hasClaimLabel(fresh) ||
					!first ||
					!hasUsers(first.assignees, fresh.assignees) ||
					!hasUsers(fresh.assignees, first.assignees))
			) {
				throw new TttError(
					"conflict",
					"Forgejo issue changed during claim; not replacing its assignees.",
				);
			}
			if (hasActor(fresh) === add) return;
			if (!add && !assignmentConfirmed)
				throw new TttError(
					"conflict",
					"Forgejo assignment was not confirmed; it may belong to someone else.",
				);
			if (add) preservedAssignees = fresh.assignees;
			const requested = add
				? [...fresh.assignees, actor]
				: fresh.assignees.filter((u) => u.id !== actor.id);
			const patched = this.decodeIssue(
				await this.api.request("PATCH", endpoint, 201, {
					assignees: requested.map((u) => u.login),
				}),
				number,
			);
			if (
				!patched ||
				patched.id !== fresh.id ||
				patched.repoId !== fresh.repoId
			)
				throw malformed();
			validateActor(patched);
			if (add) assignmentConfirmed = hasActor(patched);
			const keptRoster = (issue: Issue) =>
				hasUsers(issue.assignees, requested) && (add || !hasActor(issue));
			if (!keptRoster(patched) || (!add && !keptRoster(await present()))) {
				throw new TttError(
					"conflict",
					"Forgejo did not keep the requested assignee roster; check the issue before repeating the claim.",
				);
			}
		};
		const removeLabel = async (): Promise<void> => {
			if (labelId === undefined || !first) throw malformed();
			const originalAssignees = first.assignees;
			const fresh = await present();
			if (!fresh.labels.some((l) => l.id === labelId)) return;
			if (!hasClaimLabel(fresh)) throw malformed();
			// The native claim protocol leaves the shared label to a newcomer.
			if (
				fresh.assignees.some(
					(u) => u.id !== actor.id && !hasUsers(originalAssignees, [u]),
				)
			)
				return;
			await this.api.request("DELETE", `${endpoint}/labels/${labelId}`, 204);
			if ((await present()).labels.some((l) => l.id === labelId))
				throw new TttError(
					"conflict",
					"Forgejo did not confirm label removal.",
				);
		};
		return claimOnForge(
			{
				read: snapshot,
				compensate: async () => {
					if (!first) throw malformed();
					if (!hasActor(first)) await assignment(false);
					await removeLabel();
				},
				addLabel: async () => {
					const available = await this.api.list(
						`${this.root}/labels`,
						label,
						(entry) => entry.id,
					);
					const matches = available.filter((entry) => same(entry.name, mapped));
					if (matches.length !== 1 || matches[0].exclusive)
						throw new TttError(
							"refused",
							"Forgejo claim needs one existing, non-exclusive repository label matching source.forgejo.labels.in_progress.",
						);
					const id = matches[0].id;
					const fresh = await present();
					if (
						movedOn(fresh) ||
						fresh.labels.some((l) => l.id === id || same(l.name, mapped))
					)
						throw new TttError(
							"conflict",
							"Forgejo issue changed during claim; not adding its label.",
						);
					const confirmed = labels(
						await this.api.request("POST", `${endpoint}/labels`, 200, {
							labels: [id],
						}),
					);
					if (
						!confirmed.some(
							(entry) => entry.id === id && same(entry.name, mapped),
						)
					)
						throw malformed();
					labelId = id;
				},
				removeLabel,
				addAssignee: () => assignment(true),
				removeAssignee: () => assignment(false),
			},
			{ label: mapped, me: actor.login, pastLabels, forge: "Forgejo" },
		);
	}

	// Not supported in the standalone slice. The CLI refuses these before dispatch as well.
	async updateIssueStatus(): Promise<SourceWrite> {
		return unsupported();
	}
	async addComment(): Promise<SourceWrite> {
		return unsupported();
	}
	async createIssue(): Promise<SourceWrite> {
		return unsupported();
	}
	async updateIssue(): Promise<SourceWrite> {
		return unsupported();
	}
	async cancelIssue(): Promise<SourceWrite> {
		return unsupported();
	}
	async getTeams(): Promise<SourceTeam[]> {
		return [{ id: this.repo.project, name: this.repo.project }];
	}
	async getStatuses(): Promise<SourceStatus[]> {
		return forgeStatuses(this.mapping);
	}
	async getCurrentCycle(): Promise<null> {
		return null;
	}
	async getUsers(): Promise<SourceUser[]> {
		throw new TttError("refused", "Forgejo user listing is not supported.");
	}
	async getLabels(): Promise<SourceLabel[]> {
		throw new TttError("refused", "Forgejo label listing is not supported.");
	}
	async getIssues(): Promise<SourceIssue[]> {
		throw new TttError("refused", "Forgejo needs an explicit issue ID.");
	}
	async getInitData(): Promise<InitData> {
		throw new TttError(
			"refused",
			"Forgejo requires private configuration; ttt init is not supported.",
		);
	}
}
