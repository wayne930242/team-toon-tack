/**
 * How `ttt order` prints an order, its tickets, and per-ticket results.
 */
import { describeStaleness, reviewStaleness } from "../lib/order/model.js";
import type { TicketResult } from "../lib/order/remote.js";
import {
	type OrderTicket,
	type OrderTicketNote,
	TICKET_STATES,
	type WorkOrder,
} from "../lib/order/types.js";

export function countByState(order: WorkOrder): string {
	const parts = TICKET_STATES.map((state) => {
		const count = order.tickets.filter((t) => t.state === state).length;
		return count > 0 ? `${count} ${state}` : "";
	}).filter(Boolean);
	return parts.length > 0 ? parts.join(", ") : "no tickets";
}

export function describeTicket(ticket: OrderTicket): string[] {
	const head = [
		ticket.id.padEnd(10),
		ticket.state.padEnd(11),
		ticket.mr ?? "-",
		ticket.head ?? "-",
		ticket.branch ?? "",
	]
		.join("  ")
		.trimEnd();
	const lines = [`  ${head}`];
	if (ticket.review) {
		const stale = reviewStaleness(ticket);
		lines.push(
			`      review: ${ticket.review}${stale ? ` (stale: ${describeStaleness(stale)})` : ""}`,
		);
	}
	if (ticket.risk) lines.push(`      risk: ${ticket.risk}`);
	for (const run of ticket.tests) {
		lines.push(`      tests:  ${run.command} @ ${run.sha} = ${run.result}`);
	}
	if (ticket.reason) lines.push(`      reason: ${ticket.reason}`);
	const note = (n: OrderTicketNote) => `${n.reason} (${n.by}, ${n.at})`;
	if (ticket.returned) lines.push(`      returned: ${note(ticket.returned)}`);
	if (ticket.reworked) lines.push(`      reworked: ${note(ticket.reworked)}`);
	if (ticket.carried_from) {
		const from = ticket.carried_from;
		lines.push(`      carried from: ${from.order} (${from.by}, ${from.at})`);
	}
	return lines;
}

export function printOrder(order: WorkOrder): void {
	const { train } = order;
	console.log(`Order ${order.id}  [${order.stage}]  rev ${order.rev}`);
	console.log(
		`Owner: ${order.owner}${order.reviewer ? `   Reviewer: ${order.reviewer}` : ""}`,
	);
	if (order.handed_off) {
		console.log(
			`Handed off: ${order.handed_off.at} by ${order.handed_off.by} (read-only here)`,
		);
	}
	console.log(
		`Train: branch ${train.branch ?? "-"} | MR ${train.mr ?? "-"} | gated ${train.gated_head ?? "-"} | merged ${train.merged_commit ?? "-"} | version ${train.version ?? "-"}`,
	);
	console.log(`Tickets (${order.tickets.length}): ${countByState(order)}`);
	for (const ticket of order.tickets) {
		for (const line of describeTicket(ticket)) console.log(line);
	}
	console.log("Log:");
	for (const entry of order.log) {
		console.log(`  ${entry.at}  ${entry.by}  ${entry.event}`);
	}
}

/** Say so when the last change reopened a sealed order. */
export function printReopened(
	order: WorkOrder,
	say: (line: string) => void = console.log,
): void {
	if (!order.log.at(-1)?.event.includes("(order reopened")) return;
	say(
		`Order ${order.id} is open again and its gated head is cleared: gate the batch again and seal it anew ('ttt order seal ${order.id} --gated-head <sha>').`,
	);
}

export function printResults(results: TicketResult[]): void {
	for (const result of results) {
		console.log(`${result.ok ? "✅" : "❌"} ${result.id} ${result.detail}`);
	}
}

export function printCloseSummary(order: WorkOrder): void {
	console.log(
		`Order ${order.id} [${order.stage}]: ${countByState(order)} | merged ${order.train.merged_commit ?? "-"}${order.train.version ? ` | ${order.train.version}` : ""}`,
	);
}
