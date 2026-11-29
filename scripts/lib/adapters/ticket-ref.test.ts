/**
 * One place turns what a user typed into a ticket id: the source entry's
 * `parseTicketInput`, used by every command through `resolveTicketInput`.
 */
import { expect, test } from "bun:test";
import {
	makeLinearWorkspace,
	runCli,
} from "../../test-support/linear-workspace.js";
import type { Config } from "../../utils.js";
import { SOURCES } from "./registry.js";

const LINEAR: Config = { teams: {}, users: {} };

test("Linear and the local board take a team key in any case and a bare number", () => {
	for (const type of ["linear", "local"] as const) {
		const parse = (input: string) =>
			SOURCES[type].parseTicketInput(input, LINEAR);
		expect(parse("MP-7")).toEqual({ ok: true, id: "MP-7" });
		expect(parse("mp-7")).toEqual({ ok: true, id: "MP-7" });
		expect(parse("7")).toEqual({ ok: true, id: "7" });
	}
});

test("a Trello shortLink keeps its case", () => {
	expect(SOURCES.trello.parseTicketInput("aB3dE5fG", LINEAR)).toEqual({
		ok: true,
		id: "aB3dE5fG",
	});
});

test("a command takes the id in another case: estimate mp-1 sets MP-1's estimate", async () => {
	const ws = makeLinearWorkspace({ "MP-1": { state: "s-todo" } });
	const run = await runCli(ws, "estimate.ts", ["mp-1", "3"]);
	expect(run.stderr).toBe("");
	expect(run.stdout).toContain("Local: MP-1 estimate → 3h");
});
