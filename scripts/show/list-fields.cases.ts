import { test } from "bun:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { makeGitLabWorkspace } from "../test-support/gitlab-workspace.js";
import {
	makeLinearWorkspace,
	runCli,
} from "../test-support/linear-workspace.js";
import {
	makeLocalWorkspace,
	runLocal,
	workStore,
} from "../test-support/local-workspace.js";
import { makeTrelloWorkspace } from "../test-support/trello-workspace.js";

const rows = (count: number) =>
	Object.fromEntries(
		Array.from({ length: count }, (_, i) => [
			`MP-${i + 1}`,
			{
				state: "s-todo",
				priority: i % 2 ? 1 : 2,
				dueDate: i === count - 1 ? "2026-12-01" : "2026-12-31",
				assigneeId: i === 0 ? "u-alice" : undefined,
			},
		]),
	);
const list = [
	"show",
	"--remote",
	"--any-cycle",
	"--user",
	"any",
	"--status",
	"Todo",
	"--priority",
	"urgent,high",
	"--json",
];

test("show: one Linear list request per 100 tickets, including the earliest urgent ticket on page three", async () => {
	const ws = makeLinearWorkspace(
		{ ...rows(250), "MP-251": { state: "s-todo" } },
		{ localIds: [] },
	);
	const run = await runCli(ws, "../bin/cli.ts", list);
	assert.equal(run.exitCode, 0, run.stderr);
	const { data } = JSON.parse(run.stdout);
	assert.equal(data.count, 250);
	assert.equal(data.truncated, false);
	assert.equal(data.tickets[0].assignee, "alice@example.com");
	const ordered = data.tickets.sort(
		(
			a: { priority: number; dueDate: string },
			b: { priority: number; dueDate: string },
		) => a.priority - b.priority || a.dueDate.localeCompare(b.dueDate),
	);
	assert.equal(ordered[0].id, "MP-250");
	assert.equal(ordered[0].createdAt, "2026-10-01T00:00:00.000Z");
	assert.deepEqual(
		run.requests.map((q) => q.name),
		["workflowStates", "issues", "issues", "issues"],
	);
	assert.deepEqual(
		run.requests.slice(1).map((q) => [q.variables.first, q.variables.after]),
		[
			[100, undefined],
			[100, "100"],
			[100, "200"],
		],
	);
	assert.deepEqual(run.requests[1].variables.filter, {
		team: { id: { eq: "team-dev" } },
		state: { name: { in: ["Todo"] } },
		priority: { in: [1, 2] },
	});
});

test("show: numeric priorities, multiple statuses, children and only incoming open blockers", async () => {
	const ws = makeLinearWorkspace({
		...rows(2),
		"MP-3": { state: "s-progress", parent: "MP-2" },
		"MP-4": { state: "s-done", parent: "MP-2" },
		"MP-5": { state: "s-canceled" },
	});
	const remote = JSON.parse(readFileSync(ws.statePath, "utf8"));
	remote.issues["MP-2"].parent = "MP-1";
	remote.relations = [1, 3, 4, 5].map((n) => ({
		type: n === 1 ? "related" : "blocks",
		issueId: `uuid-MP-${n}`,
		relatedIssueId: "uuid-MP-2",
	}));
	writeFileSync(ws.statePath, JSON.stringify(remote));
	const run = await runCli(ws, "../bin/cli.ts", [
		"show",
		"--remote",
		"--user",
		"unassigned",
		"--status",
		"Todo,In Progress",
		"--priority",
		"1,2",
		"--json",
	]);
	assert.equal(run.exitCode, 0, run.stderr);
	const { data } = JSON.parse(run.stdout);
	assert.equal(data.count, 1);
	assert.equal(data.tickets[0].parentIssueId, "MP-1");
	assert.deepEqual(data.tickets[0].children, [
		{ id: "MP-3", status: "In Progress", statusType: "started" },
		{ id: "MP-4", status: "Done", statusType: "completed" },
	]);
	assert.deepEqual(data.tickets[0].blockers, ["MP-3"]);
	assert.deepEqual(run.requests[1].variables.filter, {
		team: { id: { eq: "team-dev" } },
		state: { name: { in: ["Todo", "In Progress"] } },
		priority: { in: [1, 2] },
		assignee: { null: true },
	});
});

test("show: a Linear duplicate blocks nothing", async () => {
	const ws = makeLinearWorkspace({
		"MP-1": { state: "s-todo", priority: 1 },
		"MP-2": { state: "s-duplicate" },
		"MP-3": { state: "s-todo" },
	});
	const remote = JSON.parse(readFileSync(ws.statePath, "utf8"));
	remote.relations = [2, 3].map((n) => ({
		type: "blocks",
		issueId: `uuid-MP-${n}`,
		relatedIssueId: "uuid-MP-1",
	}));
	writeFileSync(ws.statePath, JSON.stringify(remote));
	const run = await runCli(ws, "../bin/cli.ts", list);
	assert.equal(run.exitCode, 0, run.stderr);
	const { tickets } = JSON.parse(run.stdout).data;
	const one = tickets.find((t: { id: string }) => t.id === "MP-1");
	assert.deepEqual(one.blockers, ["MP-3"]);
});

test("show: an empty result names the default scope; any lifts it", async () => {
	const ws = makeLinearWorkspace({
		"MP-1": { state: "s-todo", assigneeId: "u-alice" },
	});
	const mine = await runCli(ws, "show.ts", ["--remote"]);
	assert.match(
		mine.stdout,
		/0 found, assigned to me@example.com only \(--user any for all\)/,
	);
	const all = await runCli(ws, "show.ts", ["--remote", "--user", "any"]);
	assert.match(all.stdout, /1 found, any assignee/);
	assert.match(all.stdout, /MP-1/);
	const alice = await runCli(ws, "show.ts", ["--remote", "--user", "Alice"]);
	assert.deepEqual(alice.requests[0].variables.filter, {
		team: { id: { eq: "team-dev" } },
		state: { name: { in: ["Todo", "In Progress"] } },
		assignee: { email: { containsIgnoreCase: "alice" } },
	});
});

test("show: bad priority is usage, never an empty success", async () => {
	const ws = makeLinearWorkspace({});
	for (const value of ["urgent,nope", "2junk", "5", "1,", ""]) {
		const run = await runCli(ws, "../bin/cli.ts", [
			"show",
			"--remote",
			"--priority",
			value,
			"--json",
		]);
		assert.equal(run.exitCode, 2, value);
		assert.match(
			JSON.parse(run.stdout).error.message,
			/none.*urgent.*high.*medium.*low/i,
		);
		assert.equal(run.requests.length, 0);
	}
});

test("show: the Linear limit warns and flags missing tickets in JSON", async () => {
	const ws = makeLinearWorkspace(rows(501), { localIds: [] });
	const run = await runCli(ws, "../bin/cli.ts", list);
	assert.equal(run.exitCode, 0, run.stderr);
	const { data } = JSON.parse(run.stdout);
	assert.equal(data.count, 500);
	assert.equal(data.truncated, true);
	assert.match(run.stderr, /truncated.*500/i);
});

test("show: wide child lists are filled together, never mistaken for a complete first page", async () => {
	const children = Object.fromEntries(
		Array.from({ length: 24 }, (_, i) => [
			`QA-${i}`,
			{
				state: i === 23 ? "s-progress" : "s-done",
				parent: i < 12 ? "MP-1" : "MP-2",
			},
		]),
	);
	const ws = makeLinearWorkspace({ ...rows(2), ...children }, { localIds: [] });
	const run = await runCli(ws, "../bin/cli.ts", list);
	assert.equal(run.exitCode, 0, run.stderr);
	const { data } = JSON.parse(run.stdout);
	assert.deepEqual(
		run.requests.map((q) => q.name),
		["workflowStates", "issues", "listRelations"],
	);
	assert.equal(data.truncated, false);
	assert.equal(data.tickets[0].children.length, 12);
	assert.equal(data.tickets[1].children[11].statusType, "started");
});

test("show: a ticket beyond the nested window also marks the list incomplete", async () => {
	const children = Object.fromEntries(
		Array.from({ length: 251 }, (_, i) => [
			`QA-${i}`,
			{ state: "s-done", parent: "MP-1" },
		]),
	);
	const ws = makeLinearWorkspace({ ...rows(1), ...children }, { localIds: [] });
	const run = await runCli(ws, "../bin/cli.ts", list);
	assert.equal(run.exitCode, 0, run.stderr);
	const { data } = JSON.parse(run.stdout);
	assert.equal(data.count, 1);
	assert.equal(data.tickets[0].children.length, 250);
	assert.equal(data.truncated, true);
	assert.match(run.stderr, /truncated.*250/);
});

test("show: a local board derives children and blockers from the whole board before filtering", async () => {
	const ws = await makeLocalWorkspace();
	const store = workStore(ws);
	const blocker = store.create("ttt", {
		local: { state: "open", title: "Blocker" },
	});
	const parent = store.create("ttt", {
		local: {
			state: "open",
			title: "Parent",
			priority: "urgent",
			waits: [`item:${blocker.uid}`],
		},
	});
	const child = store.create("ttt", {
		local: { state: "open", title: "Child" },
		ext: { ttt: { parent: parent.uid } },
	});
	const run = await runLocal(ws, "../bin/cli.ts", list);
	assert.equal(run.exitCode, 0, run.stderr);
	const { data } = JSON.parse(run.stdout);
	assert.equal(data.count, 1);
	assert.deepEqual(data.tickets[0].children, [
		{ id: child.alias, status: "Todo", statusType: "unstarted" },
	]);
	assert.deepEqual(data.tickets[0].blockers, [blocker.alias]);
	assert.ok(data.tickets[0].createdAt);
	assert.equal(data.tickets[0].dueDate, undefined);
});

test("list repair: warn about a miss among several status names, not a lone miss", async () => {
	const ws = makeLinearWorkspace(rows(2));
	for (const arg of ["Todo,Typo", "Typo", "Typo,Wrong"]) {
		const r = await runCli(ws, "../bin/cli.ts", [
			"show",
			"--remote",
			"--user",
			"any",
			"--status",
			arg,
			"--json",
		]);
		assert.equal(r.exitCode, 0, r.stderr);
		assert.equal(
			JSON.parse(r.stdout).data.count,
			arg.startsWith("Todo") ? 2 : 0,
		);
		if (arg.includes(",")) assert.match(r.stderr, /Typo/);
		else assert.doesNotMatch(r.stderr, /Typo/);
		if (arg.includes("Wrong")) assert.match(r.stderr, /Wrong/);
	}
});

test("list repair: text search sends every status and reports a cut", async () => {
	const ws = makeLinearWorkspace(rows(501), { localIds: [] });
	const r = await runCli(ws, "../bin/cli.ts", [
		"show",
		"--remote",
		"--query",
		"Task",
		"--status",
		"Todo,In Progress",
		"--json",
	]);
	assert.equal(r.exitCode, 0, r.stderr);
	const { data } = JSON.parse(r.stdout);
	assert.equal(data.count, 500);
	assert.equal(data.truncated, true);
	assert.match(r.stderr, /truncated.*500/i);
	assert.deepEqual(
		(r.requests.at(-1)?.variables.filter as { state: unknown }).state,
		{
			or: [
				{ name: { containsIgnoreCase: "Todo" } },
				{ name: { containsIgnoreCase: "In Progress" } },
			],
		},
	);
});

test("list repair: a 21st label is not lost to the first page", async () => {
	const ws = makeLinearWorkspace(rows(1));
	const state = JSON.parse(readFileSync(ws.statePath, "utf8"));
	const labels = Array.from({ length: 21 }, (_, i) => ({
		id: `l-${i}`,
		name: `Label ${i}`,
	}));
	state.labels = labels;
	state.issues["MP-1"].labelIds = labels.map((l) => l.id);
	writeFileSync(ws.statePath, JSON.stringify(state));
	const r = await runCli(ws, "../bin/cli.ts", list);
	assert.equal(r.exitCode, 0, r.stderr);
	assert.deepEqual(
		JSON.parse(r.stdout).data.tickets[0].labels,
		labels.map((l) => l.name),
	);
});

test("list repair: Trello member ids count even without an email; GitLab supplies due dates", async () => {
	const ws = makeTrelloWorkspace({
		abcdEFGH: { list: "list-todo" },
		otherXYZ: { list: "list-todo", idMembers: ["m2"] },
	});
	const r = await runCli(ws, "../bin/cli.ts", [
		"show",
		"--remote",
		"--user",
		"unassigned",
		"--json",
	]);
	assert.equal(r.exitCode, 0, r.stderr);
	assert.deepEqual(
		JSON.parse(r.stdout).data.tickets.map((t: { id: string }) => t.id),
		["abcdEFGH"],
	);
	const gl = makeGitLabWorkspace({ 3: { dueDate: "2027-01-03" } });
	const g = await runCli(gl, "../bin/cli.ts", [
		"show",
		"--remote",
		"--user",
		"any",
		"--json",
	]);
	assert.equal(g.exitCode, 0, g.stderr);
	assert.equal(JSON.parse(g.stdout).data.tickets[0].dueDate, "2027-01-03");
});

test("list repair: a local wait outside the board is not a known empty blocker list", async () => {
	const ws = await makeLocalWorkspace();
	workStore(ws).create("ttt", {
		local: {
			state: "open",
			title: "Parent",
			priority: "urgent",
			waits: ["item:p_abcdefghij"],
		},
	});
	const r = await runLocal(ws, "../bin/cli.ts", list);
	assert.equal(r.exitCode, 0, r.stderr);
	assert.equal(JSON.parse(r.stdout).data.tickets[0].blockers, undefined);
}, 30000);

test("show: Trello supplies a due date but no invented child or blocker lists", async () => {
	const due = "2026-11-01T00:00:00.000Z";
	const ws = makeTrelloWorkspace({ abcdEFGH: { list: "list-todo", due } });
	const run = await runCli(ws, "../bin/cli.ts", [
		"show",
		"--remote",
		"--user",
		"any",
		"--priority",
		"none,low",
		"--json",
	]);
	assert.equal(run.exitCode, 0, run.stderr);
	const { tickets } = JSON.parse(run.stdout).data;
	assert.equal(tickets[0].dueDate, due);
	assert.equal(tickets[0].children, undefined);
	assert.equal(tickets[0].blockers, undefined);
});
