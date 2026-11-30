import { test } from "bun:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { decode, encode } from "@toon-format/toon";
import { EXIT_CODES } from "./lib/machine/index.js";
import { makeGitHubWorkspace } from "./test-support/github-workspace.js";
import {
	holdAt,
	makeLinearWorkspace,
	moveRemote,
	readLocalStatuses,
	runCli,
} from "./test-support/linear-workspace.js";
import { makeTrelloWorkspace } from "./test-support/trello-workspace.js";

interface StoredTask {
	id: string;
	localStatus: string;
}

function task(id: string, priority: number, localStatus: string) {
	return {
		id,
		linearId: `uuid-${id}`,
		sourceId: `uuid-${id}`,
		sourceType: "linear",
		title: `Task ${id}`,
		status: localStatus === "completed" ? "Done" : "Todo",
		localStatus,
		assignee: "me@example.com",
		priority,
		labels: ["backend"],
	};
}

/** Local-only workspace so claiming never reaches a remote source. */
function makeWorkspace(): string {
	const dir = mkdtempSync(path.join(tmpdir(), "ttt-claim-test-"));

	writeFileSync(
		path.join(dir, "config.toon"),
		encode({
			teams: { dev: { id: "team-dev", name: "Dev" } },
			users: { me: { id: "u1", email: "me@example.com", displayName: "Me" } },
			status_transitions: {
				todo: "Todo",
				in_progress: "In Progress",
				done: "Done",
			},
		}),
	);
	writeFileSync(
		path.join(dir, "local.toon"),
		encode({ current_user: "me", team: "dev", status_source: "local" }),
	);
	writeFileSync(
		path.join(dir, "cycle.toon"),
		encode({
			cycleId: "c1",
			cycleName: "Cycle 1",
			updatedAt: "2026-09-01T00:00:00.000Z",
			tasks: [
				task("MP-1", 3, "pending"),
				task("MP-2", 1, "pending"),
				task("MP-3", 4, "completed"),
			],
		}),
	);

	return dir;
}

function readStatuses(dir: string): Record<string, string> {
	const stored = decode(readFileSync(path.join(dir, "cycle.toon"), "utf8"), {
		strict: false,
	}) as unknown as { tasks: StoredTask[] };
	return Object.fromEntries(stored.tasks.map((t) => [t.id, t.localStatus]));
}

async function runClaim(
	dir: string,
	args: string[],
	extraEnv: Record<string, string> = {},
) {
	const proc = Bun.spawn(
		["bun", path.join(import.meta.dirname, "claim.ts"), ...args],
		{
			env: {
				...process.env,
				TOON_DIR: dir,
				LINEAR_API_KEY: "",
				LINEAR_CLIENT_ID: "",
				LINEAR_CLIENT_SECRET: "",
				LINEAR_ACCESS_TOKEN: "",
				LINEAR_TTT_USER: "",
				...extraEnv,
			},
			stdout: "pipe",
			stderr: "pipe",
		},
	);
	const [stdout, stderr] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
	]);
	await proc.exited;
	return { stdout, stderr, exitCode: proc.exitCode };
}

test("ttt claim moves every claimable ticket in the batch to in-progress", async () => {
	const dir = makeWorkspace();

	const { stdout, exitCode } = await runClaim(dir, ["MP-1", "MP-2", "MP-3"]);

	assert.equal(exitCode, 0);
	assert.deepEqual(readStatuses(dir), {
		"MP-1": "in-progress",
		"MP-2": "in-progress",
		"MP-3": "completed",
	});
	assert.match(stdout, /Local: MP-1 → in-progress/);
	assert.match(stdout, /Local: MP-2 → in-progress/);
	assert.match(stdout, /MP-3 已完成/);
});

test("ttt claim next <n> claims the top n pending tickets by priority", async () => {
	const dir = makeWorkspace();

	const { stdout } = await runClaim(dir, ["next", "2"]);

	// MP-2 is urgent (1), MP-1 is medium (3), MP-3 is already completed.
	assert.match(stdout, /Auto-selected: MP-2, MP-1/);
	assert.deepEqual(readStatuses(dir), {
		"MP-1": "in-progress",
		"MP-2": "in-progress",
		"MP-3": "completed",
	});
});

test("ttt claim aborts the whole batch when any issue ID is unknown", async () => {
	const dir = makeWorkspace();

	const { stderr, exitCode } = await runClaim(dir, ["MP-1", "MP-999"]);

	assert.notEqual(exitCode, 0, "an unknown ID must not report success");
	assert.match(stderr, /MP-999 not found/);
	assert.deepEqual(
		readStatuses(dir),
		{ "MP-1": "pending", "MP-2": "pending", "MP-3": "completed" },
		"no ticket may be claimed when the batch cannot be fully resolved",
	);
});

test("ttt claim --dry-run leaves every ticket untouched", async () => {
	const dir = makeWorkspace();

	const { stdout } = await runClaim(dir, ["MP-1", "MP-2", "--dry-run"]);

	assert.match(stdout, /\(dry-run: no changes made\)/);
	assert.deepEqual(readStatuses(dir), {
		"MP-1": "pending",
		"MP-2": "pending",
		"MP-3": "completed",
	});
});

/** Remote-source workspace: claiming reaches the fake Linear API. */
function makeRemoteWorkspace(): string {
	const dir = makeWorkspace();
	writeFileSync(
		path.join(dir, "local.toon"),
		encode({ current_user: "me", team: "dev", status_source: "remote" }),
	);
	return dir;
}

async function runClaimRemote(dir: string, args: string[]) {
	const log = path.join(dir, "requests.jsonl");
	writeFileSync(log, "");
	// The fake MP-7 keeps what the claim writes, so the claim can read it back
	const state = path.join(dir, "mock-linear.json");
	writeFileSync(
		state,
		JSON.stringify({
			issues: {
				"MP-7": {
					state: process.env.MOCK_LINEAR_ISSUE_STATE ?? "s-backlog",
					assigneeId: process.env.MOCK_LINEAR_ISSUE_ASSIGNEE,
				},
			},
		}),
	);
	const proc = Bun.spawn(
		[
			"bun",
			"--preload",
			path.join(import.meta.dirname, "test-support/linear-mock.ts"),
			path.join(import.meta.dirname, "claim.ts"),
			...args,
		],
		{
			env: {
				...process.env,
				TOON_DIR: dir,
				LINEAR_API_KEY: "test-key",
				MOCK_LINEAR_LOG: log,
				MOCK_LINEAR_STATE: state,
			},
			stdout: "pipe",
			stderr: "pipe",
		},
	);
	const [stdout, stderr] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
	]);
	await proc.exited;
	const requests = readFileSync(log, "utf8")
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line) as { name: string; variables: unknown });
	return { stdout, stderr, exitCode: proc.exitCode, requests };
}

test("ttt claim fetches a ticket missing from local data, stores it, and moves it to In Progress", async () => {
	const dir = makeRemoteWorkspace();

	const { stdout, exitCode, requests } = await runClaimRemote(dir, ["MP-7"]);

	assert.equal(exitCode, 0);
	assert.deepEqual(readStatuses(dir)["MP-7"], "in-progress");
	assert.equal(
		readStatuses(dir)["MP-1"],
		"pending",
		"existing tasks stay untouched",
	);
	assert.match(stdout, /Linear: MP-7 → In Progress/);
	const update = requests.find((r) => r.name === "updateIssue");
	assert.deepEqual(
		(update?.variables as { id?: string; input?: { stateId?: string } })?.input,
		{ stateId: "s-progress" },
	);
});

test("ttt claim --dry-run on a remote-only ticket stores nothing", async () => {
	const dir = makeRemoteWorkspace();

	const { stdout, exitCode } = await runClaimRemote(dir, ["MP-7", "--dry-run"]);

	assert.equal(exitCode, 0);
	assert.match(stdout, /MP-7/);
	assert.equal(readStatuses(dir)["MP-7"], undefined);
});

async function runClaimRemoteInState(
	dir: string,
	args: string[],
	state: string,
	assigneeId?: string,
) {
	process.env.MOCK_LINEAR_ISSUE_STATE = state;
	if (assigneeId) process.env.MOCK_LINEAR_ISSUE_ASSIGNEE = assigneeId;
	try {
		return await runClaimRemote(dir, args);
	} finally {
		delete process.env.MOCK_LINEAR_ISSUE_STATE;
		delete process.env.MOCK_LINEAR_ISSUE_ASSIGNEE;
	}
}

test("ttt claim skips a remote-only ticket that is already canceled", async () => {
	const dir = makeRemoteWorkspace();

	const { stdout, requests } = await runClaimRemoteInState(
		dir,
		["MP-7"],
		"s-canceled",
	);

	assert.match(stdout, /MP-7 已完成/);
	assert.equal(readStatuses(dir)["MP-7"], undefined);
	assert.equal(
		requests.some((r) => r.name === "updateIssue"),
		false,
		"a closed ticket must not be reopened",
	);
});

test("ttt claim refuses a remote-only ticket someone else already has in progress", async () => {
	for (const assignee of [undefined, "u-alice"]) {
		const dir = makeRemoteWorkspace();
		const { stderr, exitCode, requests } = await runClaimRemoteInState(
			dir,
			["MP-7"],
			"s-progress",
			assignee,
		);

		assert.equal(exitCode, EXIT_CODES.conflict, `assignee ${assignee}`);
		assert.match(stderr, /MP-7 is already In Progress at the source/);
		assert.equal(readStatuses(dir)["MP-7"], undefined);
		assert.equal(
			requests.some((r) => r.name === "updateIssue"),
			false,
		);
	}
});

test("ttt claim stores a remote-only ticket already in progress and assigned to me: a re-claim", async () => {
	const dir = makeRemoteWorkspace();

	const { stdout, stderr, exitCode, requests } = await runClaimRemoteInState(
		dir,
		["MP-7"],
		"s-progress",
		"u1",
	);

	assert.equal(exitCode, 0, stderr);
	assert.match(stdout, /MP-7 已在進行中/);
	assert.equal(readStatuses(dir)["MP-7"], "in-progress");
	assert.equal(
		requests.some((r) => r.name === "updateIssue"),
		false,
	);
});

test("ttt claim refuses a cached in-progress ticket the source has In Progress for someone else", async () => {
	// cycle.toon holds MP-1 in progress; the source has it assigned to Alice
	const ws = makeLinearWorkspace({
		"MP-1": { state: "s-progress", assigneeId: "u-alice" },
	});

	const r = await runCli(ws, "claim.ts", ["MP-1"]);

	assert.equal(r.exitCode, EXIT_CODES.conflict, r.stdout);
	assert.match(r.stderr, /MP-1 is already In Progress at the source/);
	assert.match(r.stderr, /alice@example\.com/);
	assert.equal(
		r.requests.some((q) => q.name === "updateIssue"),
		false,
	);
});

test("ttt claim re-claims a cached pending ticket the source has In Progress and assigned to me", async () => {
	// cycle.toon still shows MP-1 to do; the source has it In Progress for me
	const ws = makeLinearWorkspace({ "MP-1": { state: "s-todo" } });
	moveRemote(ws, "MP-1", "s-progress");
	const remote = JSON.parse(readFileSync(ws.statePath, "utf8"));
	remote.issues["MP-1"].assigneeId = "u1";
	writeFileSync(ws.statePath, JSON.stringify(remote));

	const r = await runCli(ws, "claim.ts", ["MP-1"]);

	assert.equal(r.exitCode, 0, r.stdout + r.stderr);
	assert.match(r.stdout, /MP-1 已在進行中/);
	assert.equal(readLocalStatuses(ws)["MP-1"], "in-progress");
	assert.equal(
		r.requests.some((q) => q.name === "updateIssue"),
		false,
	);
});

/** The workspace with no current_user: "all users" for a person's API key. */
function makeUnscopedWorkspace(): string {
	const dir = makeWorkspace();
	writeFileSync(
		path.join(dir, "local.toon"),
		encode({ team: "dev", status_source: "local" }),
	);
	return dir;
}

test("ttt claim as an OAuth app with no current_user fails and names LINEAR_TTT_USER", async () => {
	const dir = makeUnscopedWorkspace();

	const { stderr, exitCode } = await runClaim(dir, ["next"], {
		LINEAR_ACCESS_TOKEN: "oauth-token-value",
	});

	assert.equal(exitCode, EXIT_CODES.auth);
	assert.match(stderr, /LINEAR_TTT_USER/);
	assert.doesNotMatch(stderr, /oauth-token-value/);
	assert.deepEqual(readStatuses(dir), {
		"MP-1": "pending",
		"MP-2": "pending",
		"MP-3": "completed",
	});
});

test("ttt claim as an OAuth app takes the user from LINEAR_TTT_USER", async () => {
	const dir = makeUnscopedWorkspace();

	const { stdout, exitCode } = await runClaim(dir, ["next"], {
		LINEAR_ACCESS_TOKEN: "oauth-token-value",
		LINEAR_TTT_USER: "me",
	});

	assert.equal(exitCode, 0);
	assert.match(stdout, /Auto-selected: MP-2/);
});

test("ttt claim with an API key and no current_user still sees every user's tickets", async () => {
	const dir = makeUnscopedWorkspace();

	const { exitCode } = await runClaim(dir, ["next"], {
		LINEAR_API_KEY: "lin_api_test",
	});

	assert.equal(exitCode, 0);
});

test("ttt claim with two spellings of one ticket claims it once (B-F003)", async () => {
	const dir = makeWorkspace();

	const { stdout, stderr, exitCode } = await runClaim(dir, ["2", "MP-2"]);

	assert.equal(exitCode, 0, stderr);
	assert.equal(readStatuses(dir)["MP-2"], "in-progress");
	assert.equal(stdout.match(/Local: MP-2 → in-progress/g)?.length, 1);
});

test("ttt claim: a re-claim keeps the estimate another command wrote during its source lookup (A-F015)", async () => {
	// cycle.toon holds MP-1 in progress; the source has it In Progress for me
	const ws = makeLinearWorkspace({
		"MP-1": { state: "s-progress", assigneeId: "u1" },
	});
	// The claim reads MP-1 at the source; `ttt estimate` lands meanwhile
	const hold = holdAt(ws, "searchIssues");
	const claim = runCli(ws, "claim.ts", ["MP-1"], hold.env);
	await hold.reached();
	const estimate = await runCli(ws, "estimate.ts", ["MP-1", "5"]);
	assert.equal(estimate.exitCode, 0, estimate.stderr);
	hold.release();
	const r = await claim;

	assert.equal(r.exitCode, 0, r.stdout + r.stderr);
	assert.match(r.stdout, /MP-1 已在進行中/);
	const stored = decode(readFileSync(path.join(ws.dir, "cycle.toon"), "utf8"), {
		strict: false,
	}) as unknown as { tasks: (StoredTask & { estimate?: { hours: number } })[] };
	const mp1 = stored.tasks.find((t) => t.id === "MP-1");
	assert.equal(mp1?.localStatus, "in-progress");
	assert.equal(mp1?.estimate?.hours, 5, "the estimate written meanwhile");
});

test("ttt claim on Linear exits 1 when the re-read does not show In Progress, though the write answered success", async () => {
	const ws = makeLinearWorkspace({ "MP-1": { state: "s-todo" } });
	const r = await runCli(ws, "claim.ts", ["MP-1"], {
		MOCK_LINEAR_LOSE_UPDATE: "MP-1",
	});
	assert.equal(r.exitCode, EXIT_CODES.refused, r.stdout);
	assert.match(r.stderr, /MP-1 .*the source shows Todo after the write/);
	assert.equal(readLocalStatuses(ws)["MP-1"], "pending");
});

test("ttt claim on Trello exits 1 when the re-read does not show In Progress, though the move answered success", async () => {
	const ws = makeTrelloWorkspace({ abcdEFGH: { list: "list-todo" } });
	const r = await runCli(ws, "claim.ts", ["abcdEFGH"], {
		MOCK_TRELLO_LOSE_UPDATE: "abcdEFGH",
	});
	assert.equal(r.exitCode, EXIT_CODES.refused, r.stdout);
	assert.match(r.stderr, /the source shows Todo after the write/);
	assert.equal(readLocalStatuses(ws).abcdEFGH, "pending");
});

test("ttt claim without cycle.toon names ttt sync, not a Linear-only command", async () => {
	const ws = makeGitHubWorkspace(
		{ "3": {} },
		{ labels: { in_progress: "status: in progress" } },
	);
	rmSync(path.join(ws.dir, "cycle.toon"));
	const run = await runCli(ws, "claim.ts", ["SKALD-3"]);
	assert.equal(run.exitCode, EXIT_CODES.not_found);
	assert.match(run.stderr, /No cycle data found\. Run ttt sync first\./);
	assert.doesNotMatch(run.stderr, /sync-linear/);
});
