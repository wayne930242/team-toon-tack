/**
 * Who writes an order: hand off, reclaim, and adopt an imported copy.
 */
import { OrderError, type OrderTicket, type WorkOrder } from "../types.js";
import { assertWritable, hasLeft, log, type Stamp } from "./ids.js";
import { reopenIfSealed } from "./tickets.js";

/** Mark this copy read-only: its content now travels with the export. */
export function handOff(order: WorkOrder, stamp: Stamp): void {
	assertWritable(order);
	order.handed_off = { at: stamp.at, by: stamp.by };
	log(order, stamp, "handed off");
}

export function reclaim(order: WorkOrder, stamp: Stamp): void {
	if (!order.handed_off) {
		throw new OrderError(
			`Order ${order.id} is not handed off; this copy is already writable.`,
		);
	}
	delete order.handed_off;
	order.owner = stamp.by;
	log(order, stamp, "reclaimed");
}

/**
 * True when `incoming` carries the handoff of `local`: it was written after
 * this copy was handed off, so it holds every write this copy holds.
 */
function descendsFromHandoff(incoming: WorkOrder, local: WorkOrder): boolean {
	const handoff = local.handed_off;
	if (!handoff) return false;
	return incoming.log.some(
		(entry) =>
			entry.event === "handed off" &&
			entry.at === handoff.at &&
			entry.by === handoff.by,
	);
}

/**
 * Returns recorded on this handed-off copy (from return notices) that
 * `incoming` does not know: its ticket lacks the note, its log lacks the
 * return, and the ticket has not left its batch there.
 */
function unknownReturns(incoming: WorkOrder, local: WorkOrder): OrderTicket[] {
	return local.tickets.filter((ticket) => {
		const note = ticket.returned;
		if (ticket.state !== "returned" || !note) return false;
		const there = incoming.tickets.find((t) => t.id === ticket.id);
		if (there && hasLeft(there)) return false;
		const logged = incoming.log.some(
			(entry) =>
				entry.at === note.at &&
				entry.by === note.by &&
				entry.event.startsWith("returned "),
		);
		return !logged;
	});
}

/**
 * Take an imported copy as this machine's writable order; only one side
 * writes an order at a time, and an import never drops a write. Without
 * `force`:
 * - the block must be a handoff (`export --handoff`): a plain export leaves
 *   its sender writing too;
 * - a local writable copy is never replaced;
 * - a handed-off local copy takes only a newer version written after its
 *   handoff, not its own block back nor a block older than the handoff;
 * - a return this copy recorded from a notice that the import does not
 *   know is kept, or the import is refused when the ticket is done there.
 *   Keeping it changes the batch the imported copy was sealed over, so a
 *   sealed import reopens and loses its gated head, as a return there would.
 */
export function adoptImported(
	incoming: WorkOrder,
	local: WorkOrder | undefined,
	stamp: Stamp,
	force: boolean,
): WorkOrder {
	if (!force) {
		if (!incoming.handed_off) {
			throw new OrderError(
				`This export of ${incoming.id} was not handed off: ${incoming.owner} can still write to their copy, and importing it would make two writers. ` +
					`Ask ${incoming.owner} for 'ttt order export ${incoming.id} --handoff', or pass --force to import it anyway.`,
			);
		}
		if (local && !local.handed_off) {
			throw new OrderError(
				`Order ${incoming.id} already exists here as a writable copy (owner ${local.owner}, rev ${local.rev}). ` +
					`Importing would overwrite it; pass --force to replace it.`,
				"conflict",
			);
		}
		if (
			local &&
			incoming.rev > local.rev &&
			!descendsFromHandoff(incoming, local)
		) {
			throw new OrderError(
				`The imported copy of ${incoming.id} (rev ${incoming.rev}) was not written after this machine handed off its copy (rev ${local.rev}): ` +
					`its log lacks that handoff, so it forked from an earlier copy, and importing it would drop writes. ` +
					`Import the receiver's handoff export, take the local copy back with 'ttt order reclaim ${incoming.id}', or pass --force.`,
				"conflict",
			);
		}
		if (local && incoming.rev <= local.rev) {
			throw new OrderError(
				`The imported copy of ${incoming.id} (rev ${incoming.rev}) is not newer than the one this machine handed off (rev ${local.rev}): ` +
					`it is that copy itself, or older than the handoff, and importing it would drop writes. ` +
					`Import the receiver's handoff export, take the local copy back with 'ttt order reclaim ${incoming.id}', or pass --force.`,
				"conflict",
			);
		}
	}
	const kept = !force && local ? unknownReturns(incoming, local) : [];
	const lost = kept.filter(
		(t) => incoming.tickets.find((i) => i.id === t.id)?.state === "done",
	);
	if (lost.length > 0) {
		const ids = lost.map((t) => t.id).join(", ");
		throw new OrderError(
			`This copy of ${incoming.id} records the return of ${ids}, but the imported copy (rev ${incoming.rev}) has ${ids} done and does not know the return. ` +
				`Importing would drop it; ask the order's writer for a newer handoff export, or pass --force to import it anyway.`,
			"conflict",
		);
	}
	const previousOwner = incoming.owner;
	const order: WorkOrder = {
		...incoming,
		owner: stamp.by,
		train: { ...incoming.train },
		tickets: [...incoming.tickets],
	};
	delete order.handed_off;
	log(order, stamp, `imported from ${previousOwner}`);
	if (kept.length > 0) {
		for (const ticket of kept) {
			const index = order.tickets.findIndex((t) => t.id === ticket.id);
			if (index >= 0) order.tickets[index] = structuredClone(ticket);
			else order.tickets.push(structuredClone(ticket));
		}
		log(
			order,
			stamp,
			`kept the return of ${kept.map((t) => t.id).join(", ")} recorded here${reopenIfSealed(order)}`,
		);
	}
	return order;
}
