import { expect, test } from "bun:test";
import {
	digestOf,
	type Handoff,
	handoffBody,
	parseHandoffs,
	parseTestArg,
	readsBack,
	sameMarker,
	trustedHandoffs,
} from "./block.js";

const HEAD = "2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e";

const HANDOFF: Handoff = {
	ticket: "SKALD-42",
	by: "wayne930242",
	at: "2026-11-30T10:00:00+08:00",
	branch: "feat/skald-42",
	head: HEAD,
	reviewed_head: HEAD,
	review: "P0/P1=0",
	tests: [{ command: "bun test tests/unit/lib", sha: HEAD, result: "pass" }],
	blockers: [],
	next: "Merge after the boss reads the preview: then close",
	pr: 51,
	order: "skald/2026-11-30-a",
	released: true,
};

test("a handoff block round-trips through the comment body", () => {
	const body = handoffBody(HANDOFF);
	expect(body).toContain("Next: Merge after the boss reads the preview");
	expect(body).toContain("Blockers: none");
	expect(body).toContain("```toon ttt-handoff\n");
	expect(parseHandoffs(body)).toEqual([HANDOFF]);
});

test("blockers are listed in the summary and kept in the block", () => {
	const blocked = { ...HANDOFF, blockers: ["CI is red", "needs a token"] };
	const body = handoffBody(blocked);
	expect(body).toContain("Blockers:\n- CI is red\n- needs a token");
	expect(parseHandoffs(body)[0].blockers).toEqual([
		"CI is red",
		"needs a token",
	]);
});

test("a comment without a block, or with one that does not decode, has no handoff", () => {
	expect(parseHandoffs("Just a note")).toEqual([]);
	expect(parseHandoffs("```toon ttt-handoff\nnot: [valid\n```")).toEqual([]);
	expect(parseHandoffs("```toon ttt-order\nticket: X\n```")).toEqual([]);
});

test("the marker is ticket, head, and next; the digest changes with any value", () => {
	expect(sameMarker(HANDOFF, { ...HANDOFF, at: "later", tests: [] })).toBe(
		true,
	);
	expect(sameMarker(HANDOFF, { ...HANDOFF, next: "Other step" })).toBe(false);
	expect(sameMarker(HANDOFF, { ...HANDOFF, head: "1".repeat(40) })).toBe(false);
	const body = handoffBody(HANDOFF);
	expect(digestOf(body)).toBe(digestOf(handoffBody({ ...HANDOFF })));
	expect(digestOf(body)).not.toBe(
		digestOf(handoffBody({ ...HANDOFF, at: "2026-11-30T10:00:01+08:00" })),
	);
});

test("--tests reads <cmd> @ <sha> = <result> at the last separators", () => {
	expect(parseTestArg("bun test a @ b = c.ts @ abc123 = pass")).toEqual({
		command: "bun test a @ b = c.ts",
		sha: "abc123",
		result: "pass",
	});
	expect(parseTestArg("bun test")).toBeNull();
	expect(parseTestArg("bun test = pass")).toBeNull();
});

test("a block whose text would not decode as written does not read back", () => {
	expect(readsBack(HANDOFF)).toBe(true);
	expect(readsBack({ ...HANDOFF, next: "Check tests[2]: a,b" })).toBe(true);
	expect(readsBack({ ...HANDOFF, review: "x [1]: y" })).toBe(true);
	const fence = "See \u2028```toon ttt-handoff";
	expect(readsBack({ ...HANDOFF, next: fence })).toBe(false);
	expect(readsBack({ ...HANDOFF, blockers: [fence] })).toBe(false);
});

test("trustedHandoffs keeps blocks their author signed, or ttt's app posted, newest first", () => {
	const block = (by: string, next: string) =>
		handoffBody({
			ticket: "SKALD-3",
			by,
			at: "2026-11-30T10:00:00+08:00",
			branch: "b",
			head: "a".repeat(40),
			tests: [],
			blockers: [],
			next,
		});
	const at = "2026-11-30T00:00:00Z";
	const kept = trustedHandoffs([
		{ id: "1", createdAt: at, body: block("alice", "one"), user: "Alice" },
		{ id: "2", createdAt: at, body: block("alice", "two"), user: "mallory" },
		{
			id: "3",
			createdAt: at,
			body: block("bob", "three"),
			user: "app[bot]",
			viaApp: true,
		},
		{ id: "4", createdAt: at, body: block("bob", "four") },
	]);
	expect(kept.map((h) => h.next)).toEqual(["three", "one"]);
});
