import { expect, test } from "bun:test";
import { riskHead } from "./risk.js";

const head = "a".repeat(40);
const line = `medium @ ${head} | scope: ${"📘".repeat(160)} | signals: ${Array(6).fill("📘".repeat(80)).join("; ")}`;
test("the worker's line can be pasted verbatim onto the train slip", () => {
	expect(riskHead(line)).toBe(head);
	expect(riskHead(line.replace(head, head.toUpperCase()))).toBeUndefined();
	expect(riskHead(line.replace("📘", "|"))).toBeUndefined();
});
