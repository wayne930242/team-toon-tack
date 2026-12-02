/**
 * `ttt order` commands that build the batch: open, list, show, set, review,
 * train, seal.
 */

import { result } from "../lib/machine/index.js";
import {
	assertReviewable,
	assertSegment,
	describeStaleness,
	findTicket,
	markInReview,
	parseOrderId,
	reviewStaleness,
	sealOrder,
	setTicket,
	setTrain,
} from "../lib/order/model.js";
import {
	connectRemote,
	markBatchFailed,
	moveToStatus,
	recordLocalStatuses,
	resolveReviewStatus,
	sourceNameOf,
	type TicketResult,
	writesRemote,
} from "../lib/order/remote.js";
import {
	assertFreeForOrder,
	defaultProject,
	listOrders,
	loadOrder,
	openOrder,
	stampFor,
	updateOrder,
} from "../lib/order/store.js";
import { renderOrderBlock } from "../lib/order/transfer.js";
import { OrderError } from "../lib/order/types.js";
import { getStatusTransitions } from "../lib/status-helpers.js";
import { loadConfig, loadCycleData, loadLocalConfig } from "../utils.js";
import { parseFlags, requireId, ticketArgs } from "./args.js";
import {
	countByState,
	describeTicket,
	printOrder,
	printReopened,
} from "./print.js";

export async function cmdOpen(args: string[]): Promise<void> {
	const parsed = parseFlags(args, {
		"--project": "value",
		"--reviewer": "value",
	});
	const [id] = parsed.positional;
	let project = parsed.values["--project"];
	let code: string | undefined;
	if (id) {
		const parts = parseOrderId(id);
		if (project && project !== parts.project) {
			throw new OrderError(
				`--project ${project} does not match order ${id}.`,
				"usage",
			);
		}
		({ project, code } = parts);
	}
	const order = await openOrder(
		{
			project: project ?? defaultProject(),
			code,
			reviewer: parsed.values["--reviewer"],
		},
		stampFor(await loadLocalConfig()),
	);
	console.log(`Opened order ${order.id} (owner ${order.owner})`);
	result({ order });
}

export async function cmdList(args: string[]): Promise<void> {
	const parsed = parseFlags(args, { "--project": "value", "--all": "switch" });
	const project = parsed.values["--project"];
	if (project) assertSegment(project, "project");
	const all = parsed.switches.has("--all");
	const orders = (await listOrders(project)).filter(
		(o) => all || o.stage !== "closed",
	);
	result({
		all,
		orders: orders.map((o) => ({
			id: o.id,
			stage: o.stage,
			rev: o.rev,
			owner: o.owner,
			handedOff: Boolean(o.handed_off),
			tickets: o.tickets.map((t) => ({ id: t.id, state: t.state })),
		})),
	});
	if (orders.length === 0) {
		console.log(
			all ? "No orders." : "No open orders ('--all' lists closed ones).",
		);
		return;
	}
	for (const order of orders) {
		console.log(
			`${order.id}  ${order.stage}${order.handed_off ? " (handed off)" : ""}  ${countByState(order)}  owner ${order.owner}`,
		);
	}
}

export async function cmdShow(args: string[]): Promise<void> {
	const parsed = parseFlags(args, { "--toon": "switch" });
	const order = await loadOrder(requireId(parsed, "show <id> [--toon]"));
	result({ order });
	if (parsed.switches.has("--toon")) {
		// The stored text without the fence
		console.log(renderOrderBlock(order).split("\n").slice(1, -1).join("\n"));
	} else {
		printOrder(order);
	}
}

export async function cmdSet(args: string[]): Promise<void> {
	const parsed = parseFlags(args, {
		"--branch": "value",
		"--mr": "value",
		"--head": "value",
		"--review": "value",
		"--risk": "value",
		"--tests": "list",
	});
	const usage =
		"set <id> <ticket> [--branch --mr --head --review --risk --tests]";
	const id = requireId(parsed, usage);
	const ticketArg = parsed.positional[1];
	if (!ticketArg || parsed.positional.length > 2) {
		throw new OrderError(`Usage: ttt order ${usage}`, "usage");
	}
	const [ticketId] = await ticketArgs([ticketArg]);
	const stamp = stampFor(await loadLocalConfig());
	const order = await updateOrder(id, (o) => {
		setTicket(
			o,
			ticketId,
			{
				branch: parsed.values["--branch"],
				mr: parsed.values["--mr"],
				head: parsed.values["--head"],
				review: parsed.values["--review"],
				risk: parsed.values["--risk"],
				tests: parsed.lists["--tests"],
			},
			stamp,
		);
	});
	const ticket = order.tickets.find((t) => t.id === ticketId);
	result({ order, ticket: ticket ?? null });
	console.log(`Order ${id}:`);
	if (ticket) for (const line of describeTicket(ticket)) console.log(line);
	printReopened(order);
}

export async function cmdReview(args: string[]): Promise<void> {
	const parsed = parseFlags(args, { "--status": "value" });
	const id = requireId(parsed, "review <id> <ticket>... [--status <name>]");
	const ticketIds = await ticketArgs(parsed.positional.slice(1));
	if (ticketIds.length === 0) {
		throw new OrderError("Usage: ttt order review <id> <ticket>...", "usage");
	}
	const config = await loadConfig();
	const localConfig = await loadLocalConfig();
	const stamp = stampFor(localConfig);

	// Refuse before anything moves at the source
	const current = await loadOrder(id);
	assertReviewable(current, ticketIds);
	await assertFreeForOrder(
		id,
		ticketIds.filter((t) => !findTicket(current, t)),
	);

	const updates = new Map<string, string | null>();
	let results: TicketResult[];
	if (writesRemote(localConfig)) {
		const statusName = resolveReviewStatus(
			config,
			localConfig,
			parsed.values["--status"],
		);
		const remote = await connectRemote(config, localConfig);
		const data = await loadCycleData();
		results = await moveToStatus(
			ticketIds,
			statusName,
			remote,
			data?.tasks ?? [],
			getStatusTransitions(config).done,
		);
		for (const result of results) {
			if (result.ok) updates.set(result.id, statusName);
			console.log(
				result.ok
					? `${remote.sourceName}: ${result.id} ${result.detail}`
					: `⚠️ ${remote.sourceName}: ${result.id} 未更新 (${result.detail})`,
			);
		}
	} else {
		results = ticketIds.map((ticketId) => ({
			id: ticketId,
			ok: true,
			detail: "in-review (local)",
		}));
		for (const ticketId of ticketIds) updates.set(ticketId, null);
		console.log(
			`(${sourceNameOf(config)} status not updated - use 'sync --update' to push)`,
		);
	}

	const moved = results.filter((r) => r.ok).map((r) => r.id);
	let order = current;
	if (moved.length > 0) {
		order = await updateOrder(id, (o) => markInReview(o, moved, stamp));
		await recordLocalStatuses(updates, "in-review", config, localConfig);
		console.log(`Order ${id}: ${moved.join(", ")} → in-review`);
	}
	result({ order, moved, results });
	if (moved.length < ticketIds.length) {
		markBatchFailed(
			results,
			`Not moved to review: ${results
				.filter((r) => !r.ok)
				.map((r) => r.id)
				.join(", ")}`,
		);
	}
}

export async function cmdTrain(args: string[]): Promise<void> {
	const parsed = parseFlags(args, { "--branch": "value", "--mr": "value" });
	const id = requireId(parsed, "train <id> [--branch <b>] [--mr <mr>]");
	const stamp = stampFor(await loadLocalConfig());
	const order = await updateOrder(id, (o) => {
		setTrain(
			o,
			{ branch: parsed.values["--branch"], mr: parsed.values["--mr"] },
			stamp,
		);
	});
	console.log(
		`Order ${id}: train branch ${order.train.branch ?? "-"}, MR ${order.train.mr ?? "-"}`,
	);
	result({ order });
}

export async function cmdSeal(args: string[]): Promise<void> {
	const parsed = parseFlags(args, {
		"--gated-head": "value",
		"--force": "switch",
	});
	const id = requireId(parsed, "seal <id> --gated-head <sha> [--force]");
	const gatedHead = parsed.values["--gated-head"];
	if (!gatedHead)
		throw new OrderError("seal needs --gated-head <sha>.", "usage");
	const stamp = stampFor(await loadLocalConfig());
	const force = parsed.switches.has("--force");
	const order = await updateOrder(id, (o) =>
		sealOrder(o, gatedHead, stamp, force),
	);
	const forced: string[] = [];
	for (const ticket of order.tickets) {
		if (ticket.state !== "in-review") continue;
		const stale = reviewStaleness(ticket);
		if (stale || !ticket.review) {
			forced.push(ticket.id);
			console.error(
				`⚠️ ${ticket.id}: sealed with --force over ${stale ? `a stale review (${describeStaleness(stale)})` : "no review"}.`,
			);
		}
	}
	console.log(
		`Order ${id} sealed at ${gatedHead}: ${countByState(order)}. Next: ttt order export ${id} --handoff`,
	);
	result({ order, forced });
}
