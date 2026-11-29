/**
 * What a sync does with the tickets it read: merge them into cycle.toon as
 * it is when the sync writes, and save. The source adapters only read; every
 * decision about a cached ticket's local fields is made here, from the cache
 * as the sync read it (base), the cache at the write (local), and the read.
 */
import {
	type CycleData,
	getPrioritySortIndex,
	type LocalConfig,
	preserveLocalTaskFields,
	type StatusTransitions,
	type Task,
	updateCycleData,
} from "../../utils.js";
import { applyLocalStatus, resolvePull } from "../local-status.js";

/** Sort tasks in place by the configured priority order. */
export function sortByPriority(
	tasks: Task[],
	priorityOrder?: string[],
): Task[] {
	return tasks.sort((a, b) => {
		const pa = getPrioritySortIndex(a.priority, priorityOrder);
		const pb = getPrioritySortIndex(b.priority, priorityOrder);
		return pa - pb;
	});
}

/**
 * One ticket as the sync read it from the source. `task` holds the source's
 * fields only; its `localStatus` is the one a ticket new to the cache gets.
 * `closed` is the source's own word that the ticket is finished (a Linear
 * state of type completed or canceled, Trello's done list).
 */
export interface SourceRead {
	task: Task;
	closed: boolean;
}

/** What the merge needs to know about the workspace. */
export interface MergeContext {
	/** status_source: remote writes the source at once, local waits for --update */
	mode: "remote" | "local";
	transitions: StatusTransitions;
	localConfig: LocalConfig;
}

/** True when another command changed the ticket's statuses since the sync started. */
function changedSince(cached: Task, started: Task | undefined): boolean {
	return (
		!started ||
		started.localStatus !== cached.localStatus ||
		started.status !== cached.status
	);
}

/**
 * The ticket cycle.toon holds after the sync read it, given the cache as
 * the sync read it (`base`) and as it is at the write (`local`).
 */
export function mergeTicket(
	base: Task | undefined,
	local: Task | undefined,
	read: SourceRead,
	ctx: MergeContext,
): Task {
	const pull = (from: Task, remoteStatus: string) =>
		resolvePull(
			from.localStatus,
			remoteStatus,
			ctx.transitions,
			ctx.localConfig,
			{ mode: ctx.mode, seenStatus: from.status },
		);
	const fetched = read.task;
	if (!local) {
		if (!base) return fetched;
		return preserveLocalTaskFields(
			{ ...fetched, localStatus: pull(base, fetched.status) },
			base,
		);
	}
	const next = preserveLocalTaskFields({ ...fetched }, base);
	if (changedSince(local, base)) {
		// Newer than this sync's read of the source: the next sync reads it
		next.status = local.status;
		applyLocalStatus(next, "pull", local.localStatus);
	} else {
		applyLocalStatus(next, "pull", pull(local, fetched.status));
	}
	return preserveLocalTaskFields(next, local);
}

export interface MergeSyncInput {
	/** cycle.toon as the sync read it before it pushed and fetched */
	base: CycleData | null;
	/** cycle.toon as it is at the write, under its lock */
	local: CycleData | null;
	/** The tickets the sync read */
	reads: SourceRead[];
	/** Tickets whose lookup failed: they stay as cycle.toon holds them */
	keepAsIs?: ReadonlySet<string>;
	/** A single-ticket sync: the id it was given */
	singleIssueId?: string;
	/** The push this sync ran first: its reviews are recorded on the tickets */
	pushed?: { reviewed: string[]; at: string };
	ctx: MergeContext;
	priorityOrder?: string[];
}

/**
 * The tickets cycle.toon holds after a sync. A full sync keeps the tickets
 * it read, and of the others those another command added or changed after
 * the sync read cycle.toon (its filter ran before that change, so it says
 * nothing about them). A single-ticket sync replaces that one ticket and
 * keeps the others; the ticket is matched by the id the source returned,
 * not the one typed, so a Trello card synced by its full id replaces the
 * copy cached under its shortLink.
 */
export function mergeSync(input: MergeSyncInput): Task[] {
	const base = new Map(input.base?.tasks.map((t) => [t.id, t]));
	const local = new Map(input.local?.tasks.map((t) => [t.id, t]));
	const reviewed = new Set(input.pushed?.reviewed);
	const tasks: Task[] = [];
	const read = new Set<string>();
	for (const r of input.reads) {
		read.add(r.task.id);
		const id = r.task.id;
		const merged = mergeTicket(base.get(id), local.get(id), r, input.ctx);
		// A review this sync pushed is on record, so a later send-back shows
		if (reviewed.has(id)) merged.reviewPushedAt = input.pushed?.at;
		tasks.push(merged);
	}
	for (const copy of input.local?.tasks ?? []) {
		if (read.has(copy.id)) continue;
		if (input.singleIssueId) {
			if (copy.id !== input.singleIssueId) tasks.push(copy);
		} else if (
			input.keepAsIs?.has(copy.id) ||
			changedSince(copy, base.get(copy.id))
		) {
			tasks.push(copy);
		}
	}
	return sortByPriority(tasks, input.priorityOrder);
}

/** Write the synced tickets under one cycle (see mergeSync). */
export async function saveSynced(
	cycle: { cycleId: string; cycleName: string },
	input: Omit<MergeSyncInput, "local">,
): Promise<void> {
	await updateCycleData((current) => ({
		cycleId: cycle.cycleId,
		cycleName: cycle.cycleName,
		updatedAt: new Date().toISOString(),
		tasks: mergeSync({ ...input, local: current }),
	}));
}
