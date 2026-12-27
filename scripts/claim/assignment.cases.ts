import { test } from "bun:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { decode, encode } from "@toon-format/toon";
import { EXIT_CODES } from "../lib/machine/index.js";
import {
	type LinearWorkspace,
	makeLinearWorkspace,
	readLocalStatuses,
	runCli,
} from "../test-support/linear-workspace.js";
import { makeTrelloWorkspace } from "../test-support/trello-workspace.js";

const read = (ws: LinearWorkspace) =>
	JSON.parse(readFileSync(ws.statePath, "utf8"));
const cli = "../bin/cli.ts";
for (const source of ["linear", "trello"]) {
	const linear = source === "linear";
	const id = linear ? "MP-1" : "abcdEFGH";
	const setup = (assigned = false) =>
		linear
			? makeLinearWorkspace({
					[id]: { state: "s-todo", assigneeId: assigned ? "u1" : undefined },
				})
			: makeTrelloWorkspace({
					[id]: { list: "list-todo", idMembers: assigned ? ["m1"] : [] },
				});
	const owners = (ws: LinearWorkspace) =>
		linear
			? [read(ws).issues[id].assigneeId].filter(Boolean)
			: read(ws).cards[id].idMembers;
	const me = linear ? "u1" : "m1";
	const other = linear ? "u-alice" : "m2";
	for (const when of ["BEFORE", "AFTER"]) {
		test(`assignment: ${source} another owner ${when} the write is a conflict`, async () => {
			const ws = setup();
			const r = await runCli(ws, "claim.ts", [id], {
				[`MOCK_${source.toUpperCase()}_ASSIGN_${when}_WRITE`]: id,
			});
			assert.equal(r.exitCode, EXIT_CODES.conflict, r.stderr);
			assert.match(r.stderr, /alice|m2/i);
			assert.equal(readLocalStatuses(ws)[id], "pending");
			assert.deepEqual(owners(ws), [other]);
			const writes =
				readFileSync(ws.logPath, "utf8").match(/updateIssue|PUT/g) ?? [];
			assert.equal(writes.length, when === "BEFORE" ? 0 : 1);
		});
	}
	test(`assignment: ${source} give back only the assignment that a claim added, even after a re-claim`, async () => {
		for (const assigned of [false, true]) {
			const ws = setup(assigned);
			const first = await runCli(ws, cli, ["claim", id, "--json"]);
			assert.equal(first.exitCode, 0, first.stderr);
			const again = await runCli(ws, cli, ["claim", id, "--json"]);
			assert.equal(again.exitCode, 0, again.stderr);
			assert.equal(JSON.parse(again.stdout).data.reclaimed, true);
			assert.deepEqual(owners(ws), [me]);
			const release = await runCli(ws, cli, [
				"status",
				id,
				"--set",
				"todo",
				"--json",
			]);
			assert.equal(release.exitCode, 0, release.stderr);
			assert.deepEqual(owners(ws), assigned ? [me] : []);
			assert.equal(readLocalStatuses(ws)[id], "pending");
			if (linear)
				assert.equal(
					JSON.parse(release.stdout).data.ticket.assignee,
					assigned ? "me@example.com" : undefined,
				);
		}
	}, 30000);
	test(`assignment: ${source} release never removes another person's later assignment`, async () => {
		const ws = setup();
		assert.equal((await runCli(ws, "claim.ts", [id])).exitCode, 0);
		const state = read(ws);
		if (linear) state.issues[id].assigneeId = other;
		else state.cards[id].idMembers = [me, other];
		writeFileSync(ws.statePath, JSON.stringify(state));
		const release = await runCli(ws, "status.ts", [id, "--set", "todo"]);
		assert.equal(release.exitCode, 0, release.stderr);
		assert.deepEqual(owners(ws), [other]);
	});
}

test("assignment: a last-minute move blocks the write even without an assignee", async () => {
	const ws = makeLinearWorkspace({ "MP-1": { state: "s-todo" } });
	const r = await runCli(ws, "claim.ts", ["MP-1"], {
		MOCK_LINEAR_MOVE_BEFORE_WRITE: "MP-1",
	});
	assert.equal(r.exitCode, EXIT_CODES.conflict, r.stderr);
	assert.equal(
		r.requests.some((q) => q.name === "updateIssue"),
		false,
	);
});

test("assignment: a new owner during the full read also prevents the write", async () => {
	const ws = makeLinearWorkspace({ "MP-1": { state: "s-todo" } });
	const r = await runCli(ws, "claim.ts", ["MP-1"], {
		MOCK_LINEAR_ASSIGN_SECOND_READ: "MP-1",
	});
	assert.equal(r.exitCode, EXIT_CODES.conflict, r.stderr);
	assert.equal(
		r.requests.some((q) => q.name === "updateIssue"),
		false,
	);
	assert.equal(read(ws).issues["MP-1"].assigneeId, "u-alice");
});

test("assignment: use the latest full read when a planned assignment disappeared", async () => {
	const ws = makeLinearWorkspace({
		"MP-1": { state: "s-todo", assigneeId: "u-alice" },
	});
	const r = await runCli(ws, "claim.ts", ["MP-1"], {
		MOCK_LINEAR_UNASSIGN_SECOND_READ: "MP-1",
	});
	assert.equal(r.exitCode, 0, r.stderr);
	assert.equal(read(ws).issues["MP-1"].assigneeId, "u1");
	const writes = r.requests.map((q) => q.name);
	assert.equal(writes[writes.indexOf("updateIssue") - 1], "claimState");
});

test("assignment: one login on two machines reports re-claim without a second write or ownership of the assignment", async () => {
	const seed = { "MP-1": { state: "s-todo" } };
	const a = makeLinearWorkspace(seed);
	const b = makeLinearWorkspace(seed, { sameRemoteAs: a });
	const first = await runCli(a, cli, ["claim", "MP-1", "--json"]);
	assert.equal(first.exitCode, 0, first.stderr);
	assert.notEqual(JSON.parse(first.stdout).data.reclaimed, true);
	const second = await runCli(b, cli, ["claim", "MP-1", "--json"]);
	assert.equal(second.exitCode, 0, second.stderr);
	const { data } = JSON.parse(second.stdout);
	assert.equal(data.reclaimed, true);
	assert.deepEqual(data.alreadyInProgress, ["MP-1"]);
	assert.deepEqual(data.claimed, []);
	assert.equal(
		second.requests.some((q) => q.name === "updateIssue"),
		false,
	);
	const text = await runCli(b, "claim.ts", ["MP-1"]);
	assert.match(text.stdout, /MP-1.*already yours/i);
	const back = await runCli(b, "status.ts", ["MP-1", "--set", "todo"]);
	assert.equal(back.exitCode, 0, back.stderr);
	assert.match(back.stderr, /no .*record.*kept/i);
	assert.equal(read(a).issues["MP-1"].assigneeId, "u1");
}, 30000);

test("assignment: release survives sync, consumes its record and respects a new planned assignment", async () => {
	const ws = makeLinearWorkspace({ "MP-1": { state: "s-todo" } });
	for (const args of [
		["claim", "MP-1"],
		["sync", "MP-1"],
		["status", "MP-1", "--set", "pending"],
	]) {
		const run = await runCli(ws, cli, args);
		assert.equal(run.exitCode, 0, run.stderr);
	}
	const state = read(ws);
	assert.equal(state.issues["MP-1"].assigneeId, undefined);
	state.issues["MP-1"].assigneeId = "u1";
	writeFileSync(ws.statePath, JSON.stringify(state));
	for (const args of [
		["claim", "MP-1"],
		["status", "MP-1", "--set", "todo"],
	])
		assert.equal((await runCli(ws, cli, args)).exitCode, 0);
	assert.equal(read(ws).issues["MP-1"].assigneeId, "u1");
}, 30000);

test("assignment: a failed return leaves the record for a retry", async () => {
	const ws = makeLinearWorkspace({ "MP-1": { state: "s-todo" } });
	assert.equal((await runCli(ws, "claim.ts", ["MP-1"])).exitCode, 0);
	const args = ["MP-1", "--set", "todo"];
	assert.notEqual(
		(await runCli(ws, "status.ts", args, { MOCK_LINEAR_FAIL_UPDATE: "MP-1" }))
			.exitCode,
		0,
	);
	assert.equal(read(ws).issues["MP-1"].assigneeId, "u1");
	assert.equal((await runCli(ws, "status.ts", args)).exitCode, 0);
	assert.equal(read(ws).issues["MP-1"].assigneeId, undefined);
});

test("assignment: Trello explains how to reclaim an unassigned in-progress card", async () => {
	const ws = makeTrelloWorkspace({ abcdEFGH: { list: "list-progress" } });
	const r = await runCli(ws, "claim.ts", ["abcdEFGH"]);
	assert.equal(r.exitCode, EXIT_CODES.conflict);
	assert.match(r.stderr, /join the card abcdEFGH in Trello.*claim again/);
});

test("assignment: use the first configured user or the app actor's named person", async () => {
	for (const app of [true, false]) {
		const ws = makeLinearWorkspace(
			{ "MP-1": { state: "s-todo" } },
			{ localConfig: { current_user: app ? [] : ["alice", "me"] } },
		);
		const file = path.join(ws.dir, "config.toon");
		const config = decode(readFileSync(file, "utf8")) as {
			users: Record<string, unknown>;
		};
		config.users.alice = {
			id: "u-alice",
			email: "alice@example.com",
			displayName: "Alice",
		};
		writeFileSync(file, encode(config));
		const r = await runCli(
			ws,
			"claim.ts",
			["MP-1"],
			app
				? {
						LINEAR_API_KEY: "",
						LINEAR_ACCESS_TOKEN: "fake-token",
						LINEAR_TTT_USER: "alice",
					}
				: {},
		);
		assert.equal(r.exitCode, 0, r.stderr);
		assert.equal(read(ws).issues["MP-1"].assigneeId, "u-alice");
	}
});

test("assignment: claim help names automatic assignment and user id requirement", async () => {
	const r = await runCli(makeLinearWorkspace({}), "claim.ts", ["--help"]);
	assert.match(
		r.stdout,
		/unassigned Linear[\s\S]*Trello[\s\S]*source (user )?ID/i,
	);
});
