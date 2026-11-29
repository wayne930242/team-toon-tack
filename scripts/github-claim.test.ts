/**
 * `ttt claim` and `ttt sync --update` on GitHub through the fake `gh`: the
 * claim protocol (forge/claim.ts) end to end, what cycle.toon records, and
 * the refusals before any write.
 */
import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { decode } from "@toon-format/toon";
import {
	makeGitHubWorkspace,
	readCycleText,
	readForge,
} from "./test-support/github-workspace.js";
import {
	type LinearWorkspace,
	runCli,
} from "./test-support/linear-workspace.js";

const LABEL = "status: in progress";
const MAPPED = { in_progress: LABEL, in_review: "status: in review" };

type Request = { method: string; path: string };
const writesOf = (requests: unknown[]) =>
	(requests as Request[]).filter((r) => r.method !== "GET");

interface Cached {
	id: string;
	status: string;
	localStatus: string;
	assignee?: string;
	assignees?: string[];
}

function cached(ws: LinearWorkspace, id = "SKALD-1"): Cached | undefined {
	const data = decode(readCycleText(ws), { strict: false }) as unknown as {
		tasks: Cached[];
	};
	return data.tasks.find((t) => t.id === id);
}

test("ttt claim adds the label and the login, keeps the other assignee, and records both", async () => {
	const ws = makeGitHubWorkspace(
		{ "1": { assignees: ["octocat"] } },
		{
			labels: MAPPED,
			localIds: ["SKALD-1"],
			state: { assignable: ["wayne930242", "octocat"] },
		},
	);
	const run = await runCli(ws, "claim.ts", ["1"]);
	expect(run.exitCode, run.stderr).toBe(0);
	expect(run.stdout).toContain(`GitHub: SKALD-1 → ${LABEL}`);
	expect(readForge(ws).issues["1"]).toMatchObject({
		labels: [LABEL],
		assignees: ["octocat", "wayne930242"],
	});
	expect(cached(ws)).toMatchObject({
		status: LABEL,
		localStatus: "in-progress",
		assignee: "wayne930242",
		assignees: ["octocat", "wayne930242"],
	});
});

test("a re-claim of my own in-progress ticket writes nothing", async () => {
	const ws = makeGitHubWorkspace(
		{ "1": { labels: [LABEL], assignees: ["wayne930242"] } },
		{ labels: MAPPED, localIds: ["SKALD-1"] },
	);
	const run = await runCli(ws, "claim.ts", ["SKALD-1"]);
	expect(run.exitCode, run.stderr).toBe(0);
	expect(writesOf(run.requests)).toEqual([]);
	expect(cached(ws)?.localStatus).toBe("in-progress");
});

test("a ticket in progress for someone else is refused before any write", async () => {
	const ws = makeGitHubWorkspace(
		{ "1": { labels: [LABEL], assignees: ["octocat"] } },
		{ labels: MAPPED, localIds: ["SKALD-1"] },
	);
	const before = readCycleText(ws);
	const run = await runCli(ws, "claim.ts", ["SKALD-1"]);
	expect(run.exitCode).toBe(1);
	expect(run.stderr).toContain("assigned to octocat");
	expect(writesOf(run.requests)).toEqual([]);
	expect(readCycleText(ws)).toBe(before);
});

test("sync --update pushes a local claim through the claim protocol", async () => {
	const ws = makeGitHubWorkspace(
		{ "1": {} },
		{
			labels: MAPPED,
			localIds: ["SKALD-1"],
			cached: { "SKALD-1": { status: "Open", localStatus: "in-progress" } },
		},
	);
	const local = path.join(ws.dir, "local.toon");
	writeFileSync(
		local,
		readFileSync(local, "utf8").replace(
			"status_source: remote",
			"status_source: local",
		),
	);
	const run = await runCli(ws, "sync.ts", ["--update"]);
	expect(run.exitCode, run.stderr).toBe(0);
	expect(readForge(ws).issues["1"]).toMatchObject({
		labels: [LABEL],
		assignees: ["wayne930242"],
	});
	expect(
		writesOf(run.requests).map((r) => `${r.method} ${r.path.split("/").pop()}`),
	).toEqual(["POST labels", "POST assignees"]);
});

test("sync --update with no current user refuses the claim push instead of a bare label (rv2-F002)", async () => {
	const ws = makeGitHubWorkspace(
		{ "1": {} },
		{
			labels: MAPPED,
			localIds: ["SKALD-1"],
			cached: { "SKALD-1": { status: "Open", localStatus: "in-progress" } },
		},
	);
	const local = path.join(ws.dir, "local.toon");
	writeFileSync(
		local,
		readFileSync(local, "utf8")
			.replace("status_source: remote", "status_source: local")
			.replace(/^current_user: .*\n/m, ""),
	);
	const run = await runCli(ws, "sync.ts", ["--update"]);
	expect(run.stdout + run.stderr).toContain(
		"no current user to claim it for: set current_user in local.toon",
	);
	expect(writesOf(run.requests)).toEqual([]);
	expect(readForge(ws).issues["1"].labels ?? []).toEqual([]);
	expect(cached(ws)?.localStatus).toBe("in-progress");
});
