/**
 * One classifier across commands: `ttt done` exits with what its status
 * write's failure means (only "status moved, comment missing" is a
 * refusal), and a batch (`done` with several ids, `sync --update`) keeps
 * each ticket's code and exits by the documented precedence.
 */
import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { decode, encode } from "@toon-format/toon";
import { EXIT_CODES } from "./lib/machine/index.js";
import {
	type CliResult,
	makeLinearWorkspace,
	runCli,
} from "./test-support/linear-workspace.js";
import type { CycleData } from "./utils.js";

const CLI = "../bin/cli.ts";

function envelope(run: CliResult) {
	return JSON.parse(run.stdout.trim()) as {
		ok: boolean;
		error?: { code: string; details?: Record<string, unknown> };
	};
}

test("R2-F003: done exits with its status write's code; only a missing comment after the move is 3", async () => {
	const cases: [string, number][] = [
		["updateIssue@MP-1:502", EXIT_CODES.network],
		["updateIssue@MP-1:401", EXIT_CODES.auth],
		["updateIssue@MP-1:409", EXIT_CODES.conflict],
		["createComment:502", EXIT_CODES.refused],
	];
	for (const [fail, code] of cases) {
		const ws = makeLinearWorkspace({ "MP-1": { state: "s-review" } });
		const run = await runCli(
			ws,
			CLI,
			["done", "MP-1", "--from-remote", "-m", "merged", "--json"],
			{ MOCK_LINEAR_HTTP_FAIL: fail },
		);
		expect({ fail, exitCode: run.exitCode }).toEqual({ fail, exitCode: code });
	}
}, 60_000);

test("R2-F003: a batch keeps each ticket's code and exits by precedence", async () => {
	const ws = makeLinearWorkspace({
		"MP-1": { state: "s-review" },
		"MP-2": { state: "s-review" },
		"MP-3": { state: "s-review" },
	});
	const run = await runCli(
		ws,
		CLI,
		["done", "MP-1", "MP-2", "MP-3", "--from-remote", "-m", "merged", "--json"],
		{
			MOCK_LINEAR_HTTP_FAIL: "updateIssue@MP-2:502",
			MOCK_LINEAR_FAIL_UPDATE: "MP-1",
		},
	);
	// network (6) comes before refused (3) in the precedence
	expect(run.exitCode, run.stderr).toBe(EXIT_CODES.network);
	const doc = envelope(run);
	expect(doc.error?.code).toBe("network");
	expect(doc.error?.details?.items).toEqual([
		{ id: "MP-1", code: "refused" },
		{ id: "MP-2", code: "network" },
	]);
}, 60_000);

test("R2-F003: sync --update keeps each push's code and exits by precedence", async () => {
	const ws = makeLinearWorkspace(
		{
			"MP-1": { state: "s-todo" },
			"MP-2": { state: "s-todo" },
		},
		{ localConfig: { status_source: "local" } },
	);
	const file = path.join(ws.dir, "cycle.toon");
	const data = decode(readFileSync(file, "utf8")) as unknown as CycleData;
	for (const task of data.tasks) task.localStatus = "in-progress";
	writeFileSync(file, encode(data));
	const run = await runCli(ws, CLI, ["sync", "--update", "--json"], {
		MOCK_LINEAR_HTTP_FAIL: "updateIssue@MP-1:401",
		MOCK_LINEAR_FAIL_UPDATE: "MP-2",
	});
	expect(run.exitCode, run.stderr).toBe(EXIT_CODES.auth);
	expect(envelope(run).error?.details?.items).toEqual([
		{ id: "MP-1", code: "auth" },
		{ id: "MP-2", code: "refused" },
	]);
}, 60_000);
