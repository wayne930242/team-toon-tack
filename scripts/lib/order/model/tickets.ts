/**
 * Ticket moves inside an order: add, set, review, seal, drop, return,
 * rework.
 */
import { checkRisk } from "../../handoff/risk.js";
import {
	OrderError,
	type OrderTestRun,
	type OrderTicket,
	type WorkOrder,
} from "../types.js";
import {
	assertAcceptsTickets,
	assertSha,
	assertWritable,
	describeStaleness,
	findTicket,
	hasLeft,
	log,
	requireTicket,
	reviewStaleness,
	type Stamp,
} from "./ids.js";

/**
 * Put tickets in the order as in-progress. A ticket already there is left as
 * it is; a dropped or returned one comes back. Returns the IDs that changed.
 */
export function addTickets(
	order: WorkOrder,
	ticketIds: string[],
	stamp: Stamp,
): string[] {
	assertAcceptsTickets(order);
	const added: string[] = [];
	for (const id of ticketIds) {
		const existing = findTicket(order, id);
		if (existing && !hasLeft(existing)) continue;
		if (existing) {
			existing.state = "in-progress";
			delete existing.reason;
			delete existing.returned;
		} else {
			order.tickets.push({ id, state: "in-progress", tests: [] });
		}
		added.push(id);
	}
	if (added.length > 0) log(order, stamp, `added ${added.join(", ")}`);
	return added;
}

/**
 * Take back tickets a claim put in the order when the source refused the
 * claim: each returns to the record it had before (`priors`), or leaves the
 * order when it was not in it. Returns the IDs that changed.
 */
export function withdrawTickets(
	order: WorkOrder,
	priors: Map<string, OrderTicket | undefined>,
	stamp: Stamp,
): string[] {
	assertWritable(order);
	const withdrawn: string[] = [];
	for (const [id, prior] of priors) {
		const index = order.tickets.findIndex((t) => t.id === id);
		if (index < 0 || order.tickets[index].state !== "in-progress") continue;
		if (prior) order.tickets[index] = structuredClone(prior);
		else order.tickets.splice(index, 1);
		withdrawn.push(id);
	}
	if (withdrawn.length > 0) {
		log(
			order,
			stamp,
			`withdrew ${withdrawn.join(", ")}: the source refused the claim`,
		);
	}
	return withdrawn;
}

/**
 * Parse `<command> [@ <sha>] [= <result>]`. The SHA defaults to the ticket's
 * head and the result to "pass". Separators need a space on both sides, so a
 * command may itself contain "@" or "=".
 */
export function parseTestRun(
	text: string,
	defaultSha: string | undefined,
	at: string,
): OrderTestRun {
	let rest = text.trim();
	let result = "pass";
	let sha = defaultSha;

	const resultAt = rest.lastIndexOf(" = ");
	if (resultAt !== -1) {
		result = rest.slice(resultAt + 3).trim();
		rest = rest.slice(0, resultAt).trim();
	}
	const shaAt = rest.lastIndexOf(" @ ");
	if (shaAt !== -1) {
		sha = rest.slice(shaAt + 3).trim();
		rest = rest.slice(0, shaAt).trim();
	}

	if (!rest || !result) {
		throw new OrderError(
			`--tests expects "<command> [@ <sha>] [= <result>]", got "${text}".`,
			"usage",
		);
	}
	if (!sha) {
		throw new OrderError(
			`--tests "${text}" names no commit: add " @ <sha>" or record the ticket's --head first.`,
			"usage",
		);
	}
	assertSha(sha, "--tests @");
	return { command: rest, sha, result, at };
}

export interface TicketFields {
	risk?: string;
	branch?: string;
	mr?: string;
	head?: string;
	review?: string;
	/** Raw `--tests` values; each appends one run record */
	tests?: string[];
}

/**
 * A sealed order whose batch changes opens again and loses its gated head:
 * the gate checked another batch, so it must be gated and sealed anew.
 * Returns the note for the log, empty when the order was not sealed.
 */
export function reopenIfSealed(order: WorkOrder): string {
	if (order.stage !== "sealed") return "";
	const gated = order.train.gated_head;
	order.stage = "open";
	delete order.train.gated_head;
	return ` (order reopened${gated ? `, gated head ${gated} cleared` : ""})`;
}

/** A merged order's batch is the merge: its tickets no longer change. */
function assertNotMerged(order: WorkOrder, what: string): void {
	if (order.stage === "merged") {
		throw new OrderError(
			`Order ${order.id} is already merged (${order.train.merged_commit}); ${what} would change a batch that is merged. Finish it with 'ttt order close ${order.id}', or hand a ticket back with 'ttt order return'.`,
		);
	}
}

export function setTicket(
	order: WorkOrder,
	ticketId: string,
	fields: TicketFields,
	stamp: Stamp,
): OrderTicket {
	assertWritable(order);
	assertNotMerged(order, "set");
	const ticket = requireTicket(order, ticketId);
	if (hasLeft(ticket)) {
		throw new OrderError(
			`${ticketId} was ${ticket.state} from order ${order.id}. Bring it back with 'ttt claim ${ticketId} --order ${order.id}' first, or take it into another order with 'ttt order carry ${ticketId} --to <id|auto> --from ${order.id}'.`,
		);
	}
	if (fields.head !== undefined) assertSha(fields.head, "--head");
	// Parse every run before changing anything, so a bad value changes nothing
	const head = fields.head ?? ticket.head;
	if (fields.risk !== undefined) checkRisk(fields.risk, fields.head);
	const runs = (fields.tests ?? []).map((text) =>
		parseTestRun(text, head, stamp.at),
	);

	const changed: string[] = [];
	for (const key of ["branch", "mr", "head", "review", "risk"] as const) {
		const value = fields[key];
		if (value !== undefined) {
			ticket[key] = value;
			changed.push(key);
		}
	}
	if (fields.review !== undefined) {
		// The verdict is for the head recorded with it, else the current one
		if (ticket.head) ticket.review_head = ticket.head;
		else delete ticket.review_head;
	}
	if (runs.length > 0) {
		ticket.tests.push(...runs);
		changed.push(`tests+${runs.length}`);
	}
	if (changed.length === 0) {
		throw new OrderError(
			"Nothing to record: pass at least one of --branch, --mr, --head, --review, --risk, --tests.",
			"usage",
		);
	}
	const stale = fields.head !== undefined ? reviewStaleness(ticket) : undefined;
	// A new head or verdict is not what the gate checked
	const reopened =
		fields.head !== undefined || fields.review !== undefined
			? reopenIfSealed(order)
			: "";
	log(
		order,
		stamp,
		`set ${ticketId}: ${changed.join(", ")}${stale ? ` (review stale: ${describeStaleness(stale)})` : ""}${reopened}`,
	);
	return ticket;
}

/** Tickets that `review` may move: every one must be active in the order. */
export function assertReviewable(order: WorkOrder, ticketIds: string[]): void {
	assertWritable(order);
	for (const id of ticketIds) {
		const ticket = findTicket(order, id);
		if (!ticket) {
			// An open order adopts a ticket named at review; a sealed one is fixed
			assertAcceptsTickets(order);
		} else if (hasLeft(ticket) || ticket.state === "done") {
			throw new OrderError(
				`${id} is ${ticket.state} in order ${order.id} and cannot go to review.`,
			);
		}
	}
}

export function markInReview(
	order: WorkOrder,
	ticketIds: string[],
	stamp: Stamp,
): void {
	assertReviewable(order, ticketIds);
	const missing = ticketIds.filter((id) => !findTicket(order, id));
	if (missing.length > 0) addTickets(order, missing, stamp);
	for (const id of ticketIds) {
		requireTicket(order, id).state = "in-review";
	}
	if (ticketIds.length > 0) {
		log(order, stamp, `in review: ${ticketIds.join(", ")}`);
	}
}

export function setTrain(
	order: WorkOrder,
	fields: { branch?: string; mr?: string },
	stamp: Stamp,
): void {
	assertWritable(order);
	if (fields.branch === undefined && fields.mr === undefined) {
		throw new OrderError(
			"Nothing to record: pass --branch and/or --mr.",
			"usage",
		);
	}
	if (fields.branch !== undefined) order.train.branch = fields.branch;
	if (fields.mr !== undefined) order.train.mr = fields.mr;
	log(
		order,
		stamp,
		`train: ${[
			fields.branch !== undefined ? `branch ${fields.branch}` : "",
			fields.mr !== undefined ? `mr ${fields.mr}` : "",
		]
			.filter(Boolean)
			.join(", ")}`,
	);
}

/**
 * Fix the batch on a gated head. Sealing again records a new gated head.
 * Every ticket in review needs a review verdict for its recorded head;
 * `force` seals over a missing or stale one and logs that it did.
 */
export function sealOrder(
	order: WorkOrder,
	gatedHead: string,
	stamp: Stamp,
	force = false,
): void {
	assertWritable(order);
	assertSha(gatedHead, "--gated-head");
	if (order.stage === "merged") {
		throw new OrderError(
			`Order ${order.id} is already merged (${order.train.merged_commit}); finish it with 'ttt order close ${order.id}'.`,
		);
	}
	const unfinished = order.tickets.filter((t) => t.state === "in-progress");
	if (unfinished.length > 0) {
		const ids = unfinished.map((t) => t.id).join(" ");
		throw new OrderError(
			`Cannot seal ${order.id}: ${ids} still in progress. ` +
				`Send them to review ('ttt order review ${order.id} ${ids}') or leave them out ('ttt order drop ${order.id} <ticket> --reason ...').`,
		);
	}
	if (!order.tickets.some((t) => t.state === "in-review")) {
		throw new OrderError(
			`Cannot seal ${order.id}: it has no ticket in review.`,
		);
	}
	const unreviewed = order.tickets
		.filter((t) => t.state === "in-review")
		.flatMap((t) => {
			if (!t.review) return [`${t.id} (no review)`];
			const stale = reviewStaleness(t);
			return stale ? [`${t.id} (${describeStaleness(stale)})`] : [];
		});
	if (unreviewed.length > 0 && !force) {
		throw new OrderError(
			`Cannot seal ${order.id}: ${unreviewed.join(", ")}. Record the verdict for the current head with 'ttt order set ${order.id} <ticket> --review ...', or pass --force to seal anyway.`,
		);
	}
	const resealed = order.stage === "sealed";
	order.stage = "sealed";
	order.train.gated_head = gatedHead;
	log(
		order,
		stamp,
		`${resealed ? "resealed" : "sealed"} at ${gatedHead}${unreviewed.length > 0 ? ` (forced over ${unreviewed.join(", ")})` : ""}`,
	);
}

export function dropTicket(
	order: WorkOrder,
	ticketId: string,
	reason: string,
	stamp: Stamp,
): void {
	assertWritable(order);
	assertNotMerged(order, "drop");
	const ticket = requireTicket(order, ticketId);
	if (ticket.state === "done") {
		throw new OrderError(
			`${ticketId} is already done in order ${order.id}; it cannot be dropped.`,
		);
	}
	if (!reason.trim()) {
		throw new OrderError("drop needs --reason <text>.", "usage");
	}
	ticket.state = "dropped";
	ticket.reason = reason;
	log(order, stamp, `dropped ${ticketId}: ${reason}${reopenIfSealed(order)}`);
}

export function requireHeld(order: WorkOrder, ticketId: string): OrderTicket {
	const ticket = findTicket(order, ticketId);
	if (!ticket) {
		throw new OrderError(
			`${ticketId} is not in order ${order.id}.`,
			"not_found",
		);
	}
	return ticket;
}

/** Tickets that `return` may hand back: every one in the order, none done. */
export function assertReturnable(order: WorkOrder, ticketIds: string[]): void {
	assertWritable(order);
	for (const id of ticketIds) {
		const ticket = requireHeld(order, id);
		if (ticket.state === "done") {
			throw new OrderError(
				`${id} is already done in order ${order.id}; it cannot be returned.`,
			);
		}
		if (ticket.state === "dropped") {
			throw new OrderError(
				`${id} was dropped from order ${order.id}${ticket.reason ? ` (${ticket.reason})` : ""}; return it from the order that holds it now.`,
			);
		}
	}
}

/**
 * Hand tickets back to their coordinator. Each keeps its record and gains a
 * `returned` note; one already returned is left as it is. Returns the IDs
 * that changed.
 */
export function returnTickets(
	order: WorkOrder,
	ticketIds: string[],
	reason: string,
	stamp: Stamp,
): string[] {
	assertReturnable(order, ticketIds);
	if (!reason.trim()) {
		throw new OrderError("return needs --reason <text>.", "usage");
	}
	const returned: string[] = [];
	for (const id of ticketIds) {
		const ticket = requireHeld(order, id);
		if (ticket.state === "returned") continue;
		ticket.state = "returned";
		ticket.returned = { at: stamp.at, by: stamp.by, reason };
		delete ticket.reason;
		returned.push(id);
	}
	if (returned.length > 0) {
		log(
			order,
			stamp,
			`returned ${returned.join(", ")}: ${reason}${reopenIfSealed(order)}`,
		);
	}
	return returned;
}

/** The ticket `rework` may send back to work, in an order not merged yet. */
export function assertReworkable(
	order: WorkOrder,
	ticketId: string,
): OrderTicket {
	assertWritable(order);
	if (order.stage === "merged") {
		throw new OrderError(
			`Order ${order.id} is already merged (${order.train.merged_commit}). A ticket that is not in the merge leaves with 'ttt order return ${order.id} ${ticketId} --reason ...'.`,
		);
	}
	const ticket = requireHeld(order, ticketId);
	if (ticket.state !== "in-review" && ticket.state !== "in-progress") {
		throw new OrderError(
			`${ticketId} is ${ticket.state} in order ${order.id}; only a ticket in review can be reworked.`,
		);
	}
	return ticket;
}

/**
 * Send an in-review ticket back to work inside its order. A sealed order
 * opens again and loses its gated head: the batch must be gated and sealed
 * anew. Returns false when the ticket was already in progress.
 */
export function reworkTicket(
	order: WorkOrder,
	ticketId: string,
	reason: string,
	stamp: Stamp,
): boolean {
	const ticket = assertReworkable(order, ticketId);
	if (!reason.trim()) {
		throw new OrderError("rework needs --reason <text>.", "usage");
	}
	if (ticket.state === "in-progress") return false;
	ticket.state = "in-progress";
	ticket.reworked = { at: stamp.at, by: stamp.by, reason };
	log(order, stamp, `rework ${ticketId}: ${reason}${reopenIfSealed(order)}`);
	return true;
}
