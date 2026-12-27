import { expect, test } from "bun:test";
import { parseDoneList } from "./list.js";

const upper = (id: string) => id.toUpperCase();
const parse = (value: unknown) => parseDoneList(JSON.stringify(value), upper);

test("each ticket keeps its own commit, repo and message", () => {
	expect(
		parse([
			{ id: "mp-1", commit: "abc", repo: "apps/a", message: "One" },
			{ id: "MP-2" },
		]),
	).toEqual([
		{ id: "mp-1", commit: "abc", repo: "apps/a", message: "One" },
		{ id: "MP-2" },
	]);
});

test("a list that is wrong anywhere is refused whole, naming the entry", () => {
	for (const [value, error] of [
		[{}, "a JSON array"],
		[[], "names no ticket"],
		[["MP-1"], "entry 1"],
		[[{ id: "MP-1" }, { commit: "a" }], "entry 2 needs an id"],
		[[{ id: "MP-1", note: "x" }], 'entry 1 (MP-1) has an unknown field "note"'],
		[[{ id: "MP-1", message: 3 }], 'entry 1 (MP-1): "message" must be text'],
		[
			[{ id: "MP-1", repo: "a", message: "m" }],
			"repo only applies with commit",
		],
		[[{ id: "MP-1", commit: "a" }], "commit is recorded in the completion"],
		[[{ id: "MP-1", commit: "-x", message: "m" }], "commit"],
		[[{ id: "MP-1" }, { id: "mp-1" }], "MP-1 is listed twice"],
	] as const) {
		expect(() => parse(value)).toThrow(error);
	}
	expect(() => parseDoneList("{nope", upper)).toThrow("a JSON array");
});
