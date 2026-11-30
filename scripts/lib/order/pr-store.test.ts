import { expect, test } from "bun:test";
import { newOrder } from "./model.js";
import {
	assertPrExport,
	PR_END,
	PR_START,
	prOrderText,
	readPrOrder,
	replacePrOrder,
} from "./pr-store.js";
import { renderOrderBlock } from "./transfer.js";
import type { WorkOrder } from "./types.js";

const stamp = { at: "2026-11-30T10:00:00+08:00", by: "coord@box" };
const order = (rev = 1, id = "app/2026-11-30-a"): WorkOrder => ({
	...newOrder(id, stamp),
	rev,
});

test("replacing the block keeps the rest of the description byte for byte", () => {
	const before = "## Summary\r\nFixes the roller.\n\n- [x] tests\n";
	const after = "\n\nReviewed-by: someone\n";
	const body = `${before}${PR_START}\nold\n${PR_END}${after}`;
	const replaced = replacePrOrder(body, renderOrderBlock(order(2)));
	expect(replaced.startsWith(`${before}${PR_START}\n`)).toBe(true);
	expect(replaced.endsWith(`\n${PR_END}${after}`)).toBe(true);
	expect(readPrOrder(replaced)?.rev).toBe(2);

	const again = replacePrOrder(replaced, renderOrderBlock(order(3)));
	expect(again.startsWith(`${before}${PR_START}\n`)).toBe(true);
	expect(again.endsWith(`\n${PR_END}${after}`)).toBe(true);
	expect(readPrOrder(again)?.rev).toBe(3);
});

test("a description without the block gets it appended after the text", () => {
	const block = renderOrderBlock(order());
	expect(replacePrOrder("", block)).toBe(`${PR_START}\n${block}\n${PR_END}\n`);
	expect(replacePrOrder("Text", block)).toBe(
		`Text\n\n${PR_START}\n${block}\n${PR_END}\n`,
	);
	expect(replacePrOrder("Text\n", block)).toBe(
		`Text\n\n${PR_START}\n${block}\n${PR_END}\n`,
	);
	expect(readPrOrder("No block here")).toBeUndefined();
	expect(prOrderText("No block here")).toBeUndefined();
});

test("an order block outside the markers is not the PR's order", () => {
	const pasted = renderOrderBlock(order(5));
	expect(readPrOrder(`Pasted:\n${pasted}\n`)).toBeUndefined();
});

test("a start marker without its end, or two blocks, is refused", () => {
	expect(() => readPrOrder(`${PR_START}\nx`)).toThrow(/without its end/);
	const one = `${PR_START}\n${PR_END}`;
	expect(() => readPrOrder(`${one}\n${one}`)).toThrow(/more than one/);
});

test("P1: export to a PR refuses a read-only copy, another order, and a newer block", () => {
	const local = order(3);
	expect(() =>
		assertPrExport(local, order(3), "pull request #7"),
	).not.toThrow();
	expect(() =>
		assertPrExport(local, order(2), "pull request #7"),
	).not.toThrow();
	expect(() =>
		assertPrExport(local, undefined, "pull request #7"),
	).not.toThrow();
	expect(() => assertPrExport(local, order(4), "pull request #7")).toThrow(
		/newer copy of app\/2026-11-30-a \(rev 4\)/,
	);
	expect(() =>
		assertPrExport(local, order(1, "app/2026-11-30-b"), "pull request #7"),
	).toThrow(/holds work order app\/2026-11-30-b/);
	const handedOff = { ...order(4), handed_off: stamp };
	expect(() => assertPrExport(handedOff, order(2), "pull request #7")).toThrow(
		/handed off/,
	);
});
