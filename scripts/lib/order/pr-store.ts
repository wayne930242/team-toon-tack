/**
 * A work order kept in a pull or merge request description: one fenced
 * `toon ttt-order` block between `<!-- ttt-order:start -->` and
 * `<!-- ttt-order:end -->`. `export --to-pr` replaces what is between the
 * markers and keeps the rest of the description as it is; `import
 * --from-pr` reads only between them, so a block quoted elsewhere in the
 * description is not the PR's order.
 *
 * Fix P1 of docs/state-models/order-transfer: the export refuses from a
 * copy that is not writable here, and over a block of another order or of
 * a newer revision, so a stale copy never replaces the handoff a receiver
 * is waiting for.
 */
import { pickOrderBlock } from "./transfer.js";
import { OrderError, type WorkOrder } from "./types.js";

export const PR_START = "<!-- ttt-order:start -->";
export const PR_END = "<!-- ttt-order:end -->";

/** Where the marked region's text starts and ends; undefined without one. */
function region(body: string): { from: number; to: number } | undefined {
	const start = body.indexOf(PR_START);
	if (start === -1) return undefined;
	const from = start + PR_START.length;
	const to = body.indexOf(PR_END, from);
	if (to === -1) {
		throw new OrderError(
			`The description has ${PR_START} without its end (${PR_END}): fix the markers by hand.`,
		);
	}
	if (body.indexOf(PR_START, to) !== -1) {
		throw new OrderError(
			`The description holds more than one ${PR_START} block: keep one and delete the others by hand.`,
		);
	}
	return { from, to };
}

/** The text between the markers; undefined when the description has none. */
export function prOrderText(body: string): string | undefined {
	const found = region(body);
	return found ? body.slice(found.from, found.to) : undefined;
}

/** The work order between the markers; undefined when there is none. */
export function readPrOrder(body: string): WorkOrder | undefined {
	const text = prOrderText(body);
	if (text === undefined || !text.includes("ttt-order")) return undefined;
	return pickOrderBlock(text);
}

/**
 * `body` with `block` between the markers. Outside them nothing changes; a
 * description without them gets them appended after a blank line.
 */
export function replacePrOrder(body: string, block: string): string {
	const found = region(body);
	if (found) {
		return `${body.slice(0, found.from)}\n${block}\n${body.slice(found.to)}`;
	}
	const gap = body === "" ? "" : body.endsWith("\n") ? "\n" : "\n\n";
	return `${body}${gap}${PR_START}\n${block}\n${PR_END}\n`;
}

/**
 * P1: `local` may replace `existing` (the PR's block, if any) only when this
 * copy is writable and the PR's block is of the same order and not newer.
 */
export function assertPrExport(
	local: WorkOrder,
	existing: WorkOrder | undefined,
	where: string,
): void {
	if (local.handed_off) {
		throw new OrderError(
			`Order ${local.id} was handed off by ${local.handed_off.by} at ${local.handed_off.at}; this copy is read-only, and its export would replace what the order's writer put in ${where}. ` +
				`Take the order back with 'ttt order import --from-pr', or 'ttt order reclaim ${local.id}' if it was never imported.`,
		);
	}
	if (!existing) return;
	if (existing.id !== local.id) {
		throw new OrderError(
			`${where} holds work order ${existing.id}, not ${local.id}: one description carries one order.`,
		);
	}
	if (existing.rev > local.rev) {
		throw new OrderError(
			`${where} holds a newer copy of ${local.id} (rev ${existing.rev}) than this one (rev ${local.rev}): replacing it would drop its writes. ` +
				`Import it with 'ttt order import --from-pr' if it was handed off to you, or ask its writer.`,
			"conflict",
		);
	}
}
