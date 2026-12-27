/**
 * `ttt sync --update`: push local statuses to the source, one ticket at a
 * time. A ticket that fails is reported and the rest still go.
 */
import type { CycleData, LocalConfig, Task } from "../../utils.js";
import type { SourceWrite } from "../adapters/types.js";
import {
	batchCode,
	classify,
	type ErrorCode,
	markFailed,
	writeErrorCode,
} from "../machine/index.js";
import {
	getReviewStatuses,
	type SyncTransitions,
	writesSource,
} from "../ticket-state.js";

/**
 * Where `sync --update` moves a ticket, the same on every source: a local
 * claim to the in-progress status, a local review to the testing status,
 * a local completion to the done status (where remote-mode `ttt done`
 * leaves it in simple mode). A ticket already there stays.
 */
export function updateTarget(
	task: Task,
	transitions: SyncTransitions,
	localConfig: LocalConfig,
): string | undefined {
	switch (task.localStatus) {
		case "in-progress":
			return task.status !== transitions.in_progress
				? transitions.in_progress
				: undefined;
		case "in-review": {
			const testing =
				transitions.reviewTarget ??
				transitions.testing ??
				localConfig.dev_testing_status;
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
	transitions: SyncTransitions,
	localConfig: LocalConfig,
): boolean {
	return (
		!writesSource(localConfig) &&
		updateTarget(task, transitions, localConfig) !== undefined
	);
}

/** A ticket at the source, as the push reads it before it writes. */
export interface SourceState {
	status: string;
	/**
	 * The source's own word that the ticket is finished (isClosedStatus in
	 * ticket-state.ts)
	 */
	closed: boolean;
}

export interface PushPlan {
	/** The source's name in messages ("Linear", "Trello") */
	sourceName: string;
	/**
	 * The ticket at the source now: null when the source does not have it;
	 * throws when the read fails. A single-ticket sync answers from the
	 * lookup it already made
	 */
	read: (task: Task) => Promise<SourceState | null>;
	/** The status name to move this ticket to, or undefined to leave it */
	targetFor: (task: Task) => string | undefined;
	/** The source's id of a status name, or undefined when it has none */
	statusId: (name: string) => string | undefined;
	/** Move one ticket at the source */
	write: (task: Task, statusId: string) => Promise<SourceWrite>;
}

/** What a push did: how many tickets moved, and the ones that did not. */
export interface PushResult {
	pushed: number;
	failed: string[];
	/** Each failed ticket's code in the exit-code table, in order */
	items: { id: string; code: ErrorCode }[];
	/** Tickets whose local review this push moved to the testing status */
	reviewed: string[];
	/** When the push ran */
	at: string;
}

/** The push this run made (`ttt sync --update`), for its --json result. */
export let lastPush: PushResult | undefined;

/** The progress line a push starts with; the caller prints it before its queries. */
export function announcePush(sourceName: string): void {
	console.log(`Pushing local status changes to ${sourceName}...`);
}

/**
 * Push every task that needs it. Each is read at the source first, and that
 * read decides, not the status cycle.toon last saw: a ticket the source
 * already shows the change on is left, and one closed there is not pushed,
 * since a closed ticket ends local intent (A-F014). A ticket whose read or
 * push fails is reported and the rest still go; the caller exits non-zero
 * when any failed.
 */
export async function pushLocalStatuses(
	tasks: Task[],
	plan: PushPlan,
): Promise<PushResult> {
	let pushCount = 0;
	const failed: string[] = [];
	const items: { id: string; code: ErrorCode }[] = [];
	const fail = (id: string, code: ErrorCode) => {
		failed.push(id);
		items.push({ id, code });
	};
	const reviewed: string[] = [];
	const at = new Date().toISOString();

	for (const task of tasks) {
		// Only a ticket whose local status waits for a push is read
		if (!plan.targetFor(task)) continue;
		let state: SourceState | null;
		try {
			state = await plan.read(task);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			console.error(
				`  Failed to update ${task.id}: cannot read it at ${plan.sourceName} (${message})`,
			);
			fail(task.id, classify(error).code);
			continue;
		}
		if (!state) {
			console.log(`  ${task.id} is not at ${plan.sourceName}; not pushed`);
			continue;
		}
		const targetName = plan.targetFor({ ...task, status: state.status });
		if (!targetName) continue;
		if (state.closed) {
			console.log(
				`  ${task.id} is ${state.status} at ${plan.sourceName}, closed there; not pushed`,
			);
			continue;
		}
		const targetId = plan.statusId(targetName);
		if (!targetId) {
			console.error(
				`  Failed to update ${task.id}: ${plan.sourceName} has no status "${targetName}"`,
			);
			fail(task.id, "not_found");
			continue;
		}

		const result = await plan.write(task, targetId);
		if (result.success) {
			console.log(`  ${task.id} → ${targetName}`);
			pushCount++;
			if (task.localStatus === "in-review") reviewed.push(task.id);
		} else {
			console.error(`  Failed to update ${task.id}: ${result.error}`);
			fail(task.id, writeErrorCode(result));
		}
	}

	if (pushCount > 0) {
		console.log(`Pushed ${pushCount} status updates to ${plan.sourceName}.`);
	} else if (failed.length === 0) {
		console.log("No local changes to push.");
	}
	return { pushed: pushCount, failed, items, reviewed, at };
}

/**
 * A ticket whose local status still waits for `sync --update`: its push in
 * this run failed, or it holds local intent. A full sync reads it again
 * while it is open at the source, though it left the filter, so the next
 * `sync --update` can still push it.
 */
export function awaitsPush(
	task: Task,
	transitions: SyncTransitions,
	localConfig: LocalConfig,
	failed: readonly string[] = [],
): boolean {
	return (
		failed.includes(task.id) || hasLocalIntent(task, transitions, localConfig)
	);
}

/**
 * `awaitsPush` on the copy of a ticket cycle.toon held when the sync read
 * it, by id: false for a ticket it did not hold.
 */
export function cachedAwaitsPush(
	cached: CycleData | null,
	transitions: SyncTransitions,
	localConfig: LocalConfig,
	failed: readonly string[] = [],
): (id: string) => boolean {
	const byId = new Map(cached?.tasks.map((t) => [t.id, t]));
	return (id) => {
		const task = byId.get(id);
		return (
			task !== undefined && awaitsPush(task, transitions, localConfig, failed)
		);
	};
}

/** After the sync: a push that failed makes the command exit non-zero. */
export function reportPushFailures(
	result: PushResult | undefined,
	sourceName: string,
): void {
	lastPush = result;
	if (!result || result.failed.length === 0) return;
	const message = `Not pushed to ${sourceName}: ${result.failed.join(", ")}. Their local status is kept; rerun 'ttt sync --update' to push them.`;
	console.error(message);
	markFailed(batchCode(result.items.map((item) => item.code)), message, {
		notPushed: result.failed,
		items: result.items,
	});
}
