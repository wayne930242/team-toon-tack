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
 * ticket and keeps the others.
 */
export function mergeSynced(
	synced: Task[],
	existing: CycleData | null,
	singleIssueId: string | undefined,
	priorityOrder?: string[],
): Task[] {
	if (!singleIssueId || !existing) return synced;
	const others = existing.tasks.filter((t) => t.id !== singleIssueId);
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
}

/**
 * Write the synced tickets under one cycle. Each one is resolved against
 * cycle.toon as it is at the write, so a claim made while the sync fetched
 * is kept, with its local fields.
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
			applyLocalStatus(next, "pull", options.pull(task, copy));
			return preserveLocalTaskFields(next, copy);
		});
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
