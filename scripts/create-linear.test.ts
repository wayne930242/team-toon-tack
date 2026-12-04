import { test } from "bun:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
	makeLinearWorkspace,
	readRemote,
	runCli,
} from "./test-support/linear-workspace.js";

const args = [
	"create",
	"--no-interactive",
	"-s",
	"In Progress",
	"-a",
	"me",
	"-t",
	"Reader's notes",
	"--json",
];

test("Linear create: returns and caches the ticket from a single mutation with the requested state and assignee", async () => {
	const ws = makeLinearWorkspace({});
	const r = await runCli(ws, "../bin/cli.ts", args);
	assert.equal(r.exitCode, 0, r.stderr);
	assert.equal(JSON.parse(r.stdout).data.ticket.id, "ENG-1");
	assert.match(readFileSync(path.join(ws.dir, "cycle.toon"), "utf8"), /ENG-1/);
	const writes = r.requests.filter(
		(req) => req.name === "createIssue" || req.name === "updateIssue",
	);
	assert.equal(writes.length, 1);
	assert.deepEqual(writes[0].variables.input, {
		id: (writes[0].variables.input as { id: string }).id,
		teamId: "team-dev",
		title: "Reader's notes",
		stateId: "s-progress",
		assigneeId: "u1",
	});
});

for (const step of ["issue", "issue_comments", "local cache"]) {
	test(`Linear create: a failed ${step} after the mutation identifies the created ticket`, async () => {
		const ws = makeLinearWorkspace({});
		const cache = path.join(ws.dir, "cycle.toon");
		if (step === "local cache")
			writeFileSync(cache, "cycleId: c1\ntasks: invalid\n");
		const before = readFileSync(cache, "utf8");
		const r = await runCli(
			ws,
			"../bin/cli.ts",
			args,
			step === "local cache" ? {} : { MOCK_LINEAR_HTTP_FAIL: `${step}:503` },
		);
		assert.notEqual(r.exitCode, 0);
		assert.equal(readRemote(ws)["ENG-1"].status, "In Progress");
		assert.equal(
			r.requests.filter((req) => req.name === "createIssue").length,
			1,
		);
		const { error } = JSON.parse(r.stdout);
		assert.match(error.message, /created ENG-1/i);
		assert.doesNotMatch(
			error.message + r.stderr,
			/Failed to create|Issue not created:/i,
		);
		assert.equal(error.details.id, "ENG-1");
		assert.equal(error.details.cached, false);
		assert.match(error.message, /ttt sync ENG-1/);
		assert.equal(readFileSync(cache, "utf8"), before);
	});
}

test("Linear create: a lost mutation acknowledgement warns against replaying the write and gives a title search", async () => {
	const ws = makeLinearWorkspace({});
	const r = await runCli(ws, "../bin/cli.ts", args, {
		MOCK_LINEAR_LOSE_CREATE_RESPONSE: "Reader's notes",
	});
	assert.notEqual(r.exitCode, 0);
	assert.equal(readRemote(ws)["ENG-1"].status, "In Progress");
	assert.equal(
		r.requests.filter((req) => req.name === "createIssue").length,
		1,
	);
	const { error } = JSON.parse(r.stdout);
	assert.match(error.message, /may have been created/i);
	assert.match(error.message, /ttt show --remote --query /);
	assert.doesNotMatch(
		error.message + r.stderr,
		/Failed to create|Issue not created:/i,
	);
});

test("Linear create: a definitive refusal never claims the ticket was created", async () => {
	const ws = makeLinearWorkspace({});
	const r = await runCli(ws, "../bin/cli.ts", args, {
		MOCK_LINEAR_FAIL_CREATE: "Reader's notes",
	});
	assert.notEqual(r.exitCode, 0);
	assert.deepEqual(readRemote(ws), {});
	const { error } = JSON.parse(r.stdout);
	assert.equal(error.code, "refused");
	assert.match(error.message, /^Issue not created: .*Refused/i);
	assert.match(r.stderr, /Issue not created:/);
	assert.doesNotMatch(error.message, /may have been created/i);
});

test("create: local validation reports that no issue was created", async () => {
	const ws = makeLinearWorkspace({});
	for (const tail of [["-p", "7"], ["-s", "impossible"], ["--unknown"]]) {
		const r = await runCli(ws, "../bin/cli.ts", [...args, ...tail]);
		assert.notEqual(r.exitCode, 0);
		assert.match(JSON.parse(r.stdout).error.message, /^Issue not created: .+/);
		assert.equal(
			r.requests.some((req) => req.name === "createIssue"),
			false,
		);
	}
});
