/**
 * `ttt show --remote` searching a forge (GitHub, GitLab) at the source:
 * text, status with closed issues, label, assignee, and `--limit`, as
 * `--json` reports it. Both run through their fake CLI; no real forge.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import type { ForgeIssueSeed } from "./test-support/forge-mock.js";
import { makeGitHubWorkspace } from "./test-support/github-workspace.js";
import { makeGitLabWorkspace } from "./test-support/gitlab-workspace.js";
import {
	type LinearWorkspace,
	type MockIssueSeed,
	makeLinearWorkspace,
	runCli,
} from "./test-support/linear-workspace.js";

const ISSUES: Record<string, ForgeIssueSeed> = {
	"1": { title: "Map marker drops", assignees: ["octocat"], labels: ["bug"] },
	"2": { title: "Route panel", body: "the map marker stays", state: "closed" },
	"3": { title: "Marker only" },
	"4": { title: "Login", state: "closed", assignees: ["wayne930242"] },
};
const labels = {
	in_progress: "status: in progress",
	in_review: "status: in review",
};

async function list(ws: LinearWorkspace, ...args: string[]) {
	const run = await runCli(ws, "../bin/cli.ts", [
		"show",
		"--remote",
		...args,
		"--json",
	]);
	expect(run.exitCode, run.stderr).toBe(0);
	const { data } = JSON.parse(run.stdout);
	const requests = run.requests as unknown as { path: string }[];
	return {
		ids: data.tickets.map((t: { id: string }) => t.id),
		data,
		stderr: run.stderr,
		paths: requests.flatMap((r) =>
			r.path ? [decodeURIComponent(r.path)] : [],
		),
	};
}

for (const [name, workspace, closedOnly] of [
	["GitHub", makeGitHubWorkspace, "state=closed"],
	["GitLab", makeGitLabWorkspace, "state=closed"],
] as const) {
	describe(name, () => {
		test("--query finds title and body text, open and closed, whoever holds it", async () => {
			const got = await list(workspace(ISSUES), "--query", "map marker");
			expect(got.ids).toEqual(["SKALD-2", "SKALD-1"]);
			expect(got.data.truncated).toBe(false);
			expect(got.paths.some((p) => /q=|search=/.test(p))).toBe(true);
		});

		test("--query narrows by status, label and assignee", async () => {
			const ws = workspace(ISSUES);
			const by = async (...args: string[]) =>
				(await list(ws, "--query", "marker", ...args)).ids;
			expect(await by("--status", "Closed")).toEqual(["SKALD-2"]);
			expect(await by("--status", "Open")).toEqual(["SKALD-3", "SKALD-1"]);
			expect(await by("--label", "bug")).toEqual(["SKALD-1"]);
			expect(await by("--user", "octo")).toEqual(["SKALD-1"]);
			expect(await by("--user", "unassigned", "--status", "Open")).toEqual([
				"SKALD-3",
			]);
		});

		test("--status Closed asks the forge for closed issues only", async () => {
			const got = await list(
				workspace(ISSUES),
				"--status",
				"Closed",
				"--user",
				"any",
			);
			expect(got.ids).toEqual(["SKALD-4", "SKALD-2"]);
			expect(got.paths.some((p) => p.includes(closedOnly))).toBe(true);
		});

		test("--limit returns that many matches and says when more exist", async () => {
			const ws = workspace(ISSUES);
			const cut = await list(ws, "--query", "marker", "--limit", "2");
			expect(cut.ids).toEqual(["SKALD-3", "SKALD-2"]);
			expect(cut.data.truncated).toBe(true);
			const whole = await list(ws, "--query", "marker", "--limit", "3");
			expect(whole.ids.length).toBe(3);
			expect(whole.data.truncated).toBe(false);
		});

		test("--limit counts matches after an assignee filter only ttt can apply", async () => {
			const got = await list(
				workspace({
					"1": { assignees: ["octocat"] },
					"2": {},
					"3": { assignees: ["hubot"] },
				}),
				"--user",
				"octo",
				"--limit",
				"1",
			);
			expect(got.ids).toEqual(["SKALD-1"]);
			expect(got.data.truncated).toBe(false);
		});

		test("a status or label the forge lacks is named, with the ones it has", async () => {
			const ws = workspace(ISSUES, { labels });
			const status = await list(ws, "--status", "Done", "--user", "any");
			expect(status.ids).toEqual([]);
			expect(status.data.unmatched).toEqual([
				'no status matches "Done"; statuses: Open, status: in progress, status: in review, Closed, Not planned',
			]);
			const label = await list(ws, "--label", "nope", "--user", "any");
			expect(label.data.unmatched[0]).toContain('no label matches "nope"');
			const fine = await list(ws, "--status", "Open", "--user", "any");
			expect(fine.data.unmatched).toBeUndefined();
		});

		test("commas split labels, and a ticket needs all of them (TWR-F002)", async () => {
			const ws = workspace(
				{
					"1": { title: "Print a", labels: ["bug"] },
					"2": { title: "Print b", labels: ["bug", "ui"] },
					"3": { title: "Print c", labels: ["ui"] },
				},
				{ state: { labels: ["bug", "ui"] } },
			);
			for (const query of [
				["--user", "any"],
				["--query", "Print"],
			]) {
				const got = await list(ws, ...query, "--label", "bug, ui");
				expect(got.ids).toEqual(["SKALD-2"]);
				const none = await list(ws, ...query, "--label", "bug,nope");
				expect(none.ids).toEqual([]);
				expect(none.data.unmatched).toEqual([
					expect.stringContaining('no label matches "nope"'),
				]);
			}
		});

		test("--limit counts matches of several labels", async () => {
			const ws = workspace(
				{
					"1": { labels: ["bug", "ui"] },
					"2": { labels: ["bug"] },
					"3": { labels: ["ui"] },
				},
				{ state: { labels: ["bug", "ui"] } },
			);
			const got = await list(
				ws,
				"--user",
				"any",
				"--label",
				"ui,bug",
				"--limit",
				"1",
			);
			expect(got.ids).toEqual(["SKALD-1"]);
		});

		test("an assignee nobody matches, and a priority the forge cannot hold, are named", async () => {
			const ws = workspace(ISSUES);
			const who = await list(ws, "--query", "marker", "--user", "nobody-here");
			expect(who.ids).toEqual([]);
			expect(who.data.unmatched).toEqual([
				expect.stringContaining('no user matches "nobody-here"'),
			]);
			const priority = await list(ws, "--user", "any", "--priority", "1");
			expect(priority.data.unmatched).toEqual([
				expect.stringContaining("no priority"),
			]);
		});

		test("--open lists every open status, and no closed one (TWR-F007)", async () => {
			const ws = workspace(
				{
					"1": { labels: ["status: in review"] },
					"2": { labels: ["status: in progress"] },
					"3": {},
					"4": { state: "closed" },
				},
				{ labels },
			);
			const got = await list(ws, "--user", "any", "--open");
			expect(got.ids).toEqual(["SKALD-3", "SKALD-2", "SKALD-1"]);
		});
	});
}

test("Linear: --limit caps the request and flags the cut", async () => {
	const rows = Object.fromEntries(
		Array.from({ length: 5 }, (_, i) => [
			`MP-${i + 1}`,
			{ state: "s-todo", assigneeId: "u1" },
		]),
	);
	const ws = makeLinearWorkspace(rows, { localIds: [] });
	for (const args of [[], ["--query", "Task"]]) {
		const run = await runCli(ws, "../bin/cli.ts", [
			"show",
			"--remote",
			...args,
			"--limit",
			"2",
			"--json",
		]);
		expect(run.exitCode, run.stderr).toBe(0);
		const { data } = JSON.parse(run.stdout);
		expect(data.count).toBe(2);
		expect(data.truncated).toBe(true);
		expect(run.requests.at(-1)?.variables.first).toBe(2);
	}
});

test("--limit takes a positive whole number and no single ticket", async () => {
	const ws = makeGitHubWorkspace(ISSUES);
	for (const args of [["--limit", "0"], ["--limit", "x"], ["--limit"]]) {
		const run = await runCli(ws, "show.ts", ["--remote", ...args]);
		expect(run.exitCode).toBe(2);
		expect(run.stderr).toContain("--limit needs a whole number above 0");
		expect(run.requests).toEqual([]);
	}
	const one = await runCli(ws, "show.ts", ["1", "--remote", "--limit", "5"]);
	expect(one.exitCode).toBe(2);
	expect(one.stderr).toContain("--limit only applies to searches");
});

describe("Linear", () => {
	const seed = (issues: Record<string, MockIssueSeed>) => {
		const ws = makeLinearWorkspace(issues, { localIds: [] });
		const state = JSON.parse(readFileSync(ws.statePath, "utf8"));
		state.labels = [
			{ id: "l-bug", name: "bug" },
			{ id: "l-ui", name: "ui" },
		];
		writeFileSync(ws.statePath, JSON.stringify(state));
		return ws;
	};

	test("a text search names a status or label nobody has, before it searches (TWR-F002)", async () => {
		const ws = seed({ "MP-1": { state: "s-done", title: "Print layout" } });
		for (const [flag, value, note] of [
			["--status", "Closed", 'no status matches "Closed"; statuses: Backlog'],
			["--label", "bug, nope", 'no label matches "nope"; labels: bug, ui'],
		]) {
			const got = await list(ws, "--query", "Print", flag, value);
			expect(got.ids).toEqual([]);
			expect(got.data.unmatched).toEqual([expect.stringContaining(note)]);
		}
		const fine = await list(ws, "--query", "Print", "--status", "Done");
		expect(fine.ids).toEqual(["MP-1"]);
		expect(fine.data.unmatched).toBeUndefined();
	});

	test("commas split labels, all of them asked of Linear (TWR-F002)", async () => {
		const ws = seed({
			"MP-1": { state: "s-todo", title: "Print a", labelIds: ["l-bug"] },
			"MP-2": {
				state: "s-todo",
				title: "Print b",
				labelIds: ["l-bug", "l-ui"],
			},
		});
		const filters: unknown[] = [];
		for (const query of [
			["--user", "any"],
			["--query", "Print"],
		]) {
			const run = await runCli(ws, "../bin/cli.ts", [
				...["show", "--remote", ...query, "--label", "bug, ui", "--json"],
			]);
			const { data } = JSON.parse(run.stdout);
			expect(data.tickets.map((t: { id: string }) => t.id)).toEqual(["MP-2"]);
			const { filter } = run.requests.at(-1)?.variables as {
				filter: { and?: unknown };
			};
			filters.push(filter.and);
		}
		expect(filters).toEqual([
			[
				{ labels: { name: { in: ["bug"] } } },
				{ labels: { name: { in: ["ui"] } } },
			],
			[
				{ labels: { name: { containsIgnoreCase: "bug" } } },
				{ labels: { name: { containsIgnoreCase: "ui" } } },
			],
		]);
	});

	test("--open lists In Review and Backlog too, and no closed ticket (TWR-F007)", async () => {
		const mine = { assigneeId: "u1" };
		const ws = seed({
			"MP-1": { state: "s-review", ...mine },
			"MP-2": { state: "s-backlog", ...mine },
			"MP-3": { state: "s-todo", ...mine },
			"MP-4": { state: "s-done", ...mine },
			"MP-5": { state: "s-canceled", ...mine },
		});
		expect((await list(ws, "--open")).ids).toEqual(["MP-1", "MP-2", "MP-3"]);
	});
});

test("--open needs --remote and goes with neither --status nor --query", async () => {
	const ws = makeGitHubWorkspace(ISSUES);
	for (const args of [
		["--open"],
		["--remote", "--open", "--status", "Open"],
		["--remote", "--open", "--query", "x"],
		["--remote", "1", "--open"],
	]) {
		const run = await runCli(ws, "show.ts", args);
		expect(run.exitCode, args.join(" ")).toBe(2);
		expect(run.stderr).toContain("--open");
		expect(run.requests).toEqual([]);
	}
});
