/**
 * What a sync does with the tickets it fetched: sort them, merge them into
 * cycle.toon as it is when the sync writes, and save.
 */
import {
	type CycleData,
	getPrioritySortIndex,
	preserveLocalTaskFields,
	type Task,
	updateCycleData,
} from "../../utils.js";
import { applyLocalStatus } from "../local-status.js";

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
 * The tickets cycle.toon holds after a sync. A full sync replaces the list
 * with what the source returned; a single-ticket sync replaces that one
 * ticket and keeps the others. The ticket is matched by the id the source
 * returned, not the one typed: a Trello card synced by its full id replaces
 * the copy cached under its shortLink.
 */
export function mergeSynced(
	synced: Task[],
	existing: CycleData | null,
	singleIssueId: string | undefined,
	priorityOrder?: string[],
): Task[] {
	if (!singleIssueId || !existing) return synced;
	const replaced = new Set([singleIssueId, ...synced.map((t) => t.id)]);
	const others = existing.tasks.filter((t) => !replaced.has(t.id));
	return sortByPriority([...others, ...synced], priorityOrder);
}

export interface SaveSyncedOptions {
	singleIssueId?: string;
	priorityOrder?: string[];
	/**
	 * The local status of a synced ticket, given the copy cycle.toon holds
	 * when the sync writes: another command may have changed it while the
	 * sync fetched.
	 */
	pull: (synced: Task, cached: Task) => Task["localStatus"];
	/**
	 * cycle.toon's tickets as the sync read them before fetching. A ticket
	 * whose cached copy changed since was written by another command after
	 * the fetch may have read the source, so it keeps that copy's statuses.
	 */
	startedFrom: Map<string, Task>;
	/** The push this sync ran first: its reviews are recorded on the tickets */
	pushed?: { reviewed: string[]; at: string };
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
 * Write the synced tickets under one cycle. Each one is resolved against
 * cycle.toon as it is at the write, so a claim made while the sync fetched
 * is kept, with its local fields and the source status it wrote. A full
 * sync also keeps a ticket it did not fetch that another command added or
 * changed after the sync read cycle.toon: the sync's filter ran before
 * that change, so it says nothing about the ticket.
 */
export async function saveSynced(
	cycle: { cycleId: string; cycleName: string },
	synced: Task[],
	options: SaveSyncedOptions,
): Promise<void> {
	await updateCycleData((current) => {
		const cached = new Map(current?.tasks.map((t) => [t.id, t]));
		const tasks = synced.map((task) => {
			const copy = cached.get(task.id);
			if (!copy) return task;
			const next = { ...task };
			if (changedSince(copy, options.startedFrom.get(task.id))) {
				// Newer than this sync's read of the source: the next sync reads it
				next.status = copy.status;
				applyLocalStatus(next, "pull", copy.localStatus);
			} else {
				applyLocalStatus(next, "pull", options.pull(task, copy));
			}
			return preserveLocalTaskFields(next, copy);
		});
		// A review this sync pushed is on record, so a later send-back shows
		const reviewed = new Set(options.pushed?.reviewed);
		for (const task of tasks) {
			if (reviewed.has(task.id)) task.reviewPushedAt = options.pushed?.at;
		}
		if (!options.singleIssueId) {
			const fetched = new Set(tasks.map((t) => t.id));
			for (const copy of current?.tasks ?? []) {
				if (fetched.has(copy.id)) continue;
				if (changedSince(copy, options.startedFrom.get(copy.id))) {
					tasks.push(copy);
				}
			}
		}
		sortByPriority(tasks, options.priorityOrder);
		return {
			cycleId: cycle.cycleId,
			cycleName: cycle.cycleName,
			updatedAt: new Date().toISOString(),
			tasks: mergeSynced(
				tasks,
				current,
				options.singleIssueId,
				options.priorityOrder,
			),
		};
	});
}
