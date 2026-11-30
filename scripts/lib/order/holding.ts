/**
 * Which local order still holds a ticket: one not closed in which the
 * ticket is in progress or in review. Such a ticket is the order's: its
 * writer closes it after the merge (`ttt order close`), so `ttt done` and
 * `ttt handoff --release` refuse it (fix D1 of docs/state-models/order-close).
 */
import { listOrders } from "./store.js";
import type { WorkOrder } from "./types.js";

/** The order on this machine that still carries `ticketId`, if any. */
export async function holdingOrder(
	ticketId: string,
): Promise<WorkOrder | undefined> {
	const orders = await listOrders().catch(() => []);
	return orders.find(
		(o) =>
			o.stage !== "closed" &&
			o.tickets.some(
				(t) =>
					t.id === ticketId &&
					(t.state === "in-progress" || t.state === "in-review"),
			),
	);
}

/** Why `ttt done` leaves `ticketId` to `order`'s writer. */
export function describeHeld(order: WorkOrder, ticketId: string): string {
	const close = `ttt order close ${order.id} --merged <sha>`;
	return order.handed_off
		? `work order ${order.id} holds ${ticketId}, and this copy was handed off (${order.handed_off.at}): the machine that imported it is the order's writer now, and its writer closes ${ticketId} after the merge with '${close}'.`
		: `work order ${order.id} holds ${ticketId}: its writer, this copy, closes it after the merge with '${close}', or drops or returns it first.`;
}
