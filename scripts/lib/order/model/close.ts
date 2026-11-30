/**
 * The merge and the end of an order.
 */
import { OrderError, type WorkOrder } from "../types.js";
import {
	assertSha,
	assertWritable,
	log,
	requireTicket,
	type Stamp,
} from "./ids.js";

/**
 * Record the train's merge. Asking again with the same commit changes
 * nothing; returns whether the order changed.
 */
export function recordMerge(
	order: WorkOrder,
	mergedCommit: string | undefined,
	version: string | undefined,
	stamp: Stamp,
): boolean {
	assertWritable(order);
	if (order.stage === "open") {
		throw new OrderError(
			`Order ${order.id} is not sealed. Seal it first: 'ttt order seal ${order.id} --gated-head <sha>'.`,
		);
	}
	const recorded = order.train.merged_commit;
	if (!mergedCommit && !recorded) {
		throw new OrderError(
			"close needs --merged <sha> (the merge commit).",
			"usage",
		);
	}
	if (mergedCommit) assertSha(mergedCommit, "--merged");
	if (mergedCommit && recorded && mergedCommit !== recorded) {
		throw new OrderError(
			`Order ${order.id} already records merge commit ${recorded}; rerun with --merged ${recorded} or without --merged.`,
		);
	}
	if (version && order.train.version && version !== order.train.version) {
		throw new OrderError(
			`Order ${order.id} already records version ${order.train.version}; rerun with --version ${order.train.version} or without --version.`,
		);
	}
	const firstMerge = order.stage !== "merged";
	const addsVersion = Boolean(version && !order.train.version);
	if (!firstMerge && !addsVersion) return false;

	if (mergedCommit) order.train.merged_commit = mergedCommit;
	if (version) order.train.version = version;
	order.stage = "merged";
	log(
		order,
		stamp,
		`merged at ${order.train.merged_commit}${order.train.version ? ` (${order.train.version})` : ""}`,
	);
	return true;
}

export function markTicketDone(
	order: WorkOrder,
	ticketId: string,
	remoteStatus: string,
	stamp: Stamp,
): void {
	const ticket = requireTicket(order, ticketId);
	if (ticket.state === "done") return;
	ticket.state = "done";
	log(order, stamp, `${ticketId} → ${remoteStatus}`);
}

/** Close the order once no ticket is left to complete. */
export function closeIfComplete(order: WorkOrder, stamp: Stamp): boolean {
	if (order.stage !== "merged") return order.stage === "closed";
	const open = order.tickets.some(
		(t) => t.state === "in-review" || t.state === "in-progress",
	);
	if (open) return false;
	order.stage = "closed";
	log(order, stamp, "closed");
	return true;
}
