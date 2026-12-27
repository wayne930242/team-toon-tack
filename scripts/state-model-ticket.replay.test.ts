/**
 * Replays of the TicketStatus and CycleCache bug paths
 * (docs/state-models/ticket, docs/state-models/cache) against the real CLI
 * and the fake Linear. Each test asserts the broken rule in the reader's
 * words; it is red on main d313895 for the modeled reason. Each replay is
 * skipped until the fix named above it lands.
 */
import { test } from "bun:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { decode, encode } from "@toon-format/toon";
import {
	holdAt,
	makeLinearWorkspace,
	readLocalStatuses,
	readRemote,
	runCli,
} from "./test-support/linear-workspace.js";

function setLocalStatus(dir: string, id: string, localStatus: string) {
	const file = path.join(dir, "cycle.toon");
	const data = decode(readFileSync(file, "utf8"), { strict: false }) as {
		tasks: { id: string; localStatus: string }[];
	};
	for (const t of data.tasks) if (t.id === id) t.localStatus = localStatus;
	writeFileSync(file, encode(data));
}

function moveRemote(statePath: string, id: string, state: string) {
	const s = JSON.parse(readFileSync(statePath, "utf8"));
	s.issues[id].state = state;
	writeFileSync(statePath, JSON.stringify(s, null, 2));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// --- TicketStatus: ClaimExitMeansShared ------------------------------------

test("control: a claim the source accepts exits 0 with the ticket In Progress at the source", async () => {
	const ws = makeLinearWorkspace({ "MP-1": { state: "s-todo" } });
	const run = await runCli(ws, "claim.ts", ["MP-1"]);
	assert.equal(run.exitCode, 0);
	assert.equal(readRemote(ws)["MP-1"].status, "In Progress");
});

test("TicketStatus#1 ClaimExitMeansShared: a claim the source refuses must not exit 0", async () => {
	const ws = makeLinearWorkspace({ "MP-1": { state: "s-todo" } });
	const run = await runCli(ws, "claim.ts", ["MP-1"], {
		MOCK_LINEAR_FAIL_UPDATE: "MP-1",
	});
	// Rule: when `ttt claim` exits 0 in remote mode, the ticket is In Progress at the source
	assert.ok(
		run.exitCode !== 0 || readRemote(ws)["MP-1"].status === "In Progress",
		`claim exited ${run.exitCode}; source ${readRemote(ws)["MP-1"].status}; cache ${readLocalStatuses(ws)["MP-1"]}`,
	); // and a refused claim changes nothing here
	assert.equal(readLocalStatuses(ws)["MP-1"], "pending");
});

test("TicketStatus#1b ClaimExitMeansShared: an in-progress status name the source lacks must not claim silently", async () => {
	const ws = makeLinearWorkspace({ "MP-1": { state: "s-todo" } });
	const config = path.join(ws.dir, "config.toon");
	writeFileSync(
		config,
		readFileSync(config, "utf8").replace("In Progress", "Doing"),
	);
	const run = await runCli(ws, "claim.ts", ["MP-1"]);
	assert.ok(
		run.exitCode !== 0 || readRemote(ws)["MP-1"].status === "In Progress",
		`claim exited ${run.exitCode}; source ${readRemote(ws)["MP-1"].status}; cache ${readLocalStatuses(ws)["MP-1"]}; stdout: ${run.stdout.trim().split("\n").slice(0, 2).join(" | ")}`,
	);
	assert.equal(readLocalStatuses(ws)["MP-1"], "pending");
});

// --- TicketStatus: DoneExitMeansRecorded (status_source: local, Linear) -----

test("TicketStatus#3 DoneExitMeansRecorded: done in local mode on Linear records completion locally", async () => {
	const ws = makeLinearWorkspace(
		{ "MP-1": { state: "s-progress" } },
		{ localConfig: { status_source: "local" } },
	);
	const run = await runCli(ws, "done-job.ts", ["MP-1", "-m", "fixed"]);
	// Rule: when `ttt done` exits 0, the ticket is completed locally or at the source
	assert.ok(
		run.exitCode !== 0 ||
			readLocalStatuses(ws)["MP-1"] === "completed" ||
			readRemote(ws)["MP-1"].status === "Done",
		`done exited ${run.exitCode}; cache ${readLocalStatuses(ws)["MP-1"]}; source ${readRemote(ws)["MP-1"].status}`,
	);
});

// --- TicketStatus: LocalModeSyncReadOnly -------------------------------------

test("TicketStatus#5 LocalModeSyncReadOnly: plain sync in local mode writes nothing to the source", async () => {
	const ws = makeLinearWorkspace(
		{ "MP-1": { state: "s-progress" } },
		{ localConfig: { status_source: "local" } },
	);
	setLocalStatus(ws.dir, "MP-1", "completed");
	const run = await runCli(ws, "sync.ts", []);
	const writes = run.requests.filter((r) => r.name === "updateIssue");
	// Rule: with status_source local, `ttt sync` without --update changes nothing at the source
	assert.equal(
		writes.length,
		0,
		`plain sync sent ${writes.length} updateIssue; source now ${readRemote(ws)["MP-1"].status}`,
	);
});

// --- TicketStatus: UpdateReachesDoneTarget -------------------------------------

test("TicketStatus#4 UpdateReachesDoneTarget: sync --update moves a locally completed ticket where ttt done would (Done, simple mode)", async () => {
	const ws = makeLinearWorkspace(
		{ "MP-1": { state: "s-progress" } },
		{ localConfig: { status_source: "local" } },
	);
	setLocalStatus(ws.dir, "MP-1", "completed");
	const run = await runCli(ws, "sync.ts", ["--update"]);
	assert.equal(run.exitCode, 0);
	// Rule (proposed): a pushed local completion ends at the status remote-mode `ttt done` sets
	assert.equal(readRemote(ws)["MP-1"].status, "Done");
});

// --- TicketStatus: LocalModeKeepsUnpushed --------------------------------------

test("TicketStatus#7 LocalModeKeepsUnpushed: a plain sync keeps a local in-review that was never pushed", async () => {
	const ws = makeLinearWorkspace(
		{ "MP-1": { state: "s-progress" } },
		{ localConfig: { status_source: "local" } },
	);
	// What `ttt order review` records in local mode (recordLocalStatuses, statusName null)
	setLocalStatus(ws.dir, "MP-1", "in-review");
	const run = await runCli(ws, "sync.ts", []);
	assert.equal(run.exitCode, 0);
	// Rule: in local mode a pull never undoes a local status change that waits for --update
	assert.equal(readLocalStatuses(ws)["MP-1"], "in-review");
});

test("TicketStatus#7b LocalModeKeepsUnpushed: sync --update pushes a local in-review", async () => {
	const ws = makeLinearWorkspace(
		{ "MP-1": { state: "s-progress" } },
		{ localConfig: { status_source: "local" } },
	);
	setLocalStatus(ws.dir, "MP-1", "in-review");
	await runCli(ws, "sync.ts", ["--update"]);
	assert.equal(readRemote(ws)["MP-1"].status, "In Review");
});

// --- TicketStatus: a failed sync must not exit 0 --------------------------------

test("TicketStatus#9 SyncFailureExits: a sync that throws exits non-zero", async () => {
	const ws = makeLinearWorkspace({ "MP-1": { state: "s-progress" } });
	// The issue fetch fails. (Until B4 a plain sync pushed a local completion
	// to testing; this replay made the fake refuse that push.)
	const run = await runCli(ws, "sync.ts", [], {
		MOCK_LINEAR_FAIL_QUERY: "issues",
	});
	assert.match(run.stderr + run.stdout, /Refused by the fake: issues/);
	// Rule: a command that failed does not report success
	assert.notEqual(run.exitCode, 0);
});

// --- TicketStatus: OneCompletionComment (done retried after verification) -----

test("control: one ttt done -m leaves one completion comment", async () => {
	const ws = makeLinearWorkspace({ "MP-1": { state: "s-progress" } });
	const run = await runCli(ws, "done-job.ts", ["MP-1", "-m", "fixed"]);
	assert.equal(run.exitCode, 0);
	assert.equal(readRemote(ws)["MP-1"].comments.length, 1);
});

test(
	"TicketStatus#8 OneCompletionComment: done rerun after another actor moved the ticket comments again",
	{ timeout: 20000 },
	async () => {
		const ws = makeLinearWorkspace({ "MP-1": { state: "s-progress" } });
		// Pause the run at its read-back (syncSingleIssue -> searchIssues), after the
		// Done write and the comment
		const first = runCli(ws, "done-job.ts", ["MP-1", "-m", "fixed"], {
			MOCK_LINEAR_DELAY: "searchIssues=1500",
		});
		await sleep(1000);
		// Another actor (a Git automation) moves it back to In Progress
		moveRemote(ws.statePath, "MP-1", "s-progress");
		const r1 = await first;
		assert.notEqual(r1.exitCode, 0, "the verification reports the mismatch");
		// The agent reruns as told; the ticket is Done again
		moveRemote(ws.statePath, "MP-1", "s-progress");
		await runCli(ws, "done-job.ts", ["MP-1", "-m", "fixed"]);
		// Rule (proposed): a ticket carries one completion comment per completion
		assert.equal(readRemote(ws)["MP-1"].comments.length, 1);
	},
);

// --- CycleCache: NoLostLocalChange (two processes write cycle.toon) -----------

test("control: two claims one after the other both stay in cycle.toon", async () => {
	const ws = makeLinearWorkspace(
		{ "MP-1": { state: "s-todo" }, "MP-2": { state: "s-todo" } },
		{ localConfig: { status_source: "local" } },
	);
	await runCli(ws, "claim.ts", ["MP-1"]);
	await runCli(ws, "claim.ts", ["MP-2"]);
	assert.deepEqual(readLocalStatuses(ws), {
		"MP-1": "in-progress",
		"MP-2": "in-progress",
	});
});

test("CycleCache#1 NoLostLocalChange: two claims at once both stay in cycle.toon", async () => {
	const ws = makeLinearWorkspace({
		"MP-1": { state: "s-todo" },
		"MP-2": { state: "s-todo" },
	});
	// Process A reads cycle.toon, then waits on the source (workflowStates)
	const a = runCli(ws, "claim.ts", ["MP-1"], {
		MOCK_LINEAR_DELAY: "workflowStates=2000",
	});
	await sleep(800);
	// Process B claims MP-2 start to finish meanwhile
	const b = await runCli(ws, "claim.ts", ["MP-2"]);
	assert.equal(b.exitCode, 0);
	const ra = await a;
	assert.equal(ra.exitCode, 0);
	// Rule: a local status a command reported stays until a later command changes that ticket
	assert.deepEqual(readLocalStatuses(ws), {
		"MP-1": "in-progress",
		"MP-2": "in-progress",
	});
});

test("CycleCache#2 NoLostLocalChange: a sync running across a claim keeps the claim", async () => {
	const ws = makeLinearWorkspace(
		{ "MP-1": { state: "s-todo" } },
		{ localConfig: { status_source: "local" } },
	);
	// sync reads cycle.toon early (Phase 1), then is held on its issue fetch
	const s = runCli(ws, "sync.ts", [], { MOCK_LINEAR_DELAY: "issues=2000" });
	await sleep(1000);
	const c = await runCli(ws, "claim.ts", ["MP-1"]);
	assert.equal(c.exitCode, 0);
	const rs = await s;
	assert.equal(rs.exitCode, 0);
	assert.equal(readLocalStatuses(ws)["MP-1"], "in-progress");
});

test("CycleCache NoLostLocalChange: status --set keeps an estimate written while it moved the ticket at the source", async () => {
	const ws = makeLinearWorkspace({ "MP-1": { state: "s-todo" } });
	// status --set read cycle.toon; it is held on its write to the source
	const hold = holdAt(ws, "updateIssue");
	const set = runCli(ws, "status.ts", ["MP-1", "--set", "in_progress"], {
		...hold.env,
	});
	await hold.reached();
	const estimate = await runCli(ws, "estimate.ts", ["MP-1", "3"]);
	assert.equal(estimate.exitCode, 0, estimate.stderr);
	hold.release();
	const r = await set;
	assert.equal(r.exitCode, 0, r.stdout + r.stderr);

	const stored = decode(readFileSync(path.join(ws.dir, "cycle.toon"), "utf8"), {
		strict: false,
	}) as unknown as {
		tasks: { id: string; localStatus: string; estimate?: { hours: number } }[];
	};
	assert.equal(stored.tasks[0].localStatus, "in-progress");
	// Rule: no write puts back a stale copy of a ticket another command changed
	assert.equal(stored.tasks[0].estimate?.hours, 3);
});

// --- CycleCache: ExclusiveClaim (stale cache on a second machine) -------------

test("CycleCache#3 ExclusiveClaim: a second machine's stale cache cannot take another user's claim", async () => {
	const boxA = makeLinearWorkspace({ "MP-1": { state: "s-todo" } });
	const boxB = makeLinearWorkspace(
		{ "MP-1": { state: "s-todo" } },
		{ sameRemoteAs: boxA },
	);
	// Claims now assign the ticket. Two copies of the default user would
	// exercise a re-claim, not the model's two distinct claimers.
	const file = path.join(boxB.dir, "config.toon");
	const config = decode(readFileSync(file, "utf8")) as Record<string, unknown>;
	config.users = {
		me: { id: "u-alice", email: "alice@example.com", displayName: "Alice" },
	};
	writeFileSync(file, encode(config));
	const a = await runCli(boxA, "claim.ts", ["MP-1"]);
	assert.equal(a.exitCode, 0);
	const b = await runCli(boxB, "claim.ts", ["MP-1"]);
	assert.equal(b.exitCode, 8, b.stderr);
	assert.match(b.stderr, /assigned to me@example.com/);
	assert.equal(
		b.requests.some((r) => r.name === "updateIssue"),
		false,
	);
	assert.equal(readLocalStatuses(boxB)["MP-1"], "pending");

	const again = await runCli(boxA, "claim.ts", ["MP-1"]);
	assert.equal(again.exitCode, 0, again.stderr);
	assert.equal(
		again.requests.some((r) => r.name === "updateIssue"),
		false,
	);
});

test("TicketStatus#3b DoneExitMeansRecorded: done after a local-mode claim turns the ticket back to pending", async () => {
	const ws = makeLinearWorkspace(
		{ "MP-1": { state: "s-todo" } },
		{ localConfig: { status_source: "local" } },
	);
	const claim = await runCli(ws, "claim.ts", ["MP-1"]);
	assert.equal(claim.exitCode, 0);
	const run = await runCli(ws, "done-job.ts", ["MP-1", "-m", "fixed"]);
	assert.ok(
		run.exitCode !== 0 || readLocalStatuses(ws)["MP-1"] === "completed",
		`done exited ${run.exitCode}; cache ${readLocalStatuses(ws)["MP-1"]}; source ${readRemote(ws)["MP-1"].status}`,
	);
});

test("TicketStatus#1c ClaimExitMeansShared: status --set completed the source refuses must not exit 0", async () => {
	const ws = makeLinearWorkspace({ "MP-1": { state: "s-progress" } });
	const run = await runCli(ws, "status.ts", ["MP-1", "--set", "completed"], {
		MOCK_LINEAR_FAIL_UPDATE: "MP-1",
	});
	assert.ok(
		run.exitCode !== 0 || readRemote(ws)["MP-1"].status === "Done",
		`status exited ${run.exitCode}; source ${readRemote(ws)["MP-1"].status}; cache ${readLocalStatuses(ws)["MP-1"]}`,
	);
	assert.equal(readLocalStatuses(ws)["MP-1"], "in-progress");
});

test("static: status --set +1 on an in-review ticket moves it forward, not to pending", async () => {
	const ws = makeLinearWorkspace(
		{ "MP-1": { state: "s-review" } },
		{ localConfig: { status_source: "local" } },
	);
	await runCli(ws, "status.ts", ["MP-1", "--set", "+1"]);
	assert.notEqual(readLocalStatuses(ws)["MP-1"], "pending");
});

test("control: a full sync keeps an in-progress ticket that stays In Progress", async () => {
	const ws = makeLinearWorkspace({ "MP-1": { state: "s-todo" } });
	await runCli(ws, "claim.ts", ["MP-1"]);
	const run = await runCli(ws, "sync.ts", []);
	assert.equal(run.exitCode, 0);
	assert.equal(readLocalStatuses(ws)["MP-1"], "in-progress");
});

test("CycleCache#4 SyncKeepsLocalWork: a sync keeps an in-progress ticket that went to review at the source", async () => {
	const ws = makeLinearWorkspace({ "MP-1": { state: "s-todo" } });
	await runCli(ws, "claim.ts", ["MP-1"]);
	// Someone sends it to review, outside the default Todo/In Progress filter
	moveRemote(ws.statePath, "MP-1", "s-review");
	const run = await runCli(ws, "sync.ts", []);
	assert.equal(run.exitCode, 0);
	// Rule (proposed): a full sync does not drop a ticket in progress here while it is open at the source
	assert.ok("MP-1" in readLocalStatuses(ws), "MP-1 is gone from cycle.toon");
});
