/**
 * `ttt order close`: record the merge and complete the batch.
 */

import { result } from "../lib/machine/index.js";
import { type CloseResult, closeTicket } from "../lib/order/close.js";
import { requireTicket } from "../lib/order/model/ids.js";
import {
	assertWritable,
	closeIfComplete,
	hasLeft,
	markTicketDone,
	recordMerge,
} from "../lib/order/model.js";
import {
	connectRemote,
	markBatchFailed,
	recordLocalStatuses,
} from "../lib/order/remote.js";
import {
	loadOrder,
	stampFor,
	updateOrder,
	withCloseLock,
} from "../lib/order/store.js";
import { reviewPushed } from "../lib/sync/push.js";
import { writesSource } from "../lib/ticket-state.js";
import { loadConfig, loadCycleData, loadLocalConfig } from "../utils.js";
import { type ParsedArgs, parseFlags, requireId } from "./args.js";
import { printCloseSummary, printResults } from "./print.js";

export async function cmdClose(args: string[]): Promise<void> {
	const parsed = parseFlags(args, {
		"--merged": "value",
		"--version": "value",
		"--dry-run": "switch",
	});
	const id = requireId(
		parsed,
		"close <id> --merged <sha> [--version <v>] [--dry-run]",
	);
	const dryRun = parsed.switches.has("--dry-run");
	// One close of an order at a time: a second waits, then finds the work done
	await withCloseLock(id, () => closeOrder(id, parsed, dryRun));
}

async function closeOrder(
	id: string,
	parsed: ParsedArgs,
	dryRun: boolean,
): Promise<void> {
	const config = await loadConfig();
	const localConfig = await loadLocalConfig();
	const stamp = stampFor(localConfig);

	let order = await loadOrder(id);
	if (order.stage === "closed") {
		console.log(`Order ${id} is already closed; nothing to do.`);
		printCloseSummary(order);
		result({ order, alreadyClosed: true, dryRun, results: [] });
		return;
	}

	// Validate on a copy first, so a dry run or a refusal writes nothing
	const preview = structuredClone(order);
	recordMerge(
		preview,
		parsed.values["--merged"],
		parsed.values["--version"],
		stamp,
	);
	if (!dryRun) {
		order = await updateOrder(id, (o) =>
			recordMerge(
				o,
				parsed.values["--merged"],
				parsed.values["--version"],
				stamp,
			),
		);
	} else {
		order = preview;
	}

	const results: CloseResult[] = [];
	// Close completes at the source in local mode too: an order's done
	// ticket is Done at the source ("Close requires the Done status")
	const localMode = !writesSource(localConfig);
	const remote = order.tickets.some((t) => t.state === "in-review")
		? await connectRemote(config, localConfig)
		: null;
	const updates = new Map<string, string | null>();
	const cached = localMode
		? new Map((await loadCycleData())?.tasks.map((t) => [t.id, t]))
		: undefined;

	for (const ticket of order.tickets) {
		if (hasLeft(ticket) || ticket.state === "done") continue;
		if (ticket.state === "in-progress") {
			results.push({
				id: ticket.id,
				ok: false,
				detail: `is still in-progress in the order; send it to review, drop it, or return it`,
				code: "refused",
			});
			continue;
		}

		if (!remote) break;
		const result = await closeTicket(order, ticket, {
			config,
			localConfig,
			remote,
			dryRun,
			localMode,
			seenStatus: (ticketId) => cached?.get(ticketId)?.status,
			reviewPushed: (ticketId) => {
				const task = cached?.get(ticketId);
				return task !== undefined && reviewPushed(task);
			},
		});
		results.push(result);

		if (result.ok && !dryRun) {
			// Persist ticket by ticket: a crash keeps what is already done
			const status = result.status ?? "completed";
			await updateOrder(id, (o) => {
				assertWritable(o);
				if (result.risk) requireTicket(o, ticket.id).risk = result.risk;
				markTicketDone(o, ticket.id, status, stamp);
			});
			updates.set(ticket.id, result.status ?? null);
		}
	}

	printResults(results);

	if (dryRun) {
		console.log("(dry-run: no changes made)");
		result({ order, alreadyClosed: false, dryRun, results });
		return;
	}

	await recordLocalStatuses(updates, "completed", config, localConfig);
	order = await updateOrder(id, (o) => closeIfComplete(o, stamp));
	printCloseSummary(order);
	result({ order, alreadyClosed: false, dryRun, results });
	if (order.stage !== "closed") {
		const message = `Order ${id} is not closed yet. Fix the failed tickets and rerun 'ttt order close ${id}'.`;
		console.error(message);
		markBatchFailed(results, message, {
			failed: results.filter((r) => !r.ok).map((r) => r.id),
		});
	}
}
