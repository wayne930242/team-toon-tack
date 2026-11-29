/**
 * Every init flow writes config.toon and local.toon private (0600), as the
 * atomic writes do: config.toon may hold source credentials.
 */
import { expect, test } from "bun:test";
import { rmSync, statSync } from "node:fs";
import path from "node:path";
import {
	type LinearWorkspace,
	makeLinearWorkspace,
	runCli,
} from "./test-support/linear-workspace.js";
import { makeLocalProject, runLocal } from "./test-support/local-workspace.js";
import { makeTrelloWorkspace } from "./test-support/trello-workspace.js";

const mode = (file: string) => statSync(file).mode & 0o777;

function fresh(ws: LinearWorkspace): LinearWorkspace {
	for (const name of ["config.toon", "local.toon", "cycle.toon"]) {
		rmSync(path.join(ws.dir, name), { force: true });
	}
	return ws;
}

function expectPrivate(dir: string): void {
	expect(mode(path.join(dir, "config.toon")).toString(8)).toBe("600");
	expect(mode(path.join(dir, "local.toon")).toString(8)).toBe("600");
}

test("ttt init (Linear) writes config.toon and local.toon private", async () => {
	const ws = fresh(makeLinearWorkspace({}));
	// Run in the workspace: init adds .ttt/ and .env to the cwd's .gitignore
	const run = await runCli(ws, "init.ts", ["-y"], {}, undefined, ws.dir);
	expect(run.exitCode, run.stdout + run.stderr).toBe(0);
	expectPrivate(ws.dir);
});

test("ttt init --source trello writes config.toon and local.toon private", async () => {
	const ws = fresh(makeTrelloWorkspace({}));
	const run = await runCli(
		ws,
		"init.ts",
		["--source", "trello", "-y"],
		{ MOCK_TRELLO_MEMBER: "1" },
		undefined,
		ws.dir,
	);
	expect(run.exitCode, run.stdout + run.stderr).toBe(0);
	expectPrivate(ws.dir);
});

test("ttt init --source local writes config.toon and local.toon private", async () => {
	const ws = makeLocalProject();
	const run = await runLocal(ws, "init.ts", ["--source", "local", "-y"]);
	expect(run.exitCode, run.stdout + run.stderr).toBe(0);
	expectPrivate(ws.dir);
});
