/**
 * The GitHub adapter's writes. Every write refuses before it sends anything
 * when it would need what GitHub or the config does not give: a label the
 * repo lacks (ttt never creates one, though GitHub would on an add), a
 * status without a mapped label, a priority or an estimate (no field), a
 * login the repo cannot assign (GitHub would drop it silently), a parent
 * where sub-issues are unavailable. An issue closed as not planned is
 * never reopened.
 */
import type { UserConfig } from "../../utils.js";
import { claimOnForge, type ForgeClaimIssue } from "./forge/claim.js";
import type { ForgeLabels } from "./forge/status-map.js";
import type { ForgeRepo } from "./forge/ticket-ref.js";
import { expectOk, type ForgeTransport } from "./forge/transport.js";
import { assigneeLogins, type GhIssue, labelName } from "./github-types.js";
import type {
	ClaimOutcome,
	CreateIssueOptions,
	SourceIssue,
	SourceLabel,
	UpdateIssueFields,
} from "./types.js";

export type WriteResult = { success: boolean; error?: string };

/** What the writes need from the adapter. */
export interface GitHubWriteContext {
	repo: ForgeRepo;
	labels: ForgeLabels;
	transport: ForgeTransport;
	/** config.toon's users, to name an assignee id by its login */
	users: Record<string, UserConfig>;
	/** The issue as GitHub has it now; null when the repo has no such issue */
	readRaw(number: number): Promise<GhIssue | null>;
	toIssue(raw: GhIssue): SourceIssue;
	/** The repo's labels, read once per run */
	repoLabels(): Promise<SourceLabel[]>;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const reasonOf = (error: unknown) =>
	error instanceof Error ? error.message : String(error);

/** Any throw becomes the result's error. */
async function guarded<T extends WriteResult>(
	run: () => Promise<T>,
): Promise<T | WriteResult> {
	try {
		return await run();
	} catch (error) {
		return { success: false, error: reasonOf(error) };
	}
}

const base = (ctx: GitHubWriteContext) => `repos/${ctx.repo.project}`;
const ticketOf = (ctx: GitHubWriteContext, number: number) =>
	`${ctx.repo.key}-${number}`;

export const NO_PRIORITY =
	"GitHub issues have no priority field; leave out --priority";
export const NO_ESTIMATE = "GitHub has no estimate field";

/**
 * The repo's spelling of each label `names` names. A name the repo lacks
 * throws, listing the repo's labels: ttt never creates one.
 */
export async function existingLabels(
	ctx: GitHubWriteContext,
	names: string[],
	what = "label",
): Promise<string[]> {
	const repoLabels = await ctx.repoLabels();
	return names.map((name) => {
		const found = repoLabels.find((label) => same(label.name, name));
		if (!found) {
			const list = repoLabels.map((l) => `"${l.name}"`).join(", ") || "none";
			throw new Error(
				`${what} "${name}" is not a label of ${ctx.repo.project}, and ttt never creates labels. Its labels: ${list}.`,
			);
		}
		return found.name;
	});
}

/** Label names for ids from config.toon or the repo (a name passes too). */
async function labelNamesOf(
	ctx: GitHubWriteContext,
	labelIds: string[],
): Promise<string[]> {
	const repoLabels = await ctx.repoLabels();
	const names = labelIds.map(
		(id) => repoLabels.find((label) => label.id === id)?.name ?? id,
	);
	return existingLabels(ctx, names);
}

/** The login an assignee id stands for: a config user's id or login. */
function loginOf(ctx: GitHubWriteContext, assigneeId: string): string {
	const users = Object.values(ctx.users);
	const user =
		users.find((u) => u.id === assigneeId) ??
		users.find((u) => u.login && same(u.login, assigneeId));
	return user?.login || assigneeId;
}

/** Throws unless GitHub would keep `login` as an assignee of the repo's issues. */
async function requireAssignable(
	ctx: GitHubWriteContext,
	login: string,
): Promise<void> {
	const response = await ctx.transport.request(
		"GET",
		`${base(ctx)}/assignees/${encodeURIComponent(login)}`,
	);
	if (response.status === 404) {
		throw new Error(
			`${login} cannot be assigned in ${ctx.repo.project}: GitHub assigns only users with access to the repo, and drops anyone else silently.`,
		);
	}
	expectOk(response, `checking whether ${login} can be assigned`);
}

/** True when the repo answers the sub-issue endpoints. */
async function subIssuesAvailable(
	ctx: GitHubWriteContext,
	parent: number,
): Promise<boolean> {
	const response = await ctx.transport.request(
		"GET",
		`${base(ctx)}/issues/${parent}/sub_issues?per_page=1`,
	);
	if (response.status === 404 || response.status === 410) return false;
	expectOk(response, `reading the sub-issues of #${parent}`);
	return true;
}

/** The mapped label of an open status id; the other ids have none. */
function statusLabel(
	ctx: GitHubWriteContext,
	statusId: string,
): string | undefined {
	if (statusId !== "in_progress" && statusId !== "in_review") return undefined;
	const label = ctx.labels[statusId];
	if (!label) {
		throw new Error(
			`no label stands for ${statusId === "in_progress" ? "In Progress" : "In Review"}: set source.github.labels.${statusId} in config.toon to one of the repo's labels`,
		);
	}
	return label;
}

export function createIssue(
	ctx: GitHubWriteContext,
	options: CreateIssueOptions,
): Promise<{ success: boolean; issue?: SourceIssue; error?: string }> {
	return guarded(async () => {
		if (options.priority) return { success: false, error: NO_PRIORITY };
		if (options.estimate !== undefined) {
			return { success: false, error: NO_ESTIMATE };
		}
		const labels = options.labelIds
			? await labelNamesOf(ctx, options.labelIds)
			: [];
		if (options.statusId) {
			if (!["open", "in_progress", "in_review"].includes(options.statusId)) {
				return {
					success: false,
					error: "a new GitHub issue is open; close it with ttt done",
				};
			}
			const label = statusLabel(ctx, options.statusId);
			if (label) {
				const [name] = await existingLabels(ctx, [label], "status label");
				labels.push(name);
			}
		}
		const assignees: string[] = [];
		if (options.assigneeId) {
			const login = loginOf(ctx, options.assigneeId);
			await requireAssignable(ctx, login);
			assignees.push(login);
		}
		const parent = options.parentIssueId
			? Number(options.parentIssueId)
			: undefined;
		if (parent !== undefined && !(await subIssuesAvailable(ctx, parent))) {
			return {
				success: false,
				error: `GitHub sub-issues are not available in ${ctx.repo.project}, so --parent is refused`,
			};
		}
		const raw = expectOk(
			await ctx.transport.request("POST", `${base(ctx)}/issues`, {
				title: options.title,
				...(options.description !== undefined
					? { body: options.description }
					: {}),
				...(assignees.length > 0 ? { assignees } : {}),
				...(labels.length > 0 ? { labels } : {}),
			}),
			"creating the issue",
		) as GhIssue;
		const issue = ctx.toIssue(raw);
		if (parent !== undefined) {
			const linked = await ctx.transport.request(
				"POST",
				`${base(ctx)}/issues/${parent}/sub_issues`,
				{ sub_issue_id: raw.id },
			);
			if (linked.status < 200 || linked.status >= 300) {
				return {
					success: false,
					error: `created ${issue.id} (${issue.url}), but GitHub did not make it a sub-issue of ${ticketOf(ctx, parent)} (HTTP ${linked.status})`,
				};
			}
			issue.parentIssueId = ticketOf(ctx, parent);
		}
		return { success: true, issue };
	});
}

export function addComment(
	ctx: GitHubWriteContext,
	sourceId: string,
	body: string,
): Promise<WriteResult> {
	return guarded(async () => {
		expectOk(
			await ctx.transport.request(
				"POST",
				`${base(ctx)}/issues/${Number(sourceId)}/comments`,
				{ body },
			),
			`commenting on #${sourceId}`,
		);
		return { success: true };
	});
}

const STATUS_IDS = [
	"open",
	"in_progress",
	"in_review",
	"closed",
	"not_planned",
];

/**
 * Whether `number` can move to `statusId`, read before anything is written:
 * a known status, an issue that exists and is not closed as not planned
 * (ttt never reopens one), and a mapped label the repo has.
 */
async function checkStatus(
	ctx: GitHubWriteContext,
	number: number,
	statusId: string,
): Promise<
	| { ok: false; error: string }
	| { ok: true; raw: GhIssue; label: string | undefined; canceled: boolean }
> {
	if (!STATUS_IDS.includes(statusId)) {
		return { ok: false, error: `unknown GitHub status "${statusId}"` };
	}
	const raw = await ctx.readRaw(number);
	if (!raw) return { ok: false, error: `${ticketOf(ctx, number)} not found` };
	const canceled =
		raw.state === "closed" &&
		(raw.state_reason === "not_planned" || raw.state_reason === "duplicate");
	if (canceled && statusId !== "not_planned") {
		return {
			ok: false,
			error: `${ticketOf(ctx, number)} is closed as not planned at GitHub; ttt does not reopen it (reopen it there first if the work goes on)`,
		};
	}
	const wanted = statusLabel(ctx, statusId);
	const [label] = wanted
		? await existingLabels(ctx, [wanted], `source.github.labels.${statusId}`)
		: [];
	return { ok: true, raw, label, canceled };
}

/**
 * Move an issue to a synthetic status (forge/status-map): add its label,
 * remove the other mapped label, then set the state. A closed issue loses
 * both mapped labels. An issue closed as not planned is not reopened.
 */
export function updateIssueStatus(
	ctx: GitHubWriteContext,
	sourceId: string,
	statusId: string,
): Promise<WriteResult> {
	return guarded(async () => {
		const number = Number(sourceId);
		const checked = await checkStatus(ctx, number, statusId);
		if (!checked.ok) return { success: false, error: checked.error };
		const { raw, label, canceled } = checked;
		const current = (raw.labels ?? []).map(labelName);
		const has = (name: string) => current.some((c) => same(c, name));
		const path = `${base(ctx)}/issues/${number}`;
		if (label && !has(label)) {
			expectOk(
				await ctx.transport.request("POST", `${path}/labels`, {
					labels: [label],
				}),
				`labelling #${number} "${label}"`,
			);
		}
		for (const other of [ctx.labels.in_progress, ctx.labels.in_review]) {
			if (!other || (label && same(other, label)) || !has(other)) continue;
			const name = current.find((c) => same(c, other)) ?? other;
			const removed = await ctx.transport.request(
				"DELETE",
				`${path}/labels/${encodeURIComponent(name)}`,
			);
			if (removed.status !== 404) {
				expectOk(removed, `removing "${name}" from #${number}`);
			}
		}
		const state =
			statusId === "closed"
				? { state: "closed", state_reason: "completed" }
				: statusId === "not_planned"
					? { state: "closed", state_reason: "not_planned" }
					: { state: "open" };
		const done =
			raw.state === state.state &&
			(state.state === "open" ||
				(statusId === "not_planned" ? canceled : !canceled));
		if (!done) {
			expectOk(
				await ctx.transport.request("PATCH", path, state),
				`setting #${number} ${state.state}`,
			);
		}
		return { success: true };
	});
}

export function updateIssue(
	ctx: GitHubWriteContext,
	sourceId: string,
	fields: UpdateIssueFields,
): Promise<WriteResult> {
	return guarded(async () => {
		if (fields.priority !== undefined) {
			return { success: false, error: NO_PRIORITY };
		}
		if (fields.estimate !== undefined) {
			return { success: false, error: NO_ESTIMATE };
		}
		if (fields.parentIssueId !== undefined) {
			return {
				success: false,
				error: "ttt does not move a GitHub sub-issue to another parent",
			};
		}
		const number = Number(sourceId);
		// A status it cannot reach is refused before any field is written
		if (fields.statusId !== undefined) {
			const checked = await checkStatus(ctx, number, fields.statusId);
			if (!checked.ok) return { success: false, error: checked.error };
		}
		const patch: Record<string, unknown> = {};
		if (fields.title !== undefined) patch.title = fields.title;
		if (fields.description !== undefined) patch.body = fields.description;
		if (fields.assigneeId !== undefined) {
			const login = loginOf(ctx, fields.assigneeId);
			await requireAssignable(ctx, login);
			patch.assignees = [login];
		}
		if (fields.labelIds !== undefined) {
			const names = await labelNamesOf(ctx, fields.labelIds);
			// The labels that stand for a status stay: -l sets the others
			const raw = await ctx.readRaw(number);
			if (!raw) {
				return { success: false, error: `${ticketOf(ctx, number)} not found` };
			}
			const mapped = [ctx.labels.in_progress, ctx.labels.in_review].filter(
				(l): l is string => !!l,
			);
			const kept = (raw.labels ?? [])
				.map(labelName)
				.filter((l) => mapped.some((m) => same(m, l)));
			patch.labels = [
				...names,
				...kept.filter((k) => !names.some((n) => same(n, k))),
			];
		}
		if (Object.keys(patch).length > 0) {
			expectOk(
				await ctx.transport.request(
					"PATCH",
					`${base(ctx)}/issues/${number}`,
					patch,
				),
				`updating #${number}`,
			);
		}
		if (fields.statusId !== undefined) {
			return updateIssueStatus(ctx, sourceId, fields.statusId);
		}
		return { success: true };
	});
}

/** Cancel: close as not planned. */
export function cancelIssue(
	ctx: GitHubWriteContext,
	sourceId: string,
): Promise<WriteResult> {
	return updateIssueStatus(ctx, sourceId, "not_planned");
}

/** The claim protocol's reads and writes on one GitHub issue. */
function claimTarget(ctx: GitHubWriteContext, number: number): ForgeClaimIssue {
	const path = `${base(ctx)}/issues/${number}`;
	const send = async (method: string, sub: string, body?: unknown) => {
		expectOk(
			await ctx.transport.request(method, `${path}${sub}`, body),
			`${method} ${sub || "issue"} of #${number}`,
		);
	};
	return {
		read: async () => {
			const raw = await ctx.readRaw(number);
			return (
				raw && {
					open: raw.state !== "closed",
					labels: (raw.labels ?? []).map(labelName),
					assignees: assigneeLogins(raw),
				}
			);
		},
		addLabel: (name) => send("POST", "/labels", { labels: [name] }),
		removeLabel: async (name) => {
			const response = await ctx.transport.request(
				"DELETE",
				`${path}/labels/${encodeURIComponent(name)}`,
			);
			if (response.status !== 404) {
				expectOk(response, `removing "${name}" from #${number}`);
			}
		},
		// POST keeps the other assignees; DELETE removes only these
		addAssignee: (login) => send("POST", "/assignees", { assignees: [login] }),
		removeAssignee: (login) =>
			send("DELETE", "/assignees", { assignees: [login] }),
	};
}

/** Claim a GitHub issue for `me` (forge/claim.ts). */
export async function claimIssue(
	ctx: GitHubWriteContext,
	issue: Pick<SourceIssue, "id" | "sourceId">,
	me: string,
): Promise<ClaimOutcome> {
	try {
		const label = statusLabel(ctx, "in_progress") as string;
		const [name] = await existingLabels(
			ctx,
			[label],
			"source.github.labels.in_progress",
		);
		return await claimOnForge(claimTarget(ctx, Number(issue.sourceId)), {
			forge: "GitHub",
			label: name,
			me,
			pastLabels: ctx.labels.in_review ? [ctx.labels.in_review] : [],
		});
	} catch (error) {
		return { kind: "refused", reason: reasonOf(error) };
	}
}
