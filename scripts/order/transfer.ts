/**
 * `ttt order` commands that move an order between machines: export, import,
 * reclaim.
 */

import { markFailed, result } from "../lib/machine/index.js";
import {
	adoptImported,
	applyReturnNotice,
	handOff,
	parseOrderId,
	reclaim,
} from "../lib/order/model.js";
import {
	annotateOrder,
	findOrder,
	loadOrder,
	saveImported,
	stampFor,
	updateOrder,
} from "../lib/order/store.js";
import {
	pickOrderBlock,
	RETURN_BLOCK_TAG,
	readBlocks,
	renderOrderBlock,
} from "../lib/order/transfer.js";
import {
	OrderError,
	type ReturnNotice,
	type WorkOrder,
} from "../lib/order/types.js";
import { loadLocalConfig } from "../utils.js";
import { parseFlags, readText, requireId } from "./args.js";
import { exportToPr, readFromPr } from "./pr.js";
import { countByState } from "./print.js";

/** Record return notices on this machine's copies of their orders. */
async function importReturnNotices(notices: ReturnNotice[]): Promise<void> {
	const stamp = stampFor(await loadLocalConfig());
	const recorded: { order: string; returned: string[] }[] = [];
	const missing: { order: string; tickets: string[] }[] = [];
	const done = () => result({ kind: "returns", recorded, missing });
	for (const notice of [...notices].sort((a, b) => a.rev - b.rev)) {
		const ids = notice.tickets.map((t) => t.id);
		const { project } = parseOrderId(notice.order);
		if (!(await findOrder(notice.order))) {
			const message = `⚠️ Order ${notice.order} is not on this machine, so there is no copy to record the return of ${ids.join(", ")} on. Take them into your next order with their history: ttt order carry ${ids.join(" ")} --to auto --project ${project} --text <file|->`;
			console.error(message);
			missing.push({ order: notice.order, tickets: ids });
			markFailed("not_found", message, { order: notice.order });
			continue;
		}
		let changed: string[] = [];
		const order = await annotateOrder(notice.order, (o) => {
			changed = applyReturnNotice(o, notice, stamp);
			return changed.length > 0;
		});
		recorded.push({ order: order.id, returned: changed });
		console.log(
			changed.length > 0
				? `Order ${order.id}: ${notice.by} returned ${changed.join(", ")}${order.handed_off ? " (this copy stays read-only)" : ""}`
				: `Order ${order.id}: the return of ${ids.join(", ")} is already recorded`,
		);
		for (const ticket of notice.tickets) {
			console.log(`  ${ticket.id}  ${ticket.returned?.reason ?? ""}`);
		}
		console.log(
			`Take them into your next order with their history: ttt order carry ${ids.join(" ")} --to auto --project ${project} --from ${order.id}`,
		);
	}
	done();
}

export async function cmdExport(args: string[]): Promise<void> {
	const parsed = parseFlags(args, {
		"--handoff": "switch",
		"--to-pr": "value",
	});
	const id = requireId(parsed, "export <id> [--handoff] [--to-pr <n>]");
	const pr = parsed.values["--to-pr"];
	if (pr !== undefined) {
		await exportToPr(id, pr, parsed.switches.has("--handoff"));
		return;
	}
	let order: WorkOrder;
	if (parsed.switches.has("--handoff")) {
		const stamp = stampFor(await loadLocalConfig());
		order = await updateOrder(id, (o) => handOff(o, stamp));
		// The block is the only thing on stdout, so it can be piped or pasted
		console.error(
			`Order ${id} handed off: this copy is now read-only. The receiver runs 'ttt order import <file|->'.`,
		);
	} else {
		order = await loadOrder(id);
	}
	console.log(renderOrderBlock(order));
	result({
		order,
		handedOff: parsed.switches.has("--handoff"),
		block: renderOrderBlock(order),
	});
}

export async function cmdImport(args: string[]): Promise<void> {
	const parsed = parseFlags(args, {
		"--id": "value",
		"--force": "switch",
		"--returns": "switch",
		"--order": "switch",
		"--from-pr": "value",
	});
	const [source] = parsed.positional;
	const pr = parsed.values["--from-pr"];
	if (!source === (pr === undefined)) {
		throw new OrderError(
			"Usage: ttt order import <file|-> | --from-pr <n> [--id <id>] [--force] [--returns | --order]",
			"usage",
		);
	}
	// A description's block is the order; return notices travel apart
	const wantReturns = parsed.switches.has("--returns");
	const wantOrder = parsed.switches.has("--order") || pr !== undefined;
	if (wantReturns && wantOrder) {
		throw new OrderError(
			pr === undefined
				? "Pass --returns or --order, not both."
				: "--from-pr imports the order; a return notice imports from a file.",
			"usage",
		);
	}
	const text = pr === undefined ? await readText(source) : await readFromPr(pr);
	const id = parsed.values["--id"];
	const blocks = readBlocks(text);
	const returns = blocks.returns.filter((n) => !id || n.order === id);
	const hasOrder = blocks.orders.some((o) => !id || o.id === id);
	if (returns.length > 0 && hasOrder && !wantReturns && !wantOrder) {
		throw new OrderError(
			"The text holds a work order block and a return notice. Pass --returns to record the return on your copy, or --order to import the order and become its writer.",
			"usage",
		);
	}
	if (wantReturns || (returns.length > 0 && !hasOrder)) {
		if (returns.length === 0) {
			throw new OrderError(
				`No return notice found${id ? ` for order ${id}` : ""}. Expected a fenced block starting with \`\`\`${RETURN_BLOCK_TAG}, as printed by 'ttt order return'.`,
				"not_found",
			);
		}
		await importReturnNotices(returns);
		return;
	}
	const incoming = pickOrderBlock(text, id);
	const stamp = stampFor(await loadLocalConfig());
	if (!incoming.handed_off && parsed.switches.has("--force")) {
		console.error(
			`⚠️ This export of ${incoming.id} was not handed off: ${incoming.owner} can still write to their copy.`,
		);
	}
	const order = await saveImported(incoming.id, (local) =>
		adoptImported(incoming, local, stamp, parsed.switches.has("--force")),
	);
	console.log(
		`Imported order ${order.id} [${order.stage}]: ${countByState(order)}. You (${order.owner}) are now its writer.`,
	);
	console.log(
		`Tickets: ${order.tickets.map((t) => `${t.id} (${t.state})`).join(", ") || "none"}`,
	);
	result({ kind: "order", order });
}

export async function cmdReclaim(args: string[]): Promise<void> {
	const parsed = parseFlags(args, {});
	const id = requireId(parsed, "reclaim <id>");
	const stamp = stampFor(await loadLocalConfig());
	const order = await updateOrder(id, (o) => reclaim(o, stamp));
	console.log(
		`Order ${id} reclaimed [${order.stage}]: this copy is writable again. Changes made on the other side are not in it; import their export to get them.`,
	);
	result({ order });
}
