/**
 * The GitLab adapter's writes. Every write refuses before it sends anything
 * when it would need what GitLab or the config does not give: a label the
 * project lacks (ttt never creates one, though GitLab would on an add), a
 * status without a mapped label (canceled too: a closed GitLab issue has no
 * close reason), a priority or an estimate (no field), a login that is not
 * a member (GitLab would drop it silently), a parent (child items need the
 * work-items API), and text with a line GitLab would run as a quick action
 * (forge/quick-actions.ts). An issue closed as canceled is never reopened.
 *
 * `assignee_ids` replaces the assignees, so the claim writes the assignees
 * it read just before, plus the claimer, last: a single-assignee plan keeps
 * only the first, and never drops someone for the claimer. On a single-
 * assignee project the claim refuses before writing over another assignee
 * (G3), at its first read and again at the assignee write.
 */

import { classify, TttError } from "../machine/index.js";
import { claimOnForge, type ForgeClaimIssue } from "./forge/claim.js";
import { quickActionRefusal } from "./forge/quick-actions.js";
import { NOT_PLANNED } from "./forge/status-map.js";
import { type ForgeTransport, fetchAllPages } from "./forge/transport.js";
import {
	existingLabels,
	type ForgeWriteBase,
	guarded,
	labelNamesOf,
	loginOf,
	noEstimate,
	noPriority,
	reasonOf,
	same,
	statusLabel,
	ticketOf as ticketIn,
	type WriteResult,
} from "./forge/writes.js";
import { type GlIssue, type GlUser, gitlabOk } from "./gitlab-types.js";
import type {
	ClaimOutcome,
	CreateIssueOptions,
	PullRequestState,
	SourceIssue,
	SourceWrite,
	UpdateIssueFields,
} from "./types.js";

/** What the writes need from the adapter. */
export interface GitLabWriteContext extends ForgeWriteBase {
	transport: ForgeTransport;
	/** source.gitlab.multi_assignee */
	multiAssignee: boolean;
	/** projects/<URL-encoded path> */
	base: string;
	/** The issue as GitLab has it now; null when the project has none */
	readRaw(iid: number): Promise<GlIssue | null>;
	toIssue(raw: GlIssue): SourceIssue;
}

export const NO_PARENT =
	"GitLab child items need the work-items API, so ttt refuses --parent on GitLab";

/** Status ids that are a label on GitLab: canceled is one too. */
const LABELLED = ["in_progress", "in_review", "not_planned"];

const issuePath = (ctx: GitLabWriteContext, iid: number) =>
	`${ctx.base}/issues/${iid}`;
const ticketOf = (ctx: GitLabWriteContext, iid: number) =>
	ticketIn(ctx.repo, iid);

/** One PUT to the issue; its answer is the issue as GitLab keeps it. */
async function put(
	ctx: GitLabWriteContext,
	iid: number,
	body: Record<string, unknown>,
	what: string,
): Promise<GlIssue> {
	return gitlabOk(
		await ctx.transport.request("PUT", issuePath(ctx, iid), body),
		`${what} #${iid}`,
	) as GlIssue;
}

/**
 * The user id of `login` among the project's users. One who is not a
 * member throws: GitLab would drop the assignee silently.
 */
async function memberId(
	ctx: GitLabWriteContext,
	login: string,
): Promise<number> {
	const exact = (u: GlUser) => same(u.username, login);
	// search matches names and emails too: read until the username shows
	const found = await fetchAllPages<GlUser>(
		ctx.transport,
		`${ctx.base}/users?search=${encodeURIComponent(login)}`,
		`looking up ${login} among the project's users`,
		{ until: (users) => users.some(exact) },
	);
	const user = found.find(exact);
	if (!user) {
		throw new TttError(
			"refused",
			`${login} cannot be assigned in ${ctx.repo.project}: GitLab assigns only the project's members, and drops anyone else silently.`,
		);
	}
	return user.id;
}

/** The mapped labels a status label replaces. */
function mappedLabels(ctx: GitLabWriteContext): string[] {
	return [
		ctx.labels.in_progress,
		ctx.labels.in_review,
		ctx.labels.canceled,
	].filter((l): l is string => !!l);
}

export function createIssue(
	ctx: GitLabWriteContext,
	options: CreateIssueOptions,
): Promise<SourceWrite & { issue?: SourceIssue }> {
	return guarded(async () => {
		if (options.priority) {
			return { success: false, error: noPriority(ctx.repo) };
		}
		if (options.estimate !== undefined) {
			return { success: false, error: noEstimate(ctx.repo) };
		}
		if (options.parentIssueId) return { success: false, error: NO_PARENT };
		const action = quickActionRefusal(options.description);
		if (action) return { success: false, error: action };
		const labels = options.labelIds
			? await labelNamesOf(ctx, options.labelIds)
			: [];
		if (options.statusId) {
			if (!["open", "in_progress", "in_review"].includes(options.statusId)) {
				return {
					success: false,
					error: "a new GitLab issue is open; close it with ttt done",
				};
			}
			const label = statusLabel(ctx, options.statusId);
			if (label) {
				const [name] = await existingLabels(ctx, [label], "status label");
				labels.push(name);
			}
		}
		const assigneeIds = options.assigneeId
			? [await memberId(ctx, loginOf(ctx, options.assigneeId))]
			: [];
		const raw = gitlabOk(
			await ctx.transport.request("POST", `${ctx.base}/issues`, {
				title: options.title,
				...(options.description !== undefined
					? { description: options.description }
					: {}),
				...(assigneeIds.length > 0 ? { assignee_ids: assigneeIds } : {}),
				...(labels.length > 0 ? { labels: labels.join(",") } : {}),
			}),
			"creating the issue",
		) as GlIssue;
		return { success: true, issue: ctx.toIssue(raw) };
	});
}

export function addComment(
	ctx: GitLabWriteContext,
	sourceId: string,
	body: string,
): Promise<WriteResult> {
	return guarded(async () => {
		const action = quickActionRefusal(body);
		if (action) return { success: false, error: action };
		const iid = Number(sourceId);
		gitlabOk(
			await ctx.transport.request("POST", `${issuePath(ctx, iid)}/notes`, {
				body,
			}),
			`commenting on #${iid}`,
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
 * Whether `iid` can move to `statusId`, read before anything is written: a
 * known status, an issue that exists and is not closed as canceled (ttt
 * never reopens one), and a mapped label the project has.
 */
async function checkStatus(
	ctx: GitLabWriteContext,
	iid: number,
	statusId: string,
): Promise<
	| { ok: false; error: string }
	| { ok: true; raw: GlIssue; label: string | undefined }
> {
	if (!STATUS_IDS.includes(statusId)) {
		return { ok: false, error: `unknown GitLab status "${statusId}"` };
	}
	const raw = await ctx.readRaw(iid);
	if (!raw) return { ok: false, error: `${ticketOf(ctx, iid)} not found` };
	const canceledLabel = ctx.labels.canceled;
	const canceled =
		raw.state === "closed" &&
		!!canceledLabel &&
		raw.labels.some((l) => same(l, canceledLabel));
	if (canceled && statusId !== "not_planned") {
		return {
			ok: false,
			error: `${ticketOf(ctx, iid)} is closed as canceled at GitLab; ttt does not reopen it (reopen it there first if the work goes on)`,
		};
	}
	const wanted = statusLabel(ctx, statusId, LABELLED);
	const key = statusId === "not_planned" ? "canceled" : statusId;
	const [label] = wanted
		? await existingLabels(ctx, [wanted], `source.gitlab.labels.${key}`)
		: [];
	return { ok: true, raw, label };
}

/**
 * Move an issue to a synthetic status (forge/status-map) in one PUT: add
 * its label, remove the other mapped labels, and set the state.
 */
export function updateIssueStatus(
	ctx: GitLabWriteContext,
	sourceId: string,
	statusId: string,
): Promise<WriteResult> {
	return guarded(async () => {
		const iid = Number(sourceId);
		const checked = await checkStatus(ctx, iid, statusId);
		if (!checked.ok) return { success: false, error: checked.error };
		const { raw, label } = checked;
		const has = (name: string) => raw.labels.some((l) => same(l, name));
		const remove = mappedLabels(ctx)
			.filter((m) => !(label && same(m, label)) && has(m))
			.map((m) => raw.labels.find((l) => same(l, m)) ?? m);
		const closing = statusId === "closed" || statusId === "not_planned";
		const open = raw.state !== "closed";
		const body: Record<string, unknown> = {
			...(label && !has(label) ? { add_labels: label } : {}),
			...(remove.length > 0 ? { remove_labels: remove.join(",") } : {}),
			...(closing && open ? { state_event: "close" } : {}),
			...(!closing && !open ? { state_event: "reopen" } : {}),
		};
		if (Object.keys(body).length > 0) {
			await put(ctx, iid, body, "moving");
		}
		return { success: true };
	});
}

export function updateIssue(
	ctx: GitLabWriteContext,
	sourceId: string,
	fields: UpdateIssueFields,
): Promise<WriteResult> {
	return guarded(async () => {
		if (fields.priority !== undefined) {
			return { success: false, error: noPriority(ctx.repo) };
		}
		if (fields.estimate !== undefined) {
			return { success: false, error: noEstimate(ctx.repo) };
		}
		if (fields.parentIssueId !== undefined) {
			return { success: false, error: NO_PARENT };
		}
		const action = quickActionRefusal(fields.description);
		if (action) return { success: false, error: action };
		const iid = Number(sourceId);
		// A status it cannot reach is refused before any field is written
		if (fields.statusId !== undefined) {
			const checked = await checkStatus(ctx, iid, fields.statusId);
			if (!checked.ok) return { success: false, error: checked.error };
		}
		const body: Record<string, unknown> = {};
		if (fields.title !== undefined) body.title = fields.title;
		if (fields.description !== undefined) {
			body.description = fields.description;
		}
		if (fields.assigneeId !== undefined) {
			body.assignee_ids = [
				await memberId(ctx, loginOf(ctx, fields.assigneeId)),
			];
		}
		if (fields.labelIds !== undefined) {
			const names = await labelNamesOf(ctx, fields.labelIds);
			// The labels that stand for a status stay: -l sets the others
			const raw = await ctx.readRaw(iid);
			if (!raw) {
				return { success: false, error: `${ticketOf(ctx, iid)} not found` };
			}
			const mapped = mappedLabels(ctx);
			const kept = raw.labels.filter((l) => mapped.some((m) => same(m, l)));
			body.labels = [
				...names,
				...kept.filter((k) => !names.some((n) => same(n, k))),
			].join(",");
		}
		if (Object.keys(body).length > 0) await put(ctx, iid, body, "updating");
		if (fields.statusId !== undefined) {
			return updateIssueStatus(ctx, sourceId, fields.statusId);
		}
		return { success: true };
	});
}

/** Cancel: the mapped canceled label, and closed. */
export async function cancelIssue(
	ctx: GitLabWriteContext,
	sourceId: string,
): Promise<WriteResult> {
	const out = await updateIssueStatus(ctx, sourceId, "not_planned");
	return out.success ? { ...out, status: NOT_PLANNED } : out;
}

/** Who an issue is assigned to, for a refusal. */
const owners = (users: GlUser[]) => users.map((u) => u.username).join(", ");

/** The claim protocol's reads and writes on one GitLab issue. */
function claimTarget(
	ctx: GitLabWriteContext,
	iid: number,
	myId: number,
): ForgeClaimIssue {
	const fresh = async () => {
		const raw = await ctx.readRaw(iid);
		if (!raw)
			throw new TttError(
				"not_found",
				`${ticketOf(ctx, iid)} is gone at GitLab`,
			);
		return raw.assignees ?? (raw.assignee ? [raw.assignee] : []);
	};
	return {
		read: async () => {
			const raw = await ctx.readRaw(iid);
			return (
				raw && {
					open: raw.state !== "closed",
					labels: raw.labels,
					assignees: (raw.assignees ?? []).map((a) => a.username),
				}
			);
		},
		addLabel: async (name) => {
			await put(ctx, iid, { add_labels: name }, "labelling");
		},
		removeLabel: async (name) => {
			await put(ctx, iid, { remove_labels: name }, "unlabelling");
		},
		addAssignee: async (login) => {
			const current = await fresh();
			const others = current.filter((u) => u.id !== myId);
			if (!ctx.multiAssignee && others.length > 0) {
				// G3: on a single-assignee project the write would replace them
				throw new TttError(
					"refused",
					`it is assigned to ${owners(others)}, and this forge keeps one assignee: claiming would replace them`,
				);
			}
			const ids = [...others.map((u) => u.id), myId];
			const kept = await put(ctx, iid, { assignee_ids: ids }, "assigning");
			const now = kept.assignees ?? [];
			if (ids.length > 1 && now.length === 1) {
				throw new TttError(
					"refused",
					`GitLab kept one assignee: this GitLab keeps one per issue, so set source.gitlab.multi_assignee to false in config.toon (${login} was not added)`,
				);
			}
		},
		removeAssignee: async () => {
			const ids = (await fresh()).map((u) => u.id).filter((id) => id !== myId);
			// GitLab reads [0] as "no assignees"
			await put(
				ctx,
				iid,
				{ assignee_ids: ids.length > 0 ? ids : [0] },
				"unassigning",
			);
		},
	};
}

/** Claim a GitLab issue for `me` (forge/claim.ts). */
export async function claimIssue(
	ctx: GitLabWriteContext,
	issue: Pick<SourceIssue, "id" | "sourceId">,
	me: string,
): Promise<ClaimOutcome> {
	try {
		const label = statusLabel(ctx, "in_progress") as string;
		const [name] = await existingLabels(
			ctx,
			[label],
			"source.gitlab.labels.in_progress",
		);
		const myId = await memberId(ctx, me);
		return await claimOnForge(claimTarget(ctx, Number(issue.sourceId), myId), {
			forge: "GitLab",
			label: name,
			me,
			pastLabels: ctx.labels.in_review ? [ctx.labels.in_review] : [],
			singleAssignee: !ctx.multiAssignee,
		});
	} catch (error) {
		return {
			kind: "refused",
			reason: reasonOf(error),
			errorCode: classify(error).code,
		};
	}
}

/** The claim protocol's reads and writes, for a release (ttt handoff --release). */
export async function claimTargetOf(
	ctx: GitLabWriteContext,
	sourceId: string,
	me: string,
): Promise<{ issue: ForgeClaimIssue; label: string }> {
	const label = statusLabel(ctx, "in_progress") as string;
	const [name] = await existingLabels(
		ctx,
		[label],
		"source.gitlab.labels.in_progress",
	);
	const myId = await memberId(ctx, me);
	return { issue: claimTarget(ctx, Number(sourceId), myId), label: name };
}

/** A merge request: open, and its source branch; null when there is none. */
export async function pullRequestOf(
	ctx: GitLabWriteContext,
	iid: number,
): Promise<PullRequestState | null> {
	const response = await ctx.transport.request(
		"GET",
		`${ctx.base}/merge_requests/${iid}`,
	);
	if (response.status === 404) return null;
	const mr = gitlabOk(response, `reading merge request !${iid}`) as {
		state?: string;
		source_branch?: string;
		source_project_id?: number;
		target_project_id?: number;
	};
	return {
		open: mr.state === "opened",
		branch: mr.source_branch ?? "",
		// The project's own MR: a fork's has another source project
		sameRepo:
			mr.source_project_id !== undefined &&
			mr.source_project_id === mr.target_project_id,
	};
}

/** A merge request's description; null when there is no such merge request. */
export async function readPullBody(
	ctx: GitLabWriteContext,
	iid: number,
): Promise<string | null> {
	const response = await ctx.transport.request(
		"GET",
		`${ctx.base}/merge_requests/${iid}`,
	);
	if (response.status === 404) return null;
	const mr = gitlabOk(response, `reading merge request !${iid}`) as {
		description?: string | null;
	};
	return mr.description ?? "";
}

/** Replace a merge request's description. */
export async function writePullBody(
	ctx: GitLabWriteContext,
	iid: number,
	body: string,
): Promise<void> {
	const response = await ctx.transport.request(
		"PUT",
		`${ctx.base}/merge_requests/${iid}`,
		{ description: body },
	);
	gitlabOk(response, `writing the description of merge request !${iid}`);
}
