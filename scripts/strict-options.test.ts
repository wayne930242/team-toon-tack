/**
 * Strict options: a write command that takes ticket ids accepts only its
 * own options and as many ids as it takes. Anything else exits 2 before
 * any read or write, so a typo such as `--MP-1` never turns into a run
 * over every ticket.
 */
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { EXIT_CODES } from "./lib/machine/index.js";
import {
	makeLinearWorkspace,
	runCli,
} from "./test-support/linear-workspace.js";
import {
	type LocalWorkspace,
	makeLocalWorkspace,
	runLocal,
} from "./test-support/local-workspace.js";

const CLI = "../bin/cli.ts";

/** A digest of every file under `.ttt`, to prove nothing was written. */
function snapshot(ws: LocalWorkspace): string {
	const hash = createHash("sha256");
	const walk = (dir: string) => {
		for (const name of readdirSync(dir).sort()) {
			const file = path.join(dir, name);
			if (statSync(file).isDirectory()) walk(file);
			else hash.update(file).update(readFileSync(file));
		}
	};
	walk(path.join(ws.project, ".ttt"));
	return hash.digest("hex");
}

test("R2-F006: sync --MP-1 --update exits 2 before any request", async () => {
	const ws = makeLinearWorkspace(
		{ "MP-1": { state: "s-todo" }, "MP-2": { state: "s-progress" } },
		{ localConfig: { status_source: "local" } },
	);
	for (const args of [
		["--MP-1", "--update"],
		["-MP-1", "--update"],
		["--update", "--al"],
	]) {
		const run = await runCli(ws, "sync.ts", args);
		expect({ args, exitCode: run.exitCode }).toEqual({
			args,
			exitCode: EXIT_CODES.usage,
		});
		expect({ args, requests: run.requests }).toEqual({ args, requests: [] });
	}
});

test("R2-F006: every write command that takes ticket ids refuses an unknown option or an extra id", async () => {
	const ws = await makeLocalWorkspace();
	for (const title of ["One", "Two"]) {
		await runLocal(ws, CLI, ["create", "-t", title, "--no-interactive"]);
	}
	const before = snapshot(ws);
	const cases: string[][] = [
		["claim", "MP-1", "--MP-2"],
		["claim", "--dry-run", "-x"],
		["done", "MP-1", "--mesage", "x"],
		["status", "MP-1", "--set", "in-progress", "--MP-2"],
		["status", "MP-1", "MP-2", "--set", "in-progress"],
		["comment", "MP-1", "-m", "x", "--fiel", "y"],
		["comment", "MP-1", "MP-2", "-m", "x"],
		["edit", "MP-1", "--titel", "x"],
		["edit", "MP-1", "MP-2", "-t", "x"],
		["assign", "MP-1", "--asignee", "alice"],
		["assign", "MP-1", "MP-2", "-a", "alice"],
		["cancel", "MP-1", "--yes", "--MP-2"],
		["cancel", "MP-1", "MP-2", "--yes"],
		["estimate", "MP-1", "3", "--nte", "x"],
		["estimate", "MP-1", "3", "4"],
		["order", "drop", "app/2026-01-01-a", "-MP-1"],
	];
	for (const args of cases) {
		const run = await runLocal(ws, CLI, args);
		expect({ args, exitCode: run.exitCode }).toEqual({
			args,
			exitCode: EXIT_CODES.usage,
		});
		expect({ args, unchanged: snapshot(ws) === before }).toEqual({
			args,
			unchanged: true,
		});
	}
}, 120_000);

test("R3-P2: create --lable exits 2 and creates nothing", async () => {
	const ws = await makeLocalWorkspace();
	const before = snapshot(ws);
	for (const args of [
		["create", "-t", "x", "--lable", "bug"],
		["create", "-t", "x", "stray"],
		["create", "--title=x", "--no-interactive=yes"],
	]) {
		const run = await runLocal(ws, CLI, args);
		expect({ args, exitCode: run.exitCode }).toEqual({
			args,
			exitCode: EXIT_CODES.usage,
		});
		expect({ args, unchanged: snapshot(ws) === before }).toEqual({
			args,
			unchanged: true,
		});
	}
}, 60_000);

test("R3-P2: an option given as --name=value is read as it was validated", async () => {
	const ws = await makeLocalWorkspace();
	const created = await runLocal(ws, CLI, [
		"create",
		"--title=Spelled with equals",
		"--no-interactive",
		"--json",
	]);
	expect(created.exitCode, created.stderr).toBe(0);
	const ticket = (
		JSON.parse(created.stdout) as {
			data: { ticket: { id: string; title: string } };
		}
	).data.ticket;
	expect(ticket.title).toBe("Spelled with equals");
	const moved = await runLocal(ws, CLI, [
		"status",
		ticket.id,
		"--set=in-progress",
	]);
	expect(moved.exitCode, moved.stderr).toBe(0);
	const shown = await runLocal(ws, CLI, ["show", ticket.id, "--json"]);
	expect(JSON.parse(shown.stdout).data).toMatchObject({
		ticket: { localStatus: "in-progress" },
	});
}, 60_000);
