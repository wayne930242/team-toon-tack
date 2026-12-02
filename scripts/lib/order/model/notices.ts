/**
 * Carrying tickets between orders and the return notices that report it.
 */
import {
	OrderError,
	type OrderTestRun,
	type OrderTicket,
	type OrderTicketNote,
	type ReturnNotice,
	type WorkOrder,
} from "../types.js";
import {
	assertAcceptsTickets,
	assertWritable,
	compact,
	findTicket,
	hasLeft,
	log,
	type Stamp,
} from "./ids.js";
import { requireHeld } from "./tickets.js";

const runKey = (run: OrderTestRun) =>
	[run.command, run.sha, run.result, run.at].join("\u0000");

/**
 * Take tickets into `dest` with the history they had in `sourceId`: branch,
 * MR, head, review (bound to the head it was given on), and test runs. They
 * arrive in progress. A ticket `dest` already holds without history gets the
 * missing fields filled in; one already carried from `sourceId` is left as
 * it is. Returns the IDs that changed.
 */
export function adoptCarried(
	dest: WorkOrder,
	sourceId: string,
	sources: OrderTicket[],
	stamp: Stamp,
): string[] {
	assertAcceptsTickets(dest);
	if (sourceId === dest.id) {
		throw new OrderError(
			`Order ${dest.id} cannot carry tickets from itself; name another order with --to.`,
		);
	}
	const carried: string[] = [];
	for (const source of sources) {
		const history = {
			branch: source.branch,
			mr: source.mr,
			head: source.head,
			review: source.review,
			risk: source.risk,
			// A verdict not bound to a head stays unbound: seal refuses it
			review_head: source.review ? source.review_head : undefined,
		};
		const tests = source.tests.map((run) => ({ ...run }));
		const carriedFrom = { order: sourceId, at: stamp.at, by: stamp.by };
		const fresh = (): OrderTicket =>
			compact<OrderTicket>({
				id: source.id,
				state: "in-progress",
				...history,
				carried_from: carriedFrom,
				tests,
			});

		const index = dest.tickets.findIndex((t) => t.id === source.id);
		const existing = dest.tickets[index];
		if (!existing) {
			dest.tickets.push(fresh());
		} else if (existing.state === "done") {
			throw new OrderError(
				`${source.id} is already done in order ${dest.id}; it cannot be carried there.`,
			);
		} else if (hasLeft(existing)) {
			// Back in this order, with the history of where it has been since;
			// what the source lacks comes from this order's own earlier record
			const back = fresh();
			back.branch ??= existing.branch;
			back.mr ??= existing.mr;
			back.head ??= existing.head;
			back.risk ??= existing.risk;
			if (back.review === undefined && existing.review !== undefined) {
				back.review = existing.review;
				if (existing.review_head) back.review_head = existing.review_head;
			}
			const known = new Set(back.tests.map(runKey));
			back.tests = [
				...back.tests,
				...existing.tests.filter((run) => !known.has(runKey(run))),
			];
			dest.tickets[index] = back;
		} else if (existing.carried_from?.order === sourceId) {
			continue;
		} else {
			// Claimed here without its history: fill in what is missing
			existing.branch ??= history.branch;
			existing.mr ??= history.mr;
			existing.head ??= history.head;
			existing.risk ??= history.risk;
			if (existing.review === undefined && history.review !== undefined) {
				existing.review = history.review;
				if (history.review_head) existing.review_head = history.review_head;
			}
			const known = new Set(existing.tests.map(runKey));
			existing.tests = [
				...tests.filter((run) => !known.has(runKey(run))),
				...existing.tests,
			];
			existing.carried_from = carriedFrom;
		}
		carried.push(source.id);
	}
	if (carried.length > 0) {
		log(dest, stamp, `carried ${carried.join(", ")} from ${sourceId}`);
	}
	return carried;
}

/**
 * In the source order, mark tickets that were carried to `destId` as dropped.
 * Returns the IDs that changed.
 */
export function markCarriedAway(
	source: WorkOrder,
	ticketIds: string[],
	destId: string,
	stamp: Stamp,
): string[] {
	assertWritable(source);
	const reason = `carried to ${destId}`;
	const changed: string[] = [];
	for (const id of ticketIds) {
		const ticket = findTicket(source, id);
		if (!ticket || ticket.state === "done") continue;
		if (ticket.state === "dropped" && ticket.reason === reason) continue;
		ticket.state = "dropped";
		ticket.reason = reason;
		changed.push(id);
	}
	if (changed.length > 0) {
		log(source, stamp, `dropped ${changed.join(", ")}: ${reason}`);
	}
	return changed;
}

/** What the order's writer tells the coordinator about `ticketIds`. */
export function buildReturnNotice(
	order: WorkOrder,
	ticketIds: string[],
	stamp: Stamp,
): ReturnNotice {
	return {
		order: order.id,
		rev: order.rev,
		by: stamp.by,
		at: stamp.at,
		tickets: order.tickets.filter(
			(t) => ticketIds.includes(t.id) && t.state === "returned",
		),
	};
}

/**
 * Tickets a closed order may still hand over in a notice: ones that left the
 * batch (dropped or returned). A closed order changes nothing, so this only
 * checks. A ticket dropped because it was carried on lives in another order
 * now; its notice must come from there.
 */
export function assertNoticeable(order: WorkOrder, ticketIds: string[]): void {
	for (const id of ticketIds) {
		const ticket = requireHeld(order, id);
		if (ticket.state === "done") {
			throw new OrderError(
				`${id} is done in order ${order.id}; there is nothing to hand over.`,
			);
		}
		if (!hasLeft(ticket)) {
			throw new OrderError(
				`${id} is still ${ticket.state} in closed order ${order.id}; only dropped or returned tickets can be handed over from a closed order.`,
			);
		}
		if (
			ticket.state === "dropped" &&
			ticket.reason?.startsWith("carried to ")
		) {
			throw new OrderError(
				`${id} was ${ticket.reason} from order ${order.id}; send the notice from the order that holds it now.`,
			);
		}
	}
}

/**
 * The notice for tickets that have left the batch, dropped or returned. A
 * dropped ticket travels as a returned one (its drop reason is the reason),
 * so every reader of a return notice, `carry` included, takes it unchanged.
 */
export function buildCarryNotice(
	order: WorkOrder,
	ticketIds: string[],
	stamp: Stamp,
): ReturnNotice {
	const tickets = order.tickets
		.filter((t) => ticketIds.includes(t.id) && hasLeft(t))
		.map((t) => {
			const record = structuredClone(t);
			if (record.state === "dropped") {
				record.state = "returned";
				record.returned = {
					at: stamp.at,
					by: stamp.by,
					reason: `dropped: ${record.reason ?? "no reason recorded"}`,
				};
				delete record.reason;
			}
			return record;
		});
	return {
		order: order.id,
		rev: order.rev,
		by: stamp.by,
		at: stamp.at,
		tickets,
	};
}

const sameNote = (a?: OrderTicketNote, b?: OrderTicketNote) =>
	a?.at === b?.at && a?.by === b?.by && a?.reason === b?.reason;

/**
 * Record a return notice on this copy of the order: each returned ticket
 * takes the writer's record of it. A handed-off copy takes it too, because a
 * notice reports what the writer did and changes nothing about who writes.
 * Returns the IDs that changed.
 */
export function applyReturnNotice(
	order: WorkOrder,
	notice: ReturnNotice,
	stamp: Stamp,
): string[] {
	if (notice.order !== order.id) {
		throw new OrderError(
			`The return notice is for order ${notice.order}, not ${order.id}.`,
		);
	}
	const changed: string[] = [];
	for (const incoming of notice.tickets) {
		const index = order.tickets.findIndex((t) => t.id === incoming.id);
		const local = order.tickets[index];
		if (local?.state === "done") {
			throw new OrderError(
				`${incoming.id} is done in this copy of ${order.id}; the return notice does not apply to it.`,
			);
		}
		// Already recorded here, and possibly carried on since
		if (local?.returned && sameNote(local.returned, incoming.returned)) {
			continue;
		}
		const record = structuredClone(incoming);
		if (local) order.tickets[index] = record;
		else order.tickets.push(record);
		changed.push(incoming.id);
	}
	if (changed.length > 0) {
		log(order, stamp, `return notice from ${notice.by}: ${changed.join(", ")}`);
	}
	return changed;
}
