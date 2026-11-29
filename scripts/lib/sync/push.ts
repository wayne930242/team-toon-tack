/**
 * `ttt sync --update`: push local statuses to the source, one ticket at a
 * time. A ticket that fails is reported and the rest still go.
 */
import type { Task } from "../../utils.js";

export interface PushPlan {
	/** The source's name in messages ("Linear", "Trello") */
	sourceName: string;
	/** The status name to move this ticket to, or undefined to leave it */
	targetFor: (task: Task) => string | undefined;
	/** The source's id of a status name, or undefined when it has none */
	statusId: (name: string) => string | undefined;
	/** Move one ticket at the source */
	write: (
		task: Task,
		statusId: string,
	) => Promise<{ success: boolean; error?: unknown }>;
}

/** Push every task that needs it; returns how many moved. */
export async function pushLocalStatuses(
	tasks: Task[],
	plan: PushPlan,
): Promise<number> {
	console.log(`Pushing local status changes to ${plan.sourceName}...`);
	let pushCount = 0;

	for (const task of tasks) {
		const targetName = plan.targetFor(task);
		if (!targetName) continue;
		const targetId = plan.statusId(targetName);
		if (!targetId) continue;

		const result = await plan.write(task, targetId);
		if (result.success) {
			console.log(`  ${task.id} → ${targetName}`);
			pushCount++;
		} else {
			console.error(`  Failed to update ${task.id}:`, result.error);
		}
	}

	if (pushCount > 0) {
		console.log(`Pushed ${pushCount} status updates to ${plan.sourceName}.`);
	} else {
		console.log("No local changes to push.");
	}
	return pushCount;
}
