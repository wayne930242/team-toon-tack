/**
 * Who writes an order: hand off, reclaim, and adopt an imported copy.
 */
import { OrderError, type WorkOrder } from "../types.js";
import { assertWritable, log, type Stamp } from "./ids.js";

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
 * Take an imported copy as this machine's writable order. A local copy is
 * replaced only when it was handed off (or with `force`), and never by an
 * older revision.
 */
export function adoptImported(
	incoming: WorkOrder,
	local: WorkOrder | undefined,
	stamp: Stamp,
	force: boolean,
): WorkOrder {
	if (local && !force) {
		if (!local.handed_off) {
			throw new OrderError(
				`Order ${incoming.id} already exists here as a writable copy (owner ${local.owner}, rev ${local.rev}). ` +
					`Importing would overwrite it; pass --force to replace it.`,
			);
		}
		if (incoming.rev < local.rev) {
			throw new OrderError(
				`The imported copy of ${incoming.id} (rev ${incoming.rev}) is older than the local one (rev ${local.rev}). ` +
					`Import a newer export, take the local copy back with 'ttt order reclaim ${incoming.id}', or pass --force.`,
			);
		}
	}
	const previousOwner = incoming.owner;
	const order: WorkOrder = { ...incoming, owner: stamp.by };
	delete order.handed_off;
	log(order, stamp, `imported from ${previousOwner}`);
	return order;
}
