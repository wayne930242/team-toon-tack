/**
 * What work order commands do at the task source (Linear/Trello) and in the
 * local cycle data. Order files are not touched here.
 */

import {
	type Config,
	type CycleData,
	findTaskByIssueId,
	getSourceName,
	type LocalConfig,
	type Task,
} from "../../utils.js";
import {
	createAdapter,
	type SourceStatus,
	type TaskSourceAdapter,
} from "../adapters/index.js";
import { type TicketWrite, writeTickets } from "../cycle-cache.js";
import { applyLocalStatus, type LocalStatusEvent } from "../local-status.js";
import {
	batchCode,
	classify,
	type ErrorCode,
	markFailed,
	writeErrorCode,
} from "../machine/index.js";
import {
	getStatusTransitions,
	mapRemoteToLocalStatus,
} from "../status-helpers.js";
import { OrderError } from "./types.js";

export interface OrderRemote {
	adapter: TaskSourceAdapter;
	statuses: SourceStatus[];
	sourceName: string;
}

/**
 * Outcome of one ticket in a batch command. A failure carries its code in
 * the exit-code table, so the batch exits by the shared precedence.
 */
export type TicketResult =
	| {
			id: string;
			ok: true;
			detail: string;
			/** ok, but the source was left as it was */
			unchanged?: boolean;
	  }
	| { id: string; ok: false; detail: string; code: ErrorCode };

/** The failed tickets of a batch, each with its code. */
export function failedItems(
	results: readonly TicketResult[],
): { id: string; code: ErrorCode }[] {
	return results.flatMap((r) => (r.ok ? [] : [{ id: r.id, code: r.code }]));
}

/**
 * Record a batch with failed tickets: it exits by the shared precedence
 * over their codes, and `details.items` lists each one's code.
 */
export function markBatchFailed(
	results: readonly TicketResult[],
	message: string,
	details: Record<string, unknown> = {},
): void {
	const items = failedItems(results);
	markFailed(batchCode(items.map((item) => item.code)), message, {
		...details,
		items,
	});
}

export function sourceNameOf(config: Config): string {
	return getSourceName(config);
}

/** True when commands change the source; false keeps them local-only. */
export function writesRemote(localConfig: LocalConfig): boolean {
	return (localConfig.status_source || "remote") === "remote";
}

export async function connectRemote(
	config: Config,
	localConfig: LocalConfig,
): Promise<OrderRemote> {
	const teamId = config.teams[localConfig.team]?.id;
	if (!teamId) {
		throw new OrderError(
			`Team "${localConfig.team}" from local.toon is not in config.toon; run 'ttt init' or fix the team key.`,
			"not_found",
		);
	}
	const adapter = createAdapter(config);
	return {
		adapter,
		statuses: await adapter.getStatuses(teamId),
		sourceName: sourceNameOf(config),
	};
}

/** The status `ttt order review` moves tickets to. */
export function resolveReviewStatus(
	config: Config,
	localConfig: LocalConfig,
	override?: string,
): string {
	const name =
		override ??
		getStatusTransitions(config).testing ??
		localConfig.dev_testing_status;
	if (!name) {
		throw new OrderError(
			"No testing status is configured. Set one with 'ttt config status' (status_transitions.testing) or pass --status <name>.",
		);
	}
	return name;
}

/**
 * Move tickets to `statusName` at the source. Only the status changes, so the
 * assignee stays. One failing ticket does not stop the others.
 */
export async function moveToStatus(
	ticketIds: string[],
	statusName: string,
	remote: OrderRemote,
	localTasks: Task[],
	doneStatus?: string,
	/** A ticket canceled at the source counts as moved and stays canceled */
	options: { leaveCanceled?: boolean } = {},
): Promise<TicketResult[]> {
	const status = remote.statuses.find((s) => s.name === statusName);
	if (!status) {
		throw new OrderError(
			`Status "${statusName}" does not exist at the source. Available: ${remote.statuses.map((s) => s.name).join(", ")}.`,
			"not_found",
		);
	}

	const results: TicketResult[] = [];
	for (const id of ticketIds) {
		try {
			// Read the current status: the local copy may be stale
			const issue = await remote.adapter.searchIssue(id);
			const local = findTaskByIssueId(localTasks, id);
			const sourceId = issue?.sourceId ?? local?.sourceId ?? local?.linearId;
			if (!issue || !sourceId) {
				results.push({
					id,
					ok: false,
					detail: "not found at the source",
					code: "not_found",
				});
				continue;
			}
			const type =
				issue.statusType ??
				remote.statuses.find((s) => s.name === issue.status)?.type;
			if (type === "canceled" && options.leaveCanceled) {
				results.push({
					id,
					ok: true,
					unchanged: true,
					detail: `is ${issue.status} at the source; left as it is`,
				});
				continue;
			}
			// Trello lists carry no type, so the done name is checked too
			if (
				type === "completed" ||
				type === "canceled" ||
				(issue.statusType === undefined &&
					doneStatus !== undefined &&
					issue.status === doneStatus)
			) {
				// Never reopen a closed ticket by sending it to review
				results.push({
					id,
					ok: false,
					detail: `is ${issue.status} at the source; reopen it there first, or drop it from the order`,
					code: "refused",
				});
				continue;
			}
			const update = await remote.adapter.updateIssueStatus(
				sourceId,
				status.id,
			);
			results.push(
				update.success
					? { id, ok: true, detail: `→ ${statusName}` }
					: {
							id,
							ok: false,
							detail: update.error ?? "status update failed",
							code: writeErrorCode(update),
						},
			);
		} catch (error) {
			const { code, message } = classify(error);
			results.push({ id, ok: false, detail: message, code });
		}
	}
	return results;
}

/** The local status each order command records in local mode, by event. */
const LOCAL_EVENT: Partial<Record<Task["localStatus"], LocalStatusEvent>> = {
	"in-review": "review",
	"in-progress": "rework",
	completed: "complete",
};

/**
 * Mirror new statuses into cycle.toon for the tickets it holds. `statusName`
 * null means the source was not written (status_source: local): only the
 * local status moves.
 */
export async function recordLocalStatuses(
	updates: Map<string, string | null>,
	localStatus: Task["localStatus"],
	config: Config,
	localConfig: LocalConfig,
): Promise<void> {
	if (updates.size === 0) return;
	await writeTickets("order", (data) => {
		if (!data) return null;
		const tickets = statusWrites(
			data,
			updates,
			localStatus,
			config,
			localConfig,
		);
		return tickets.length > 0 ? { tickets } : null;
	});
}

/** The fields each update sets, from the copy cycle.toon holds now. */
function statusWrites(
	data: CycleData,
	updates: Map<string, string | null>,
	localStatus: Task["localStatus"],
	config: Config,
	localConfig: LocalConfig,
): TicketWrite<"order">[] {
	const writes: TicketWrite<"order">[] = [];
	for (const [id, statusName] of updates) {
		const task = findTaskByIssueId(data.tasks, id);
		if (!task) continue;
		if (statusName === null) {
			applyLocalStatus(task, LOCAL_EVENT[localStatus] ?? "set", localStatus);
			// The source has not seen this change: a review pushed before it
			// is no longer the ticket's latest
			writes.push({
				id: task.id,
				fields: { localStatus: task.localStatus, reviewPushedAt: undefined },
			});
		} else {
			applyLocalStatus(
				task,
				"pull",
				mapRemoteToLocalStatus(
					statusName,
					getStatusTransitions(config),
					localConfig,
				),
			);
			writes.push({
				id: task.id,
				fields: { status: statusName, localStatus: task.localStatus },
			});
		}
	}
	return writes;
}
