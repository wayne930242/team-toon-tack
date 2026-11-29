/**
 * `ttt sync --update`: push local statuses to the source, one ticket at a
 * time. A ticket that fails is reported and the rest still go.
 */
import type { LocalConfig, StatusTransitions, Task } from "../../utils.js";
import { getReviewStatuses } from "../status-helpers.js";

/**
 * Where `sync --update` moves a ticket, the same on every source: a local
 * claim to the in-progress status, a local review to the testing status,
 * a local completion to the done status (where remote-mode `ttt done`
 * leaves it in simple mode). A ticket already there stays.
 */
export function updateTarget(
	task: Task,
	transitions: StatusTransitions,
	localConfig: LocalConfig,
): string | undefined {
	switch (task.localStatus) {
		case "in-progress":
			return task.status !== transitions.in_progress
				? transitions.in_progress
				: undefined;
		case "in-review": {
			const testing = transitions.testing ?? localConfig.dev_testing_status;
			const there = [
				transitions.done,
				...getReviewStatuses(transitions, localConfig),
			];
			return testing && !there.includes(task.status) ? testing : undefined;
		}
		case "completed":
			return task.status !== transitions.done ? transitions.done : undefined;
		default:
			return undefined;
	}
}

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
