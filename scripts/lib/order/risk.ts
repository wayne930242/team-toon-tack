import type { Config } from "../../utils.js";
import type { TaskSourceAdapter } from "../adapters/types.js";
import { commentAuthor } from "../handoff/author.js";
import { latestRisk } from "../handoff/declaration.js";
import { riskHead } from "../handoff/risk.js";
import { listOrders, loadOrder, updateOrder } from "./store.js";
import { OrderError, type OrderTicket, type WorkOrder } from "./types.js";

/** A report made outside the tracker can already cover the head reached after review. */
export function riskForOrder(
	ticket: Pick<OrderTicket, "head" | "risk">,
	tracker?: string,
): string | undefined {
	if (
		!tracker ||
		(ticket.head &&
			riskHead(ticket.risk) === ticket.head &&
			riskHead(tracker) !== ticket.head)
	)
		return ticket.risk;
	return tracker;
}

function held(order: WorkOrder, ticket: string) {
	return !order.handed_off && order.stage !== "closed"
		? order.tickets.find(
				(t) =>
					t.id === ticket &&
					(t.state === "in-progress" || t.state === "in-review"),
			)
		: undefined;
}

/** Also run after a duplicate post: a retry repairs a crash between the comment and the order write, but never restores the old preview. */
export async function recordPostedRisk(
	config: Config,
	adapter: TaskSourceAdapter,
	ticket: string,
): Promise<void> {
	for (const initial of await listOrders()) {
		let snapshot = initial;
		while (held(snapshot, ticket)) {
			const issue = await adapter.searchIssue(ticket);
			const risk =
				issue &&
				latestRisk(
					issue.id,
					issue.comments,
					commentAuthor(config),
					issue.sourceId,
				);
			if (!risk)
				throw new OrderError(
					`Comment posted, but cannot read the declaration on ${ticket} back for order ${snapshot.id}; retry the confirmed post.`,
					"conflict",
				);
			let retry = false;
			await updateOrder(snapshot.id, (order) => {
				const row = held(order, ticket);
				if (!row) return false;
				if (order.rev !== snapshot.rev) {
					retry = true;
					return false;
				}
				const next = riskForOrder(row, risk);
				if (row.risk === next) return false;
				row.risk = next;
				return true;
			});
			if (!retry) break;
			snapshot = await loadOrder(snapshot.id);
		}
	}
}
