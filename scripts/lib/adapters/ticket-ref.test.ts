/**
 * One place turns what a user typed into a ticket id: the source entry's
 * `parseTicketInput`, used by every command through `resolveTicketInput`.
 */
import { expect, test } from "bun:test";
import { makeGitHubWorkspace } from "../../test-support/github-workspace.js";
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

const GITHUB: Config = {
	source: {
		type: "github",
		github: { host: "github.com", repo: "wayne930242/skald", key: "SKALD" },
	},
	teams: {},
	users: {},
};
const parseGitHub = (input: string) =>
	SOURCES.github.parseTicketInput(input, GITHUB);
const ONLY = "SKALD workspaces take wayne930242/skald on github.com only";
const PULL = "is a pull request; ttt tickets are issues";

test("GitHub: a number, #number, the key in any case, owner/repo#n, and the issue URL are one ticket", () => {
	for (const input of [
		"42",
		"#42",
		"SKALD-42",
		"skald-42",
		"wayne930242/skald#42",
		"Wayne930242/Skald#42",
		"https://github.com/wayne930242/skald/issues/42",
		"https://github.com/wayne930242/skald/issues/42/",
		"https://github.com/wayne930242/skald/issues/42#issuecomment-1",
	]) {
		expect({ input, parsed: parseGitHub(input) }).toEqual({
			input,
			parsed: { ok: true, id: "SKALD-42" },
		});
	}
});

test("GitHub: another repo or another host is refused", () => {
	for (const input of [
		"wayne930242/other#42",
		"https://github.com/wayne930242/other/issues/42",
		"https://gitlab.com/wayne930242/skald/issues/42",
		"https://github.example.com/wayne930242/skald/issues/42",
		"MP-42",
	]) {
		const parsed = parseGitHub(input);
		expect({ input, ok: parsed.ok }).toEqual({ input, ok: false });
		if (!parsed.ok) expect(parsed.reason).toContain(ONLY);
	}
});

test("GitHub: a pull request or merge request id is refused", () => {
	for (const input of [
		"!42",
		"https://github.com/wayne930242/skald/pull/42",
		"https://github.com/wayne930242/skald/pull/42/files",
		"https://github.com/wayne930242/skald/-/merge_requests/42",
	]) {
		const parsed = parseGitHub(input);
		expect({ input, ok: parsed.ok }).toEqual({ input, ok: false });
		if (!parsed.ok && !input.endsWith("/files")) {
			expect(parsed.reason).toContain(PULL);
		}
	}
});

test("GitHub: text that is no ticket id is refused with the forms it takes", () => {
	const parsed = parseGitHub("hello world");
	expect(parsed.ok).toBe(false);
	if (!parsed.ok) expect(parsed.reason).toContain("SKALD-42");
});

test("every command refuses a pull request id before it reads or writes anything", async () => {
	const ws = makeGitHubWorkspace(
		{ "1": {} },
		{
			labels: {
				in_progress: "status: in progress",
				in_review: "status: in review",
			},
		},
	);
	const pr = "https://github.com/wayne930242/skald/pull/2";
	const runs: [string, string[]][] = [
		["show.ts", [pr, "--remote"]],
		["sync.ts", [pr]],
		["status.ts", [pr]],
		["estimate.ts", [pr, "2"]],
		["order.ts", ["set", "skald/2026-11-30-a", pr]],
		["claim.ts", [pr]],
		["done-job.ts", [pr]],
		["comment.ts", [pr, "-m", "x"]],
		["assign.ts", [pr]],
		["edit.ts", [pr, "--title", "x"]],
		["cancel.ts", [pr, "--yes"]],
	];
	for (const [script, args] of runs) {
		const run = await runCli(ws, script, args);
		expect({ script, exitCode: run.exitCode }).toEqual({ script, exitCode: 1 });
		expect({ script, stderr: run.stderr }).toEqual({
			script,
			stderr: expect.stringContaining("is a pull request"),
		});
		expect({ script, requests: run.requests }).toEqual({
			script,
			requests: [],
		});
	}
});

test("a number GitHub answers as a pull request is refused", async () => {
	const ws = makeGitHubWorkspace({ "1": {}, "2": { pull: true } });
	for (const args of [["2"], ["#2", "--remote"]]) {
		const script = args.length === 1 ? "sync.ts" : "show.ts";
		const run = await runCli(ws, script, args);
		expect(run.exitCode).toBe(1);
		expect(run.stderr).toContain(
			"SKALD-2 is a pull request; ttt tickets are issues.",
		);
	}
});
