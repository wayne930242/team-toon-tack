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

/**
 * True when cycle.toon records that `sync --update` pushed the ticket's
 * latest review. Only a valid timestamp counts: a missing, empty, null, or
 * unparsable `reviewPushedAt` means it was never pushed.
 */
export function reviewPushed(task: Pick<Task, "reviewPushedAt">): boolean {
	const at: unknown = task.reviewPushedAt;
	return typeof at === "string" && at !== "" && !Number.isNaN(Date.parse(at));
}

/**
 * Local intent: with status_source local, a local status change that waits
 * for `sync --update`, because it has a push target from the status the
 * cache last saw. The push and the sync's merge both read it through this
 * one rule, so they cannot disagree about what waits
 * (docs/specs/2026-11-29-sync-merge.md).
 */
export function hasLocalIntent(
	task: Task,
	transitions: StatusTransitions,
	localConfig: LocalConfig,
): boolean {
	return (
		localConfig.status_source === "local" &&
		updateTarget(task, transitions, localConfig) !== undefined
	);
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

/** What a push did: how many tickets moved, and the ones that did not. */
export interface PushResult {
	pushed: number;
	failed: string[];
	/** Tickets whose local review this push moved to the testing status */
	reviewed: string[];
	/** When the push ran */
	at: string;
}

/** The progress line a push starts with; the caller prints it before its queries. */
export function announcePush(sourceName: string): void {
	console.log(`Pushing local status changes to ${sourceName}...`);
}

/**
 * Push every task that needs it. A ticket that fails is reported and the
 * rest still go; the caller exits non-zero when any failed.
 */
export async function pushLocalStatuses(
	tasks: Task[],
	plan: PushPlan,
): Promise<PushResult> {
	let pushCount = 0;
	const failed: string[] = [];
	const reviewed: string[] = [];
	const at = new Date().toISOString();

	for (const task of tasks) {
		const targetName = plan.targetFor(task);
		if (!targetName) continue;
		const targetId = plan.statusId(targetName);
		if (!targetId) {
			console.error(
				`  Failed to update ${task.id}: ${plan.sourceName} has no status "${targetName}"`,
			);
			failed.push(task.id);
			continue;
		}

		const result = await plan.write(task, targetId);
		if (result.success) {
			console.log(`  ${task.id} → ${targetName}`);
			pushCount++;
			if (task.localStatus === "in-review") reviewed.push(task.id);
		} else {
			console.error(`  Failed to update ${task.id}:`, result.error);
			failed.push(task.id);
		}
	}

	if (pushCount > 0) {
		console.log(`Pushed ${pushCount} status updates to ${plan.sourceName}.`);
	} else if (failed.length === 0) {
		console.log("No local changes to push.");
	}
	return { pushed: pushCount, failed, reviewed, at };
}

/**
 * A ticket whose local status still waits for `sync --update`: its push in
 * this run failed, or it holds local intent. A full sync reads it again
 * while it is open at the source, though it left the filter, so the next
 * `sync --update` can still push it.
 */
export function awaitsPush(
	task: Task,
	transitions: StatusTransitions,
	localConfig: LocalConfig,
	failed: readonly string[] = [],
): boolean {
	return (
		failed.includes(task.id) || hasLocalIntent(task, transitions, localConfig)
	);
}

/** After the sync: a push that failed makes the command exit non-zero. */
export function reportPushFailures(
	result: PushResult | undefined,
	sourceName: string,
): void {
	if (!result || result.failed.length === 0) return;
	console.error(
		`Not pushed to ${sourceName}: ${result.failed.join(", ")}. Their local status is kept; rerun 'ttt sync --update' to push them.`,
	);
	process.exitCode = 1;
}
