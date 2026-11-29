/**
 * Replays of the forge claim's bug paths (docs/state-models/cache config
 * forge-second-machine, docs/state-models/ticket config remote-forge)
 * against the real CLI and the fake `gh`. Each test asserts the broken rule
 * in the reader's words; G1's replay is red on a claim that writes the label
 * and the assignee without reading them back, G2's on a claim that reads
 * back only for another claimer.
 */
import { test } from "bun:test";
import assert from "node:assert/strict";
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

function workspace(assignable = ["wayne930242", "octocat"]) {
	return makeGitHubWorkspace(
		{ "1": { title: "Free" } },
		{ labels: MAPPED, localIds: ["SKALD-1"], state: { assignable } },
	);
}

function localStatus(ws: LinearWorkspace): string | undefined {
	const data = decode(readCycleText(ws), { strict: false }) as unknown as {
		tasks: { id: string; localStatus: string }[];
	};
	return data.tasks.find((t) => t.id === "SKALD-1")?.localStatus;
}

test("control: a GitHub claim nobody contests exits 0 with the label and the claimer on the issue", async () => {
	const ws = workspace();
	const run = await runCli(ws, "claim.ts", ["SKALD-1"]);
	assert.equal(run.exitCode, 0, run.stderr);
	const issue = readForge(ws).issues["1"];
	assert.deepEqual(issue.labels, [LABEL]);
	assert.deepEqual(issue.assignees, ["wayne930242"]);
	assert.equal(localStatus(ws), "in-progress");
});

// --- CycleCache: ExclusiveClaim (config forge-second-machine, fix G1) -------

test("CycleCache#G1 ExclusiveClaim: a claim another claimer joined between its write and its re-read must not exit 0", async () => {
	const ws = workspace();
	// octocat claims from a second machine right after this claim's write
	const run = await runCli(ws, "claim.ts", ["SKALD-1"], {
		MOCK_FORGE_CONTEST: "1:octocat",
	});
	const issue = readForge(ws).issues["1"];
	// Rule: two agents never both hold a successful claim of one ticket
	assert.ok(
		run.exitCode !== 0,
		`claim exited 0 while octocat also claimed; assignees ${issue.assignees}`,
	);
	assert.match(run.stderr, /contested by octocat/);
	// Only this claimer's own part is taken back; the label stays
	assert.deepEqual(issue.assignees, ["octocat"]);
	assert.deepEqual(issue.labels, [LABEL]);
	assert.equal(localStatus(ws), "pending");
});

// --- TicketStatus: ClaimExitMeansShared (config remote-forge, fix G2) -------

test.skip("TicketStatus#G2 ClaimExitMeansShared: a claim GitHub dropped the assignee of must not exit 0, and takes its label back", async () => {
	// GitHub drops an assignee without access silently: the write answers 201
	const ws = workspace(["octocat"]);
	const run = await runCli(ws, "claim.ts", ["SKALD-1"]);
	const issue = readForge(ws).issues["1"];
	// Rule: when `ttt claim` exits 0 in remote mode, the source took the claim
	assert.ok(
		run.exitCode !== 0,
		`claim exited 0; labels ${issue.labels}; assignees ${issue.assignees}`,
	);
	assert.deepEqual(issue.labels ?? [], []);
	assert.deepEqual(issue.assignees ?? [], []);
	assert.equal(localStatus(ws), "pending");
});

test.skip("TicketStatus#G2b ClaimExitMeansShared: a claim whose assignee write failed takes its label back", async () => {
	const ws = workspace();
	const run = await runCli(ws, "claim.ts", ["SKALD-1"], {
		MOCK_FORGE_FAIL_WRITE: "assignees:500",
	});
	const issue = readForge(ws).issues["1"];
	assert.ok(
		run.exitCode !== 0,
		"claim exited 0 with its assignee write failed",
	);
	assert.deepEqual(issue.labels ?? [], []);
	assert.equal(localStatus(ws), "pending");
});
