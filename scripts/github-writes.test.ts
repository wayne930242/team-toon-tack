/**
 * GitHub writes through the fake `gh` (test-support/bin/gh): create,
 * comment, assign, edit, status --set, done -m, cancel, order review, and
 * every refusal before a write. Nothing here reaches a real GitHub.
 */
import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { decode } from "@toon-format/toon";
import type { ForgeIssueSeed } from "./test-support/forge-mock.js";
import {
	makeGitHubWorkspace,
	readCycleText,
	readForge,
} from "./test-support/github-workspace.js";
import {
	type LinearWorkspace,
	runCli,
} from "./test-support/linear-workspace.js";

const MAPPED = {
	in_progress: "status: in progress",
	in_review: "status: in review",
};

type Request = { method: string; path: string; body?: unknown };
const writesOf = (requests: unknown[]) =>
	(requests as Request[]).filter((r) => r.method !== "GET");

function cachedIds(ws: LinearWorkspace): string[] {
	const data = decode(readCycleText(ws), { strict: false }) as unknown as {
		tasks: { id: string }[];
	};
	return data.tasks.map((t) => t.id);
}

function workspace(
	issues: Record<string, ForgeIssueSeed>,
	options: Parameters<typeof makeGitHubWorkspace>[1] = {},
) {
	return makeGitHubWorkspace(issues, { labels: MAPPED, ...options });
}

test("ttt create -t ... -a <login> -l <name> creates the issue as 'gh issue create -a' does", async () => {
	const ws = workspace({ "1": {} }, { localIds: ["SKALD-1"] });
	const run = await runCli(ws, "create.ts", [
		"-t",
		"New one",
		"-d",
		"Body",
		"-a",
		"wayne930242",
		"-l",
		"bug",
	]);
	expect(run.exitCode, run.stderr).toBe(0);
	expect(run.stdout).toContain("✅ Created SKALD-2: New one");
	const created = readForge(ws).issues["2"];
	expect(created).toMatchObject({
		title: "New one",
		body: "Body",
		assignees: ["wayne930242"],
		labels: ["bug"],
	});
	expect(cachedIds(ws)).toContain("SKALD-2");
});

test("ttt create refuses an unknown user, --priority, and --estimate before creating", async () => {
	const ws = workspace({ "1": {} }, { localIds: ["SKALD-1"] });
	const labelsBefore = readForge(ws).labels;
	const cases: [string[], string][] = [
		[["-t", "x", "-a", "octocat"], 'User "octocat" not found in config.'],
		[["-t", "x", "-p", "2"], "GitHub issues have no priority field"],
		[["-t", "x", "--estimate", "3"], "GitHub has no estimate field"],
	];
	for (const [args, message] of cases) {
		const run = await runCli(ws, "create.ts", args);
		expect({ args, exitCode: run.exitCode }).toEqual({ args, exitCode: 1 });
		expect(run.stderr).toContain(message);
		expect(writesOf(run.requests)).toEqual([]);
	}
	// A label the repo lacks is skipped with a warning, never created
	const label = await runCli(ws, "create.ts", ["-t", "x", "-l", "nope"]);
	expect(label.exitCode, label.stderr).toBe(0);
	expect(label.stderr).toContain('label "nope" not found');
	expect(readForge(ws).issues["2"].labels ?? []).toEqual([]);
	expect(readForge(ws).labels).toEqual(labelsBefore);
});

test("ttt create -a refuses a configured login GitHub would drop", async () => {
	const ws = workspace({ "1": {} }, { state: { assignable: ["octocat"] } });
	const run = await runCli(ws, "create.ts", ["-t", "x", "-a", "wayne930242"]);
	expect(run.exitCode).toBe(1);
	expect(run.stderr).toContain(
		"wayne930242 cannot be assigned in wayne930242/skald",
	);
	expect(writesOf(run.requests)).toEqual([]);
});

test("ttt create --parent makes a sub-issue, and is refused where sub-issues are unavailable", async () => {
	const ws = workspace({ "1": { title: "Parent" } });
	const run = await runCli(ws, "create.ts", ["-t", "Child", "--parent", "1"]);
	expect(run.exitCode, run.stderr).toBe(0);
	expect(readForge(ws).issues["2"].parent).toBe(1);

	const none = await runCli(
		ws,
		"create.ts",
		["-t", "Orphan", "--parent", "1"],
		{
			MOCK_FORGE_NO_SUB_ISSUES: "1",
		},
	);
	expect(none.exitCode).toBe(1);
	expect(none.stderr).toContain("GitHub sub-issues are not available");
	expect(writesOf(none.requests)).toEqual([]);
	expect(Object.keys(readForge(ws).issues)).toEqual(["1", "2"]);
});

test("ttt comment posts a comment", async () => {
	const ws = workspace({ "1": {} }, { localIds: ["SKALD-1"] });
	const run = await runCli(ws, "comment.ts", ["1", "-m", "Looks good"]);
	expect(run.exitCode, run.stderr).toBe(0);
	expect(run.stdout).toContain("GitHub: Comment added to SKALD-1");
	expect(readForge(ws).issues["1"].comments).toEqual(["Looks good"]);
});

test("ttt status --set in-review swaps the mapped labels and keeps the others", async () => {
	const ws = workspace(
		{ "1": { labels: ["bug", "status: in progress"] } },
		{
			localIds: ["SKALD-1"],
			cached: {
				"SKALD-1": { status: MAPPED.in_progress, localStatus: "in-progress" },
			},
		},
	);
	const run = await runCli(ws, "status.ts", ["SKALD-1", "--set", "in-review"]);
	expect(run.exitCode, run.stderr).toBe(0);
	expect(run.stdout).toContain("GitHub: SKALD-1 → status: in review");
	const issue = readForge(ws).issues["1"];
	expect(issue.labels).toEqual(["bug", "status: in review"]);
	expect(issue.state ?? "open").toBe("open");
});

test("without mapped labels, status --set in-progress and in-review, claim, and order review refuse naming the config key, before any request", async () => {
	const ws = makeGitHubWorkspace({ "1": {} }, { localIds: ["SKALD-1"] });
	const before = readCycleText(ws);
	const runs: [string, string[], string][] = [
		[
			"status.ts",
			["SKALD-1", "--set", "in-progress"],
			"source.github.labels.in_progress",
		],
		[
			"status.ts",
			["SKALD-1", "--set", "+1"],
			"source.github.labels.in_progress",
		],
		[
			"status.ts",
			["SKALD-1", "--set", "in-review"],
			"source.github.labels.in_review",
		],
		["claim.ts", ["SKALD-1"], "source.github.labels.in_progress"],
		[
			"order.ts",
			["review", "skald/2026-11-30-a", "SKALD-1"],
			"source.github.labels.in_review",
		],
	];
	for (const [script, args, key] of runs) {
		const run = await runCli(ws, script, args);
		expect({ script, args, exitCode: run.exitCode }).toEqual({
			script,
			args,
			exitCode: 1,
		});
		expect(run.stderr).toContain(key);
		expect(run.stderr).toContain('"status: in progress"');
		expect(run.stderr).toContain("ttt never creates labels");
		expect({ script, requests: run.requests }).toEqual({
			script,
			requests: [],
		});
	}
	expect(readCycleText(ws)).toBe(before);
});

test("a mapped label the repo lacks is refused at the command, listing the repo's labels, and is not created", async () => {
	const ws = makeGitHubWorkspace(
		{ "1": {} },
		{ labels: { in_progress: "status: wip" }, localIds: ["SKALD-1"] },
	);
	const run = await runCli(ws, "status.ts", [
		"SKALD-1",
		"--set",
		"in-progress",
	]);
	expect(run.exitCode).toBe(1);
	expect(run.stderr).toContain(
		'source.github.labels.in_progress "status: wip" is not a label of wayne930242/skald, and ttt never creates labels. Its labels: "bug", "status: in progress", "status: in review".',
	);
	expect(writesOf(run.requests)).toEqual([]);
	expect(readForge(ws).labels).not.toContain("status: wip");
});

test("ttt done -m closes the issue as completed and comments once, across a rerun with 120 prior comments", async () => {
	const ws = workspace(
		{ "1": { labels: ["status: in progress"], comments: 120 } },
		{
			localIds: ["SKALD-1"],
			cached: {
				"SKALD-1": { status: MAPPED.in_progress, localStatus: "in-progress" },
			},
		},
	);
	const first = await runCli(ws, "done-job.ts", ["SKALD-1", "-m", "Fixed it"]);
	expect(first.exitCode, first.stderr).toBe(0);
	const issue = readForge(ws).issues["1"];
	expect(issue.state).toBe("closed");
	expect(issue.state_reason).toBe("completed");
	expect(issue.labels).toEqual([]);
	const count = () =>
		(readForge(ws).issues["1"].comments as string[]).filter((c) =>
			c.includes("Fixed it"),
		).length;
	expect(count()).toBe(1);

	const rerun = await runCli(ws, "done-job.ts", ["SKALD-1", "-m", "Fixed it"]);
	expect(rerun.exitCode, rerun.stderr).toBe(0);
	expect(count()).toBe(1);
	expect(writesOf(rerun.requests)).toEqual([]);
});

test("ttt done refuses to reopen an issue closed as not planned", async () => {
	const ws = workspace(
		{ "1": { state: "closed", state_reason: "not_planned" } },
		{
			localIds: ["SKALD-1"],
			cached: {
				"SKALD-1": { status: MAPPED.in_progress, localStatus: "in-progress" },
			},
		},
	);
	const run = await runCli(ws, "done-job.ts", ["SKALD-1", "-m", "x"]);
	expect(run.exitCode).toBe(1);
	expect(run.stderr).toContain(
		"SKALD-1 is closed as not planned at GitHub; ttt does not reopen it",
	);
	expect(writesOf(run.requests)).toEqual([]);
	expect(readForge(ws).issues["1"].state_reason).toBe("not_planned");
});

test("ttt cancel closes the issue as not planned and drops it from cycle.toon", async () => {
	const ws = workspace(
		{ "1": { labels: ["status: in progress"] } },
		{ localIds: ["SKALD-1"] },
	);
	const run = await runCli(ws, "cancel.ts", ["SKALD-1", "--yes"]);
	expect(run.exitCode, run.stderr).toBe(0);
	const issue = readForge(ws).issues["1"];
	expect(issue.state).toBe("closed");
	expect(issue.state_reason).toBe("not_planned");
	expect(cachedIds(ws)).toEqual([]);
});

test("ttt assign sets the assignee by login; ttt edit sets the title and labels and keeps the status label", async () => {
	const ws = workspace(
		{ "1": { labels: ["status: in progress"], assignees: ["wayne930242"] } },
		{
			localIds: ["SKALD-1"],
			state: { assignable: ["wayne930242", "octocat"] },
		},
	);
	// octocat is a configured user only once init saw it; add it here
	const config = path.join(ws.dir, "config.toon");
	const text = readFileSync(config, "utf8");
	writeFileSync(
		config,
		text.replace(
			"users:",
			'users:\n  octocat:\n    id: "2"\n    login: octocat\n    email: ""\n    displayName: octocat',
		),
	);
	const assign = await runCli(ws, "assign.ts", ["SKALD-1", "-a", "octocat"]);
	expect(assign.exitCode, assign.stderr).toBe(0);
	expect(readForge(ws).issues["1"].assignees).toEqual(["octocat"]);

	const edit = await runCli(ws, "edit.ts", [
		"SKALD-1",
		"-t",
		"Renamed",
		"-l",
		"bug",
	]);
	expect(edit.exitCode, edit.stderr).toBe(0);
	expect(readForge(ws).issues["1"]).toMatchObject({
		title: "Renamed",
		labels: ["bug", "status: in progress"],
	});

	const priority = await runCli(ws, "edit.ts", ["SKALD-1", "-p", "2"]);
	expect(priority.exitCode).toBe(1);
	expect(priority.stderr).toContain("GitHub issues have no priority field");
	expect(priority.requests).toEqual([]);

	const relation = await runCli(ws, "edit.ts", [
		"SKALD-1",
		"-t",
		"Again",
		"--blocks",
		"2",
	]);
	expect(relation.exitCode).toBe(1);
	expect(relation.stderr).toContain("Relations are not supported");
	expect(writesOf(relation.requests)).toEqual([]);
});
