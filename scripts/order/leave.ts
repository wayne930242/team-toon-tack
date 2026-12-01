/**
 * `ttt order` commands for tickets that leave the batch or go back to work:
 * drop, rework, return, carry.
 */

import { result } from "../lib/machine/index.js";
import {
	applyReturnNotice,
	assertNoticeable,
	assertReturnable,
	assertReworkable,
	buildCarryNotice,
	buildReturnNotice,
	dropTicket,
	findTicket,
	hasLeft,
	markCarriedAway,
	parseOrderId,
	returnTickets,
	reworkTicket,
} from "../lib/order/model.js";
import {
	connectRemote,
	markBatchFailed,
	moveToStatus,
	recordLocalStatuses,
	sourceNameOf,
	type TicketResult,
	writesRemote,
} from "../lib/order/remote.js";
import {
	annotateOrder,
	type CarriedTicket,
	type ClaimTarget,
	carryTickets,
	defaultProject,
	findOrder,
	findTicketSource,
	loadOrder,
	resolveTargetId,
	stampFor,
	updateOrder,
} from "../lib/order/store.js";
import { readBlocks, renderReturnBlock } from "../lib/order/transfer.js";
import { OrderError, type ReturnNotice } from "../lib/order/types.js";
import { getStatusTransitions } from "../lib/status-helpers.js";
import {
	type Config,
	type LocalConfig,
	loadConfig,
	loadCycleData,
	loadLocalConfig,
} from "../utils.js";
import { parseFlags, readText, requireId, ticketArgs } from "./args.js";
import { describeTicket, printReopened } from "./print.js";

export async function cmdDrop(args: string[]): Promise<void> {
	const usage = "drop <id> <ticket> --reason <text> [--notice]";
	const parsed = parseFlags(args, {
		"--reason": "value",
		"--notice": "switch",
	});
	const id = requireId(parsed, usage);
	const ticketArg = parsed.positional[1];
	if (!ticketArg || parsed.positional.length > 2) {
		throw new OrderError(`Usage: ttt order ${usage}`, "usage");
	}
	const [ticketId] = await ticketArgs([ticketArg]);
	const stamp = stampFor(await loadLocalConfig());
	const dropped = await updateOrder(id, (o) =>
		dropTicket(o, ticketId, parsed.values["--reason"] ?? "", stamp),
	);
	const message = `Order ${id}: dropped ${ticketId} (its status at the source is unchanged)`;
	if (!parsed.switches.has("--notice")) {
		console.log(message);
		printReopened(dropped);
		result({ order: dropped, dropped: ticketId, notice: null });
		return;
	}
	// With the notice, stdout holds only the block, so it can be piped or pasted
	console.error(message);
	printReopened(dropped, (line) => console.error(line));
	const notice = buildCarryNotice(await loadOrder(id), [ticketId], stamp);
	console.error(
		`Send the block below to the coordinator, who takes the ticket on with 'ttt order carry ${ticketId} --to auto --text <file|->'.`,
	);
	console.log(renderReturnBlock(notice));
	result({
		order: dropped,
		dropped: ticketId,
		notice,
		block: renderReturnBlock(notice),
	});
}

/**
 * Move tickets back to the in-progress status at the source. Only the status
 * changes, so the assignee stays. Returns the tickets that moved and what to
 * mirror into cycle.toon; `say` gets one line per ticket.
 */
async function moveBackToWork(
	ticketIds: string[],
	config: Config,
	localConfig: LocalConfig,
	say: (line: string) => void,
	options: { leaveCanceled?: boolean } = {},
): Promise<{
	moved: string[];
	results: TicketResult[];
	updates: Map<string, string | null>;
}> {
	const updates = new Map<string, string | null>();
	if (ticketIds.length === 0) return { moved: [], results: [], updates };
	if (!writesRemote(localConfig)) {
		for (const ticketId of ticketIds) updates.set(ticketId, null);
		say(
			`(${sourceNameOf(config)} status not updated - use 'sync --update' to push)`,
		);
		return {
			moved: ticketIds,
			results: ticketIds.map((id) => ({ id, ok: true, detail: "local" })),
			updates,
		};
	}
	const transitions = getStatusTransitions(config);
	const remote = await connectRemote(config, localConfig);
	const data = await loadCycleData();
	const results = await moveToStatus(
		ticketIds,
		transitions.in_progress,
		remote,
		data?.tasks ?? [],
		transitions.done,
		options,
	);
	for (const result of results) {
		if (result.ok && !result.unchanged) {
			updates.set(result.id, transitions.in_progress);
		}
		say(
			result.ok
				? `${remote.sourceName}: ${result.id} ${result.detail}`
				: `⚠️ ${remote.sourceName}: ${result.id} 未更新 (${result.detail})`,
		);
	}
	return {
		moved: results.filter((r) => r.ok).map((r) => r.id),
		results,
		updates,
	};
}

export async function cmdRework(args: string[]): Promise<void> {
	const parsed = parseFlags(args, { "--reason": "value" });
	const usage = "rework <id> <ticket> --reason <text>";
	const id = requireId(parsed, usage);
	const ticketArg = parsed.positional[1];
	if (!ticketArg || parsed.positional.length > 2) {
		throw new OrderError(`Usage: ttt order ${usage}`, "usage");
	}
	const [ticketId] = await ticketArgs([ticketArg]);
	const reason = parsed.values["--reason"] ?? "";
	if (!reason.trim())
		throw new OrderError("rework needs --reason <text>.", "usage");
	const config = await loadConfig();
	const localConfig = await loadLocalConfig();
	const stamp = stampFor(localConfig);

	// Refuse before anything moves at the source
	const current = await loadOrder(id);
	if (assertReworkable(current, ticketId).state === "in-progress") {
		console.log(
			`${ticketId} is already in progress in order ${id}; nothing to do.`,
		);
		result({ order: current, ticket: ticketId, reworked: false });
		return;
	}
	const { moved, results, updates } = await moveBackToWork(
		[ticketId],
		config,
		localConfig,
		(line) => console.log(line),
	);
	if (moved.length === 0) {
		markBatchFailed(
			results,
			`${ticketId} did not move back to work at the source; order ${id} is unchanged.`,
			{ ticket: ticketId },
		);
		return;
	}
	const reworked = await updateOrder(id, (o) =>
		reworkTicket(o, ticketId, reason, stamp),
	);
	result({ order: reworked, ticket: ticketId, reworked: true, reason });
	await recordLocalStatuses(updates, "in-progress", config, localConfig);
	console.log(`Order ${id}: ${ticketId} → in-progress (rework: ${reason})`);
	if (current.stage === "sealed") {
		console.log(
			`Order ${id} is open again and its gated head ${current.train.gated_head ?? "-"} is cleared. ` +
				`When the fix is in: 'ttt order set ${id} ${ticketId} --head <sha> --review ... --tests ...', 'ttt order review ${id} ${ticketId}', then 'ttt order seal ${id} --gated-head <new sha>'.`,
		);
	}
}

export async function cmdReturn(args: string[]): Promise<void> {
	const parsed = parseFlags(args, { "--reason": "value" });
	const usage = "return <id> <ticket>... --reason <text>";
	const id = requireId(parsed, usage);
	const ticketIds = await ticketArgs(parsed.positional.slice(1));
	if (ticketIds.length === 0) {
		throw new OrderError(`Usage: ttt order ${usage}`, "usage");
	}
	const reason = parsed.values["--reason"] ?? "";
	const current = await loadOrder(id);
	const stampNow = stampFor(await loadLocalConfig());

	// A closed order takes no change: hand over the notice for tickets that
	// left the batch and touch neither the order nor the source
	if (current.stage === "closed") {
		assertNoticeable(current, ticketIds);
		const notice = buildCarryNotice(current, ticketIds, stampNow);
		console.error(
			`Order ${id} is closed: nothing changed. Notice for ${ticketIds.join(", ")}.`,
		);
		console.error(
			`Send the block below to the coordinator, who takes the tickets on with 'ttt order carry ${ticketIds.join(" ")} --to auto --text <file|->'.`,
		);
		console.log(renderReturnBlock(notice));
		result({
			order: current,
			returned: [],
			alreadyReturned: [],
			notice,
			block: renderReturnBlock(notice),
		});
		return;
	}

	if (!reason.trim())
		throw new OrderError("return needs --reason <text>.", "usage");
	const config = await loadConfig();
	const localConfig = await loadLocalConfig();
	const stamp = stampFor(localConfig);

	// Refuse before anything moves at the source
	assertReturnable(current, ticketIds);
	// A ticket returned by an earlier run may be in review again elsewhere by
	// now: a repeat leaves it alone
	const pending = ticketIds.filter(
		(t) => findTicket(current, t)?.state !== "returned",
	);
	// The notice is the only thing on stdout, so it can be piped or pasted
	// A ticket canceled at the source leaves the batch as it is: a merged
	// order cannot drop it
	const { moved, results, updates } = await moveBackToWork(
		pending,
		config,
		localConfig,
		(line) => console.error(line),
		{ leaveCanceled: true },
	);
	if (moved.length > 0) {
		const after = await updateOrder(id, (o) => {
			returnTickets(o, moved, reason, stamp);
		});
		printReopened(after, (line) => console.error(line));
		await recordLocalStatuses(updates, "in-progress", config, localConfig);
	}

	const order = await loadOrder(id);
	const notice = buildReturnNotice(order, ticketIds, stamp);
	const already = ticketIds.filter((t) => !pending.includes(t));
	console.error(
		`Order ${id}: ${[
			moved.length > 0 ? `returned ${moved.join(", ")}` : "",
			already.length > 0 ? `already returned ${already.join(", ")}` : "",
		]
			.filter(Boolean)
			.join("; ")}.`,
	);
	if (notice.tickets.length > 0) {
		console.error(
			`Send the block below to the coordinator, who records it with 'ttt order import <file|->' or takes the tickets on with 'ttt order carry ${notice.tickets.map((t) => t.id).join(" ")} --to auto --text <file|->'.`,
		);
		console.log(renderReturnBlock(notice));
	}
	result({
		order,
		returned: moved,
		alreadyReturned: already,
		notice: notice.tickets.length > 0 ? notice : null,
		block: notice.tickets.length > 0 ? renderReturnBlock(notice) : null,
	});
	if (moved.length < pending.length) {
		markBatchFailed(
			results,
			`Not returned: ${pending.filter((t) => !moved.includes(t)).join(", ")}`,
		);
	}
}

/** The newest block in `text` that holds `ticketId`: a return notice first. */
function pickFromText(
	blocks: ReturnType<typeof readBlocks>,
	ticketId: string,
): { carried: CarriedTicket; notice?: ReturnNotice } | undefined {
	const newest = <T extends { rev: number }>(items: T[]): T | undefined =>
		items.reduce<T | undefined>(
			(latest, item) => (!latest || item.rev >= latest.rev ? item : latest),
			undefined,
		);
	// Notices from different orders compare by time: revisions count per order
	const notice = blocks.returns
		.filter((n) => n.tickets.some((t) => t.id === ticketId))
		.reduce<ReturnNotice | undefined>(
			(latest, item) => (!latest || item.at >= latest.at ? item : latest),
			undefined,
		);
	const holders = blocks.orders.filter((o) => findTicket(o, ticketId));
	if (!notice && new Set(holders.map((o) => o.id)).size > 1) {
		throw new OrderError(
			`${ticketId} is in more than one order in the text (${[...new Set(holders.map((o) => o.id))].join(", ")}); name the source with --from.`,
			"usage",
		);
	}
	const source = notice
		? { id: notice.order, tickets: notice.tickets }
		: newest(holders);
	const ticket = source?.tickets.find((t) => t.id === ticketId);
	if (!source || !ticket) return undefined;
	return { carried: { sourceId: source.id, ticket }, notice };
}

export async function cmdCarry(args: string[]): Promise<void> {
	const parsed = parseFlags(args, {
		"--to": "value",
		"--project": "value",
		"--from": "value",
		"--text": "value",
	});
	const usage =
		"carry <ticket>... --to <id|auto> [--project <p>] [--from <id> | --text <file|->]";
	const ticketIds = await ticketArgs(parsed.positional);
	if (ticketIds.length === 0)
		throw new OrderError(`Usage: ttt order ${usage}`, "usage");
	const to = parsed.values["--to"];
	if (!to) throw new OrderError("carry needs --to <id|auto>.", "usage");
	if (to !== "auto") parseOrderId(to);
	const from = parsed.values["--from"];
	const textSource = parsed.values["--text"];
	if (from && textSource) {
		throw new OrderError(
			"Pass --from <id> or --text <file|->, not both.",
			"usage",
		);
	}
	const blocks = textSource
		? readBlocks(await readText(textSource))
		: undefined;
	// `auto` without --project: a carried ticket stays in its source's project
	const sourceProjects = new Set(
		(from
			? [from]
			: [
					...(blocks?.returns.map((n) => n.order) ?? []),
					...(blocks?.orders.map((o) => o.id) ?? []),
				]
		).map((id) => parseOrderId(id).project),
	);
	const target: ClaimTarget = {
		order: to,
		project:
			parsed.values["--project"] ??
			(to === "auto" && sourceProjects.size === 1
				? [...sourceProjects][0]
				: undefined),
	};
	const stamp = stampFor(await loadLocalConfig());
	const destId = await resolveTargetId(target);
	const project = destId
		? parseOrderId(destId).project
		: (target.project ?? defaultProject());

	// Each ticket's record where its history is
	const carried: CarriedTicket[] = [];
	const notices: ReturnNotice[] = [];
	if (blocks) {
		for (const ticketId of ticketIds) {
			const found = pickFromText(blocks, ticketId);
			if (!found) {
				throw new OrderError(
					`${ticketId} is in no return notice or work order block of the text.`,
					"not_found",
				);
			}
			carried.push(found.carried);
			if (found.notice && !notices.includes(found.notice)) {
				notices.push(found.notice);
			}
		}
	} else {
		for (const ticketId of ticketIds) {
			const source = from
				? await loadOrder(from)
				: await findTicketSource(project, ticketId, destId);
			if (!source) {
				throw new OrderError(
					`No order of project ${project} on this machine holds ${ticketId}. Name its source with --from <id>, or pass the writer's return notice with --text <file|->.`,
					"not_found",
				);
			}
			const ticket = findTicket(source, ticketId);
			if (!ticket) {
				throw new OrderError(
					`${ticketId} is not in order ${source.id}.`,
					"not_found",
				);
			}
			carried.push({ sourceId: source.id, ticket });
		}
	}

	// A ticket leaves a source this machine does not write only after its
	// writer let it go: otherwise the writer could still close it
	for (const { sourceId, ticket } of carried) {
		if (ticket.state === "done") {
			throw new OrderError(
				`${ticket.id} is done in order ${sourceId}; there is nothing to carry.`,
			);
		}
		if (hasLeft(ticket)) continue;
		const local = await findOrder(sourceId);
		if (!local || local.handed_off || local.stage === "closed") {
			const why = !local
				? "is not on this machine"
				: local.handed_off
					? "was handed off"
					: "is closed";
			throw new OrderError(
				`${ticket.id} is still ${ticket.state} in order ${sourceId}, which ${why}. Its writer returns it first ('ttt order return ${sourceId} ${ticket.id} --reason ...'); then carry with the return notice (--text <file|->).`,
			);
		}
	}

	const carry = await carryTickets(target, carried, stamp);
	const dest = carry.order;
	console.log(
		carry.carried.length > 0
			? `Order ${dest.id}${carry.created ? " (new)" : ""}: carried ${carry.carried.join(", ")} with branch, MR, head, review, and test runs (${dest.tickets.length} in the order)`
			: `Order ${dest.id}: ${ticketIds.join(", ")} already carried; nothing to do`,
	);
	const droppedFrom: { order: string; tickets: string[] }[] = [];
	for (const ticketId of carry.carried) {
		const ticket = findTicket(dest, ticketId);
		if (ticket) for (const line of describeTicket(ticket)) console.log(line);
	}

	// What this machine's copies of the sources learn
	for (const sourceId of new Set(carried.map((c) => c.sourceId))) {
		const local = await findOrder(sourceId);
		if (!local) continue;
		for (const notice of notices.filter((n) => n.order === sourceId)) {
			await annotateOrder(
				sourceId,
				(o) => applyReturnNotice(o, notice, stamp).length > 0,
			);
		}
		if (local.handed_off || local.stage === "closed") continue;
		const ids = carried
			.filter((c) => c.sourceId === sourceId)
			.map((c) => c.ticket.id);
		let dropped: string[] = [];
		await updateOrder(sourceId, (o) => {
			dropped = markCarriedAway(o, ids, dest.id, stamp);
			return dropped.length > 0;
		});
		if (dropped.length > 0) {
			droppedFrom.push({ order: sourceId, tickets: dropped });
			console.log(
				`Order ${sourceId}: dropped ${dropped.join(", ")} (carried to ${dest.id})`,
			);
		}
	}
	result({
		order: dest,
		created: carry.created,
		carried: carry.carried,
		droppedFrom,
	});
	const inReview = carried.filter((c) => c.ticket.state === "in-review");
	if (inReview.length > 0) {
		console.log(
			`(${inReview.map((c) => c.ticket.id).join(", ")} arrived in-progress; the status at the source is unchanged. Send to review again with 'ttt order review ${dest.id} <ticket>'.)`,
		);
	}
}
