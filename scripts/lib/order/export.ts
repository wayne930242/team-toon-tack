import { loadConfig, loadLocalConfig } from "../../utils.js";
import { createAdapter } from "../adapters/index.js";
import { commentAuthor } from "../handoff/author.js";
import { latestRisk } from "../handoff/declaration.js";
import { handOff } from "./model.js";
import { riskForOrder } from "./risk.js";
import { loadOrder, stampFor, updateOrder } from "./store.js";
import { OrderError, type WorkOrder } from "./types.js";

/** Snapshot declarations from other worker checkouts before an order travels. Never mutate a read-only copy, or attach a read from an earlier order revision. */
export async function orderForExport(
	id: string,
	handoff: boolean,
	cached: boolean,
	check?: (order: WorkOrder) => void,
): Promise<WorkOrder> {
	const snapshot = await loadOrder(id);
	check?.(snapshot);
	const risks = new Map<string, string>();
	const active = snapshot.tickets.filter(
		(t) => t.state === "in-progress" || t.state === "in-review",
	);
	if (
		!cached &&
		!snapshot.handed_off &&
		snapshot.stage !== "closed" &&
		active.length
	) {
		const config = await loadConfig();
		const adapter = createAdapter(config);
		const author = commentAuthor(config);
		for (const ticket of active) {
			const issue = await adapter.searchIssue(ticket.id);
			const risk = riskForOrder(
				ticket,
				issue
					? latestRisk(issue.id, issue.comments, author, issue.sourceId)
					: undefined,
			);
			if (risk && risk !== ticket.risk) risks.set(ticket.id, risk);
		}
	}
	if (!handoff && !risks.size) return snapshot;
	const stamp = handoff ? stampFor(await loadLocalConfig()) : undefined;
	return updateOrder(id, (order) => {
		check?.(order);
		if (order.rev !== snapshot.rev)
			throw new OrderError(
				`Order ${id} changed while reading ticket declarations; export again.`,
				"conflict",
			);
		for (const t of order.tickets) {
			const risk = risks.get(t.id);
			if (risk) t.risk = risk;
		}
		if (stamp) handOff(order, stamp);
	});
}
