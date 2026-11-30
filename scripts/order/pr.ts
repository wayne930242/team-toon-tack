/**
 * `ttt order export <id> --to-pr <n>` and `ttt order import --from-pr <n>`:
 * the order travels in a pull or merge request description of the
 * workspace's repo (lib/order/pr-store.ts). PR numbers are taken here
 * because they name a pull request, not a ticket.
 */

import { parsePullInput, pullName } from "../lib/adapters/forge/pull-ref.js";
import { createAdapter, sourceCapabilities } from "../lib/adapters/index.js";
import { forgeRepoOf } from "../lib/adapters/registry.js";
import type { TaskSourceAdapter } from "../lib/adapters/types.js";
import { classify, result } from "../lib/machine/index.js";
import { handOff } from "../lib/order/model.js";
import {
	assertPrExport,
	prOrderText,
	readPrOrder,
	replacePrOrder,
} from "../lib/order/pr-store.js";
import { loadOrder, stampFor, updateOrder } from "../lib/order/store.js";
import { renderOrderBlock } from "../lib/order/transfer.js";
import { OrderError, type WorkOrder } from "../lib/order/types.js";
import { getSourceName, loadConfig, loadLocalConfig } from "../utils.js";

interface PullTarget {
	number: number;
	/** "pull request #7", "merge request !7" */
	name: string;
	read: () => Promise<string>;
	write: (body: string) => Promise<void>;
}

/** The pull or merge request `input` names, with its description's read and write. */
async function pullTarget(input: string, flag: string): Promise<PullTarget> {
	const config = await loadConfig();
	const repo = forgeRepoOf(config);
	if (!repo || !sourceCapabilities(config).pullDescriptions) {
		throw new OrderError(
			`${flag}: ${getSourceName(config)} has no pull requests. Work orders go in pull or merge request descriptions on GitHub and GitLab only; elsewhere use 'ttt order export <id> --handoff' and 'ttt order import <file|->'.`,
		);
	}
	const parsed = parsePullInput(input, repo);
	if (!parsed.ok) throw new OrderError(`${flag}: ${parsed.reason}`, "usage");
	const adapter: TaskSourceAdapter = createAdapter(config);
	const { readPullBody, writePullBody } = adapter;
	if (!readPullBody || !writePullBody) {
		throw new OrderError(
			`${flag}: this ${getSourceName(config)} adapter cannot read pull request descriptions.`,
		);
	}
	const name = pullName(repo, parsed.number);
	return {
		number: parsed.number,
		name,
		read: async () => {
			const body = await readPullBody.call(adapter, parsed.number);
			if (body === null) {
				throw new OrderError(
					`${flag}: there is no ${name} in ${repo.project}.`,
					"not_found",
				);
			}
			return body;
		},
		write: (body) => writePullBody.call(adapter, parsed.number, body),
	};
}

/** The PR's order, read back: it must be the copy just written. */
async function confirmWritten(
	target: PullTarget,
	written: WorkOrder,
): Promise<void> {
	const back = readPrOrder(await target.read());
	if (
		back?.id !== written.id ||
		back.rev !== written.rev ||
		back.handed_off?.at !== written.handed_off?.at
	) {
		throw new OrderError(
			`${target.name} changed while ttt wrote it: it now holds ${back ? `${back.id} rev ${back.rev}` : "no work order"}, not ${written.id} rev ${written.rev}. Read it and export again.`,
			"conflict",
		);
	}
}

/** `export <id> [--handoff] --to-pr <n>` */
export async function exportToPr(
	id: string,
	input: string,
	handoff: boolean,
): Promise<void> {
	const target = await pullTarget(input, "--to-pr");
	const body = await target.read();
	const existing = readPrOrder(body);
	// Refuse before anything changes; the handoff checks again under the lock
	assertPrExport(await loadOrder(id), existing, target.name);
	let order: WorkOrder;
	if (handoff) {
		const stamp = stampFor(await loadLocalConfig());
		order = await updateOrder(id, (o) => {
			assertPrExport(o, existing, target.name);
			handOff(o, stamp);
		});
	} else {
		order = await loadOrder(id);
	}
	try {
		await target.write(replacePrOrder(body, renderOrderBlock(order)));
		await confirmWritten(target, order);
	} catch (error) {
		const why = error instanceof Error ? error.message : String(error);
		const { code } = classify(error);
		throw new OrderError(
			handoff
				? `${why}\nThis copy of ${id} is handed off, but ${target.name} may not hold it: take it back with 'ttt order reclaim ${id}' and export again.`
				: why,
			code === "internal" ? "refused" : code,
		);
	}
	console.log(renderOrderBlock(order));
	result({
		order,
		handedOff: handoff,
		pr: target.number,
		block: renderOrderBlock(order),
	});
	console.error(
		handoff
			? `Order ${id} handed off into ${target.name}: this copy is now read-only. The receiver runs 'ttt order import --from-pr ${target.number}'.`
			: `Order ${id} (rev ${order.rev}) written into ${target.name}; this copy stays writable.`,
	);
}

/** `import --from-pr <n>`: the text between the description's markers. */
export async function readFromPr(input: string): Promise<string> {
	const target = await pullTarget(input, "--from-pr");
	const text = prOrderText(await target.read());
	if (text === undefined || !text.includes("ttt-order")) {
		throw new OrderError(
			`${target.name} holds no work order: its description has no ttt-order block. The sender runs 'ttt order export <id> --handoff --to-pr ${target.number}'.`,
			"not_found",
		);
	}
	return text;
}
