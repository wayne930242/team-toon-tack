import { expect, test } from "bun:test";
import { riskHead } from "./risk.js";

const head = "a".repeat(40);
const line = `medium @ ${head} | scope: ${"📘".repeat(160)} | signals: ${Array(6).fill("📘".repeat(80)).join("; ")}`;
test("reject invisible format controls anywhere in scope or signals", () => {
	for (const format of ["\u202e", "\u200b", "\u2066", "\ufeff"]) {
		expect(
			riskHead(
				`light @ ${head} | scope: two${format} routes | signals: reader`,
			),
		).toBeUndefined();
		expect(
			riskHead(
				`light @ ${head} | scope: two routes | signals: re${format}ader`,
			),
		).toBeUndefined();
	}
});

test("the worker's line can be pasted verbatim onto the train slip", () => {
	expect(riskHead(line)).toBe(head);
	expect(riskHead(line.replace(head, head.toUpperCase()))).toBeUndefined();
	expect(riskHead(line.replace("📘", "|"))).toBeUndefined();
});
