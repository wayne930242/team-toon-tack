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
 * Take an imported copy as this machine's writable order; only one side
 * writes an order at a time, and an import never drops a write. Without
 * `force`:
 * - the block must be a handoff (`export --handoff`): a plain export leaves
 *   its sender writing too;
 * - a local writable copy is never replaced;
 * - a handed-off local copy takes only a newer version written after its
 *   handoff, not its own block back nor a block older than the handoff.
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
			);
		}
		if (
			local &&
			(incoming.rev <= local.rev || !descendsFromHandoff(incoming, local))
		) {
			throw new OrderError(
				`The imported copy of ${incoming.id} (rev ${incoming.rev}) is not newer than the one this machine handed off (rev ${local.rev}): ` +
					`it is that copy itself, or older than the handoff, and importing it would drop writes. ` +
					`Import the receiver's handoff export, take the local copy back with 'ttt order reclaim ${incoming.id}', or pass --force.`,
			);
		}
	}
	const previousOwner = incoming.owner;
	const order: WorkOrder = { ...incoming, owner: stamp.by };
	delete order.handed_off;
	log(order, stamp, `imported from ${previousOwner}`);
	return order;
}
