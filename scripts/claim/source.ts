/** A remote-mode claim at the source: read it first, then move it, then store it. */

import { NO_CLAIMER, type SourceIssue } from "../lib/adapters/types.js";
import { claimUser } from "../lib/claim-assignment.js";
import { type TicketWrite, writeTickets } from "../lib/cycle-cache.js";
import { applyLocalStatus } from "../lib/local-status.js";
import { classify, type ErrorCode, fail } from "../lib/machine/index.js";
import { assigneeFields } from "../lib/remote-task.js";
import {
	type Outcome,
	resolveSourceTarget,
	type SourceTarget,
	writeSourceStatus,
} from "../lib/source-status.js";
import {
	getStatusTransitions,
	mapRemoteToLocalStatus,
} from "../lib/status-helpers.js";
import {
	type Config,
	getSourceName,
	getUserIdentities,
	type LocalConfig,
	type Task,
} from "../utils.js";
import { localStatusOfType } from "./resolve.js";

/** Local records beside a remote source keep their own claim rules. */
export function needsAssignment(
	remote: SourceTarget | null,
	ticket: Task | SourceIssue,
): boolean {
	if (!remote?.adapter.moveWithAssignees || ticket.link?.startsWith("item:"))
		return false;
	if (ticket.assignees?.length || ticket.trelloMemberIds?.length) return false;
	return "localStatus" in ticket
		? !ticket.assignee
		: !ticket.assigneeId && !ticket.assigneeEmail;
}

/** Tickets another claimer took between the read and the write: exit 8. */
export const contested = new Set<string>();

/** What each refused write's failure means in the table (a refusal when absent). */
export const failedCodes = new Map<string, ErrorCode>();

/** When the source created each ticket read there, for its work-store record. */
export const createdAt = new Map<string, string>();

/** Each Trello card's board, read there, for its work-store record. */
export const boardOf = new Map<string, string>();

/**
 * Push one ticket to the in-progress status at the source. One refused
 * ticket does not stop the batch. A source with its own claim protocol
 * runs it instead. Only a verified claim is recorded locally.
 */
async function pushRemoteStatus(
	remote: SourceTarget,
	task: Task,
	current: SourceIssue,
	sourceName: string,
	user: ReturnType<typeof claimUser>,
): Promise<boolean> {
	const statusName = remote.status.name;
	const sourceId = current.sourceId;
	if (!sourceId) {
		console.error(`❌ ${sourceName}: ${task.id} 未更新 (no source id)`);
		return false;
	}
	if (remote.adapter.claimIssue) {
		return claimAtSource(remote, task, statusName, sourceName, user.identity);
	}
	const assign = needsAssignment(remote, current);
	if (assign && !user.id) {
		console.error(
			`❌ ${sourceName}: ${task.id} 未更新 (${NO_CLAIMER} with a source user id)`,
		);
		return false;
	}
	const assigneeId = assign ? user.id : undefined;
	if (!assign && needsAssignment(remote, task)) {
		contested.add(task.id);
		console.error(
			`${sourceName}: ${task.id} now assigned to ${current.assigneeEmail ?? current.trelloMemberIds?.join(", ") ?? current.assigneeId}; nothing written.`,
		);
		return false;
	}
	if (assigneeId) {
		// The full read can still be fetching labels and comments long after
		// it saw the assignee. Leave only the write after this last check.
		try {
			const latest = await remote.adapter.readClaimState?.(sourceId);
			if (!latest) throw new Error("cannot verify the claim at the source");
			if (latest.statusId !== current.statusId || latest.assigneeIds.length) {
				contested.add(task.id);
				const why = latest.assigneeIds.length
					? `assigned to ${latest.assigneeIds.join(", ")}`
					: "status changed";
				console.error(
					`${sourceName}: ${task.id} contested (${why}); nothing written.`,
				);
				return false;
			}
		} catch (error) {
			failedCodes.set(task.id, classify(error).code);
			console.error(
				`${sourceName}: ${task.id} not claimed (${error instanceof Error ? error.message : String(error)}).`,
			);
			return false;
		}
	}
	const moved: Outcome<void> = await writeSourceStatus(
		remote,
		sourceId,
		assigneeId ? [assigneeId] : undefined,
	);
	if (!moved.ok) {
		if (moved.errorCode) failedCodes.set(task.id, moved.errorCode);
		console.error(`❌ ${sourceName}: ${task.id} 未更新 (${moved.reason})`);
		return false;
	}
	// The claim holds only when the source shows it: read it back
	const shown = await readBackClaim(remote, task, assigneeId);
	if (typeof shown === "string") {
		console.error(
			`❌ ${sourceName}: ${task.id} 未能確認領票 (${shown}; check the ticket at the source)`,
		);
		return false;
	}
	task.claimAssignment = assigneeId
		? { source: remote.adapter.type, sourceId, userId: assigneeId }
		: undefined;
	const assigned = assigneeFields(shown);
	task.assignee = assigned.assignee;
	task.assignees = assigned.assignees;
	if (assigned.trelloMemberIds) task.trelloMemberIds = assigned.trelloMemberIds;
	task.status = statusName;
	console.log(`${sourceName}: ${task.id} → ${statusName}`);
	return true;
}

/** Retry a lagging read until one response confirms every field written. */
async function readBackClaim(
	remote: SourceTarget,
	task: Task,
	assigneeId?: string,
): Promise<SourceIssue | string> {
	let shown: SourceIssue | null = null;
	for (let attempt = 1; attempt <= 3; attempt++) {
		if (attempt > 1)
			await new Promise((resolve) => setTimeout(resolve, 300 * (attempt - 1)));
		shown = await remote.adapter.searchIssue(task.id).catch(() => null);
		if (shown && assigneeId) {
			const others = (
				shown.trelloMemberIds ?? (shown.assigneeId ? [shown.assigneeId] : [])
			).filter((id) => id !== assigneeId);
			if (others.length) {
				contested.add(task.id);
				return `contested by ${shown.trelloMemberIds ? others.join(", ") : (shown.assigneeEmail ?? others.join(", "))}`;
			}
		}
		if (
			shown?.status === remote.status.name &&
			(!assigneeId ||
				shown.assigneeId === assigneeId ||
				shown.trelloMemberIds?.includes(assigneeId))
		)
			return shown;
	}
	if (!shown) return "cannot read it back after the write";
	return shown.status !== remote.status.name
		? `the source shows ${shown.status} after the write`
		: "the source does not show the expected assignee after the write";
}

/** The claim through the source's own claim write (claimIssue). */
async function claimAtSource(
	remote: SourceTarget,
	task: Task,
	statusName: string,
	sourceName: string,
	me: string | undefined,
): Promise<boolean> {
	const claimIssue = remote.adapter.claimIssue?.bind(remote.adapter);
	if (!claimIssue || !me) {
		console.error(`❌ ${sourceName}: ${task.id} 未更新 (${NO_CLAIMER})`);
		return false;
	}
	const sourceId = (task.sourceId ?? task.linearId) as string;
	const outcome = await claimIssue({ id: task.id, sourceId }, me);
	switch (outcome.kind) {
		case "contested":
			contested.add(task.id);
			console.error(
				`❌ ${sourceName}: ${task.id} contested by ${outcome.by}; not claimed (${me} was taken off it again; the in-progress label stays, since ${outcome.by} added it too).`,
			);
			return false;
		case "refused":
			if (outcome.errorCode) failedCodes.set(task.id, outcome.errorCode);
			console.error(`❌ ${sourceName}: ${task.id} 未更新 (${outcome.reason})`);
			return false;
		default: {
			task.status = statusName;
			Object.assign(
				task,
				assigneeFields({ assignees: outcome.assignees }, [me]),
			);
			const note = outcome.kind === "reclaimed" ? " (already yours)" : "";
			console.log(`${sourceName}: ${task.id} → ${statusName}${note}`);
			return true;
		}
	}
}

/**
 * Read the ticket at the source before claiming it: one another agent
 * already moved on (in progress, in review, done, canceled) is refused,
 * whatever this machine's cycle.toon says. This narrows the window in which
 * two machines both claim a ticket; it cannot close it, since the source
 * offers no compare-and-set on status.
 */
async function stillFree(
	remote: SourceTarget,
	task: Task,
	config: Config,
	localConfig: LocalConfig,
	sourceName: string,
): Promise<SourceIssue | null> {
	let issue: SourceIssue | null;
	try {
		issue = await remote.adapter.searchIssue(task.id);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		console.error(
			`❌ ${sourceName}: ${task.id} 未更新 (cannot read it: ${message})`,
		);
		return null;
	}
	if (!issue) {
		console.error(
			`❌ ${sourceName}: ${task.id} 未更新 (not found at the source)`,
		);
		return null;
	}
	const { status } = issue;
	const type = remote.statuses.find((s) => s.name === status)?.type;
	const moved =
		mapRemoteToLocalStatus(
			status,
			getStatusTransitions(config),
			localConfig,
		) !== "pending" ||
		type === "started" ||
		type === "completed" ||
		type === "canceled";
	if (moved) {
		contested.add(task.id);
		console.error(
			`❌ ${sourceName}: ${task.id} is already ${status} at the source; not claimed. 'ttt sync ${task.id}' refreshes this machine's copy. (claim checks the source first: that narrows, but cannot close, the window in which two machines both claim a ticket.)`,
		);
		return null;
	}
	task.status = status;
	return issue;
}

/**
 * The source target of a remote-mode claim: its in-progress status and the
 * team's statuses. Exits 1 before anything changes when the source cannot
 * give them.
 */
export async function connectSource(
	config: Config,
	localConfig: LocalConfig,
): Promise<SourceTarget> {
	const target = await resolveSourceTarget(
		config,
		localConfig,
		getStatusTransitions(config).in_progress,
	);
	if (!target.ok) {
		fail(
			target.errorCode ?? "refused",
			`❌ ${getSourceName(config)}: cannot claim (${target.reason}). No ticket claimed.`,
		);
	}
	return target.value;
}

/**
 * The ticket as the source has it now: the cached copy with the source's
 * status and assignee, and the local status they stand for. The claim is
 * decided from this, never from what cycle.toon last recorded. A ticket the
 * source cannot read, or does not have, stops the batch before anything
 * changes.
 */
export async function readAtSource(
	remote: SourceTarget,
	task: Task,
	config: Config,
	localConfig: LocalConfig,
): Promise<Task> {
	const sourceName = getSourceName(config);
	let issue: Awaited<ReturnType<SourceTarget["adapter"]["searchIssue"]>>;
	try {
		issue = await remote.adapter.searchIssue(task.id);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		fail(
			classify(error).code,
			`❌ ${sourceName}: cannot read ${task.id} (${message}). No ticket claimed.`,
			{ id: task.id },
		);
	}
	if (!issue) {
		fail(
			"not_found",
			`❌ ${sourceName}: ${task.id} is not at the source. No ticket claimed.`,
			{ id: task.id },
		);
	}
	if (issue.createdAt) createdAt.set(task.id, issue.createdAt);
	if (issue.boardId) boardOf.set(task.id, issue.boardId);
	const assigned = assigneeFields(
		issue,
		getUserIdentities(config, localConfig),
	);
	const view: Task = {
		...task,
		link: issue.link ?? task.link,
		status: issue.status,
		...(assigned.trelloMemberIds
			? { trelloMemberIds: assigned.trelloMemberIds }
			: {}),
		assignee: assigned.assignee,
		assignees: assigned.assignees,
	};
	const type = remote.statuses.find((s) => s.name === issue.status)?.type;
	applyLocalStatus(
		view,
		"pull",
		localStatusOfType(
			type,
			mapRemoteToLocalStatus(
				issue.status,
				getStatusTransitions(config),
				localConfig,
			),
		),
	);
	return view;
}

/**
 * What a claim writes to cycle.toon for one ticket: its local status, and
 * the source's status and assignee when the claim read them there. Every
 * other field stays as cycle.toon holds it at the write, so an estimate or
 * a branch another command wrote during the claim is kept (A-F015). A
 * ticket cycle.toon lacks is added.
 */
export function claimWrite(task: Task, read: boolean): TicketWrite<"claim"> {
	return {
		id: task.id,
		fields: read
			? {
					localStatus: task.localStatus,
					status: task.status,
					...("claimAssignment" in task
						? { claimAssignment: task.claimAssignment }
						: {}),
					...(task.trelloMemberIds
						? { trelloMemberIds: task.trelloMemberIds }
						: {}),
					assignee: task.assignee,
					assignees: task.assignees,
				}
			: { localStatus: task.localStatus },
		add: task,
	};
}

/** Record the claims in cycle.toon (see claimWrite). */
export async function storeClaims(
	tasks: Task[],
	wasRead: (task: Task) => boolean,
): Promise<void> {
	await writeTickets(
		"claim",
		(current) =>
			current && { tickets: tasks.map((t) => claimWrite(t, wasRead(t))) },
	);
}

/**
 * Claim the tickets: at the source first in remote mode (`remote`), then
 * in cycle.toon. A refused or unverified claim leaves the cache unchanged.
 */
export async function applyClaims(
	toClaim: Task[],
	config: Config,
	localConfig: LocalConfig,
	remote: SourceTarget | null,
	wasRead: (task: Task) => boolean,
): Promise<Task[]> {
	const sourceName = getSourceName(config);
	const user = claimUser(config, localConfig);

	const claimed: Task[] = [];
	for (const task of toClaim) {
		if (remote) {
			const current = await stillFree(
				remote,
				task,
				config,
				localConfig,
				sourceName,
			);
			if (
				!current ||
				!(await pushRemoteStatus(remote, task, current, sourceName, user))
			)
				continue;
		}
		applyLocalStatus(task, "claim");
		claimed.push(task);
		console.log(`Local: ${task.id} → in-progress`);
	}

	if (claimed.length > 0) {
		await storeClaims(claimed, wasRead);
	}

	if (!remote) {
		console.log(
			`(${sourceName} status not updated - use 'sync --update' to push)`,
		);
	}
	return claimed;
}
