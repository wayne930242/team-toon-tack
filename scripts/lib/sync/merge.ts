/**
 * What a sync does with the tickets it fetched: sort them, merge one ticket
 * into the cache, and build the cycle.toon it writes.
 */
import {
	type CycleData,
	getPrioritySortIndex,
	type Task,
	updateCycleData,
} from "../../utils.js";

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

/** Write cycle.toon with the synced tickets under one cycle. */
export async function saveSynced(
	cycle: { cycleId: string; cycleName: string },
	tasks: Task[],
): Promise<void> {
	await updateCycleData(() => ({
		cycleId: cycle.cycleId,
		cycleName: cycle.cycleName,
		updatedAt: new Date().toISOString(),
		tasks,
	}));
}
