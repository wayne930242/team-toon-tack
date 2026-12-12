/** A remote-mode claim at the source: read it first, then move it, then store it. */

import { NO_CLAIMER } from "../lib/adapters/types.js";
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
 * ticket does not stop the batch; it stays as it was. A source with its own
 * claim write (a forge: label and assignee, then a re-read) claims through
 * it for `me`. Returns whether the source took it.
 */
export async function pushRemoteStatus(
	remote: SourceTarget,
	task: Task,
	statusName: string,
	sourceName: string,
	me?: string,
): Promise<boolean> {
	const sourceId = task.sourceId ?? task.linearId;
	if (!sourceId) {
		console.error(`❌ ${sourceName}: ${task.id} 未更新 (no source id)`);
		return false;
	}
	if (remote.adapter.claimIssue) {
		return claimAtSource(remote, task, statusName, sourceName, me);
	}
	const moved: Outcome<void> = await writeSourceStatus(remote, sourceId);
	if (!moved.ok) {
		if (moved.errorCode) failedCodes.set(task.id, moved.errorCode);
		console.error(`❌ ${sourceName}: ${task.id} 未更新 (${moved.reason})`);
		return false;
	}
	// The claim holds only when the source shows it: read it back
	const shown = await readBackStatus(remote, task, statusName);
	if (shown !== statusName) {
		console.error(
			`❌ ${sourceName}: ${task.id} 未更新 (${shown === undefined ? "cannot read it back after the write" : `the source shows ${shown} after the write`}; check the ticket at the source)`,
		);
		return false;
	}
	task.status = statusName;
	console.log(`${sourceName}: ${task.id} → ${statusName}`);
	return true;
}

/**
 * The ticket's status at the source after a claim wrote `expected`; a read
 * that lags the write is retried a few times. Undefined when it cannot be
 * read.
 */
async function readBackStatus(
	remote: SourceTarget,
	task: Task,
	expected: string,
	attempts = 3,
): Promise<string | undefined> {
	let shown: string | undefined;
	for (let attempt = 1; attempt <= attempts; attempt++) {
		try {
			shown = (await remote.adapter.searchIssue(task.id))?.status;
		} catch {
			shown = undefined;
		}
		if (shown === expected || attempt === attempts) return shown;
		await new Promise((resolve) => setTimeout(resolve, 300 * attempt));
	}
	return shown;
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
export async function stillFree(
	remote: SourceTarget,
	task: Task,
	config: Config,
	localConfig: LocalConfig,
	sourceName: string,
): Promise<boolean> {
	let status: string | undefined;
	try {
		status = (await remote.adapter.searchIssue(task.id))?.status;
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		console.error(
			`❌ ${sourceName}: ${task.id} 未更新 (cannot read it: ${message})`,
		);
		return false;
	}
	if (status === undefined) {
		console.error(
			`❌ ${sourceName}: ${task.id} 未更新 (not found at the source)`,
		);
		return false;
	}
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
		return false;
	}
	task.status = status;
	return true;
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
 * in cycle.toon. A ticket the source refused is left as it was. Returns the
 * tickets claimed.
 */
export async function applyClaims(
	toClaim: Task[],
	config: Config,
	localConfig: LocalConfig,
	remote: SourceTarget | null,
	wasRead: (task: Task) => boolean,
): Promise<Task[]> {
	const sourceName = getSourceName(config);
	const transitions = getStatusTransitions(config);
	const [me] = getUserIdentities(config, localConfig);

	const claimed: Task[] = [];
	for (const task of toClaim) {
		if (
			remote &&
			!(await stillFree(remote, task, config, localConfig, sourceName))
		) {
			continue;
		}
		if (
			remote &&
			!(await pushRemoteStatus(
				remote,
				task,
				transitions.in_progress,
				sourceName,
				me,
			))
		) {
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
