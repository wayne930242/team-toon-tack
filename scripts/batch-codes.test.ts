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

/** MP-1 and MP-2 claimed into today's `app` order. */
async function claimedIntoOrder(): Promise<{
	ws: ReturnType<typeof makeLinearWorkspace>;
	order: string;
}> {
	const ws = makeLinearWorkspace({
		"MP-1": { state: "s-todo" },
		"MP-2": { state: "s-todo" },
	});
	const claimed = await runCli(ws, CLI, [
		"claim",
		"MP-1",
		"MP-2",
		"--order",
		"auto",
		"--project",
		"app",
		"--json",
	]);
	expect(claimed.exitCode, claimed.stderr).toBe(0);
	const now = new Date();
	const pad = (n: number) => String(n).padStart(2, "0");
	return {
		ws,
		order: `app/${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-a`,
	};
}

test("R4-F003: order review keeps each ticket's code; a 502 status write exits 6", async () => {
	const { ws, order } = await claimedIntoOrder();
	const run = await runCli(
		ws,
		CLI,
		["order", "review", order, "MP-1", "MP-2", "--json"],
		{
			MOCK_LINEAR_HTTP_FAIL: "updateIssue@MP-2:502",
			MOCK_LINEAR_FAIL_UPDATE: "MP-1",
		},
	);
	expect(run.exitCode, run.stderr).toBe(EXIT_CODES.network);
	const doc = envelope(run);
	expect(doc.error?.code).toBe("network");
	expect(doc.error?.details?.items).toEqual([
		{ id: "MP-1", code: "refused" },
		{ id: "MP-2", code: "network" },
	]);
}, 60_000);

test("R4-F003: order review alone on a 502 exits 6, on a 401 exits 5", async () => {
	for (const [fail, code] of [
		["updateIssue@MP-1:502", EXIT_CODES.network],
		["updateIssue@MP-1:401", EXIT_CODES.auth],
	] as const) {
		const { ws, order } = await claimedIntoOrder();
		const run = await runCli(
			ws,
			CLI,
			["order", "review", order, "MP-1", "--json"],
			{ MOCK_LINEAR_HTTP_FAIL: fail },
		);
		expect({ fail, exitCode: run.exitCode }).toEqual({ fail, exitCode: code });
	}
}, 60_000);

/** MP-1 and MP-2 in review in a sealed `app` order, ready to close. */
async function sealedOrder(): Promise<{
	ws: ReturnType<typeof makeLinearWorkspace>;
	order: string;
}> {
	const { ws, order } = await claimedIntoOrder();
	const step = async (args: string[]) => {
		const run = await runCli(ws, CLI, ["order", ...args]);
		expect(run.exitCode, `${args.join(" ")}\n${run.stderr}`).toBe(0);
	};
	await step(["review", order, "MP-1", "MP-2"]);
	for (const id of ["MP-1", "MP-2"]) {
		await step(["set", order, id, "--head", "1a2b3c4", "--review", "P0/P1=0"]);
	}
	await step(["seal", order, "--gated-head", "5d6e7f8"]);
	return { ws, order };
}

test("R5-F003: order close keeps a failed comment's own code after the status moved", async () => {
	for (const [status, code, name] of [
		["401", EXIT_CODES.auth, "auth"],
		["502", EXIT_CODES.network, "network"],
	] as const) {
		const { ws, order } = await sealedOrder();
		const run = await runCli(
			ws,
			CLI,
			["order", "close", order, "--merged", "9a8b7c6", "--json"],
			{ MOCK_LINEAR_HTTP_FAIL: `createComment@MP-2:${status}` },
		);
		expect({ status, exitCode: run.exitCode }).toEqual({
			status,
			exitCode: code,
		});
		const doc = envelope(run);
		expect(doc.error?.details?.items).toEqual([{ id: "MP-2", code: name }]);
		expect(run.stderr).toMatch(/MP-2 is Done, but the comment failed/);
	}
}, 120_000);
