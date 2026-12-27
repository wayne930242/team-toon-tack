/**
 * Pins of `ttt sync` on Linear and Trello against the fake sources: what it
 * asks the source for, what it writes to the source, and what cycle.toon
 * holds afterwards.
 */
import { test } from "bun:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { decode, encode } from "@toon-format/toon";
import { EXIT_CODES } from "./lib/machine/index.js";
import {
	holdAt,
	type LinearWorkspace,
	makeLinearWorkspace,
	moveRemote,
	readLocalStatuses,
	readRemote,
	runCli,
} from "./test-support/linear-workspace.js";
import { workStore } from "./test-support/local-workspace.js";
import {
	makeTrelloWorkspace,
	readBoard,
} from "./test-support/trello-workspace.js";
import type { CycleData } from "./utils.js";

function readCycle(ws: LinearWorkspace): CycleData {
	return decode(readFileSync(path.join(ws.dir, "cycle.toon"), "utf8"), {
		strict: false,
	}) as unknown as CycleData;
}

function editCycle(ws: LinearWorkspace, edit: (data: CycleData) => void) {
	const data = readCycle(ws);
	edit(data);
	writeFileSync(path.join(ws.dir, "cycle.toon"), encode(data));
}

function editLocal(ws: LinearWorkspace, fields: Record<string, unknown>) {
	const file = path.join(ws.dir, "local.toon");
	const local = decode(readFileSync(file, "utf8"), { strict: false });
	writeFileSync(file, encode({ ...(local as object), ...fields }));
}

const issuesFilter = (run: {
	requests: { name: string; variables: Record<string, unknown> }[];
}) => run.requests.find((r) => r.name === "issues")?.variables.filter;

const FOUR = {
	"MP-1": { state: "s-todo" },
	"MP-2": { state: "s-progress" },
	"MP-3": { state: "s-review" },
	"MP-4": { state: "s-done" },
};

// --- Linear ---------------------------------------------------------------

test("sync (Linear): a full sync keeps Todo and In Progress tickets with their local fields", async () => {
	const ws = makeLinearWorkspace(FOUR, { localIds: ["MP-1", "MP-2"] });
	editCycle(ws, (d) => {
		d.tasks[1].estimate = { hours: 3, updatedAt: "2026-11-01T00:00:00.000Z" };
		d.tasks[1].branch = "feat/mp-2";
	});
	const run = await runCli(ws, "sync.ts", []);
	assert.equal(run.exitCode, 0, run.stderr);
	assert.match(run.stdout, /✅ Synced 2 tasks for No Cycle\./);
	assert.deepEqual(issuesFilter(run), {
		team: { id: { eq: "team-dev" } },
		state: { name: { in: ["Todo", "In Progress"] } },
		assignee: { email: { in: ["me@example.com"] } },
	});
	const data = readCycle(ws);
	assert.equal(data.cycleId, "team:team-dev");
	assert.equal(data.cycleName, "No Cycle");
	assert.deepEqual(readLocalStatuses(ws), {
		"MP-1": "pending",
		"MP-2": "in-progress",
	});
	const mp2 = data.tasks.find((t) => t.id === "MP-2");
	assert.equal(mp2?.estimate?.hours, 3);
	assert.equal(mp2?.branch, "feat/mp-2");
	assert.equal(mp2?.status, "In Progress");
	assert.equal(run.requests.filter((r) => r.name === "updateIssue").length, 0);
});

test("sync (Linear): batches detail reads, keeps content and reports progress on stderr", async () => {
	const issues = Object.fromEntries(
		Array.from({ length: 23 }, (_, i) => [
			`MP-${i + 1}`,
			{
				state: "s-todo",
				assigneeId: "u1",
				comments: ["A note"],
				...(i ? { parent: "MP-1" } : {}),
			},
		]),
	);
	const ws = makeLinearWorkspace(issues, { localIds: [] });
	const run = await runCli(ws, "sync.ts", []);
	assert.equal(run.exitCode, 0, run.stderr);
	const tasks = readCycle(ws).tasks;
	assert.equal(tasks.length, 23);
	const child = tasks.find((t) => t.id === "MP-23");
	assert.equal(child?.comments?.[0]?.body, "A note");
	assert.equal(child?.assignee, "me@example.com");
	assert.equal(child?.parentIssueId, "MP-1");
	assert.ok(
		run.requests.length < 12,
		`23 tickets took ${run.requests.length} requests`,
	);
	assert.match(run.stderr, /Fetching latest cycle/);
	assert.match(run.stderr, /23\/23/);
});

test("sync (Linear): --all drops the state filter and maps every status", async () => {
	const ws = makeLinearWorkspace(
		{ ...FOUR, "MP-5": { state: "s-released" } },
		{ localIds: [] },
	);
	const run = await runCli(ws, "sync.ts", ["--all"]);
	assert.equal(run.exitCode, 0, run.stderr);
	const filter = issuesFilter(run) as Record<string, unknown>;
	assert.equal(filter.state, undefined);
	assert.deepEqual(readLocalStatuses(ws), {
		"MP-1": "pending",
		"MP-2": "in-progress",
		"MP-3": "in-review",
		"MP-4": "completed",
		// Another status of type completed, on a ticket new to the cache
		"MP-5": "completed",
	});
});

test("sync (Linear): label and team-wide filters reach the issue query", async () => {
	const ws = makeLinearWorkspace(FOUR, { localIds: [] });
	editLocal(ws, { labels: ["Bug", "Ops"], current_user: [] });
	const run = await runCli(ws, "sync.ts", []);
	assert.equal(run.exitCode, 0, run.stderr);
	assert.deepEqual(issuesFilter(run), {
		team: { id: { eq: "team-dev" } },
		state: { name: { in: ["Todo", "In Progress"] } },
		labels: { name: { in: ["Bug", "Ops"] } },
	});
});

test("sync (Linear): a team with an active cycle filters by it and records it", async () => {
	const ws = makeLinearWorkspace(FOUR, { localIds: [] });
	const run = await runCli(ws, "sync.ts", [], { MOCK_LINEAR_CYCLE: "7" });
	assert.equal(run.exitCode, 0, run.stderr);
	const filter = issuesFilter(run) as Record<string, unknown>;
	assert.deepEqual(filter.cycle, { id: { eq: "cycle-7" } });
	const data = readCycle(ws);
	assert.equal(data.cycleId, "cycle-7");
	assert.equal(data.cycleName, "Cycle 7");
	const config = readFileSync(path.join(ws.dir, "config.toon"), "utf8");
	assert.match(config, /current_cycle:/);
	assert.match(config, /start_date: 2026-11-23/);
});

test("sync (Linear): a single ticket outside the filter merges into cycle.toon", async () => {
	const ws = makeLinearWorkspace(FOUR, { localIds: ["MP-1", "MP-2"] });
	editCycle(ws, (d) => {
		d.tasks[0].localStatus = "in-progress"; // a local claim not yet pushed
	});
	const run = await runCli(ws, "sync.ts", ["MP-3"]);
	assert.equal(run.exitCode, 0, run.stderr);
	assert.match(run.stdout, /✅ Synced issue MP-3\./);
	assert.equal(run.requests.filter((r) => r.name === "issues").length, 0);
	assert.deepEqual(readLocalStatuses(ws), {
		"MP-1": "in-progress",
		"MP-2": "in-progress",
		"MP-3": "in-review",
	});
});

test("sync (Linear): an unknown single ticket exits 1 and leaves cycle.toon", async () => {
	const ws = makeLinearWorkspace(FOUR, { localIds: ["MP-1"] });
	const before = readFileSync(path.join(ws.dir, "cycle.toon"), "utf8");
	const run = await runCli(ws, "sync.ts", ["MP-99"]);
	assert.equal(run.exitCode, EXIT_CODES.not_found);
	assert.match(run.stderr, /Issue MP-99 not found\./);
	assert.equal(readFileSync(path.join(ws.dir, "cycle.toon"), "utf8"), before);
});

test("sync (Linear): --update pushes a local claim to In Progress and a local completion to Done", async () => {
	const ws = makeLinearWorkspace(
		{ "MP-1": { state: "s-todo" }, "MP-2": { state: "s-progress" } },
		{ localConfig: { status_source: "local" } },
	);
	editCycle(ws, (d) => {
		d.tasks[0].localStatus = "in-progress";
		d.tasks[1].localStatus = "completed";
	});
	const run = await runCli(ws, "sync.ts", ["--update"]);
	assert.equal(run.exitCode, 0, run.stderr);
	assert.match(run.stdout, /Pushed 2 status updates to Linear\./);
	assert.deepEqual(
		[readRemote(ws)["MP-1"].status, readRemote(ws)["MP-2"].status],
		["In Progress", "Done"],
	);
	// MP-2 left the Todo/In Progress filter with the push
	assert.deepEqual(readLocalStatuses(ws), { "MP-1": "in-progress" });
});

test("sync (Linear): F006 a malformed ticket id exits 2 before any write, never a bulk sync", async () => {
	const ws = makeLinearWorkspace(
		{ "MP-1": { state: "s-todo" }, "MP-2": { state: "s-progress" } },
		{ localConfig: { status_source: "local" } },
	);
	editCycle(ws, (d) => {
		d.tasks[0].localStatus = "in-progress";
		d.tasks[1].localStatus = "completed";
	});
	const before = readFileSync(path.join(ws.dir, "cycle.toon"), "utf8");
	for (const args of [
		["MP_1", "--update"],
		["--update", "not an id"],
		["MP-1", "MP-2", "--update"],
	]) {
		const run = await runCli(ws, "sync.ts", args);
		assert.equal(run.exitCode, EXIT_CODES.usage, `${args}: ${run.stderr}`);
		assert.deepEqual(run.requests, [], `${args} sent requests`);
		assert.equal(readFileSync(path.join(ws.dir, "cycle.toon"), "utf8"), before);
	}
	assert.deepEqual(
		[readRemote(ws)["MP-1"].status, readRemote(ws)["MP-2"].status],
		["Todo", "In Progress"],
	);
});

test("sync (Linear): sync <id> finds a ticket full-text search has not indexed", async () => {
	const ws = makeLinearWorkspace(
		{ "MP-1": { state: "s-todo" }, "MP-2": { state: "s-todo" } },
		{ localIds: ["MP-1"], localConfig: { status_source: "local" } },
	);
	editCycle(ws, (d) => {
		d.tasks[0].localStatus = "in-progress";
	});
	const miss = { MOCK_LINEAR_SEARCH_MISS: "MP-1,MP-2" };
	for (const args of [["MP-1", "--update"], ["MP-2"]]) {
		const run = await runCli(ws, "sync.ts", args, miss);
		assert.equal(run.exitCode, 0, `${args}: ${run.stderr}`);
	}
	// The push read its state from the same lookup
	assert.equal(readRemote(ws)["MP-1"].status, "In Progress");
	assert.deepEqual(readLocalStatuses(ws), {
		"MP-1": "in-progress",
		"MP-2": "pending",
	});
});

test("sync and done (Linear): the old id of a ticket that moved team is not found, and changes nothing", async () => {
	const ws = makeLinearWorkspace(
		{ "PM-1": { state: "s-todo", previousIdentifiers: ["MP-1"] } },
		{ localConfig: { status_source: "local" } },
	);
	editCycle(ws, (d) => {
		d.tasks[0].id = "MP-1";
		d.tasks[0].localStatus = "in-progress";
	});
	const before = readFileSync(path.join(ws.dir, "cycle.toon"), "utf8");
	for (const [script, args] of [
		["sync.ts", ["MP-1", "--update"]],
		["done-job.ts", ["MP-1", "--from-remote"]],
	] as const) {
		const run = await runCli(ws, script, [...args]);
		assert.equal(run.exitCode, EXIT_CODES.not_found, run.stdout);
		assert.equal(readFileSync(path.join(ws.dir, "cycle.toon"), "utf8"), before);
	}
	assert.equal(readRemote(ws)["PM-1"].status, "Todo");
});

// --- Trello ---------------------------------------------------------------

const CARDS = {
	TodoCard: { list: "list-todo" },
	WorkCard: { list: "list-progress" },
	ReviewCa: { list: "list-review" },
	DoneCard: { list: "list-done" },
};

test("sync (Trello): a full sync keeps the cards in the Todo and In Progress lists", async () => {
	const ws = makeTrelloWorkspace(CARDS, { localIds: ["TodoCard"] });
	const run = await runCli(ws, "sync.ts", []);
	assert.equal(run.exitCode, 0, run.stderr);
	assert.match(run.stdout, /✅ Synced 2 cards from Dev\./);
	const data = readCycle(ws);
	assert.equal(data.cycleId, "board-1");
	assert.equal(data.cycleName, "Dev");
	assert.deepEqual(readLocalStatuses(ws), {
		TodoCard: "pending",
		WorkCard: "in-progress",
	});
	assert.equal(
		data.tasks.find((t) => t.id === "WorkCard")?.sourceType,
		"trello",
	);
});

test("sync (Trello): --update moves local work to its list, review to testing, completed to Done", async () => {
	const ws = makeTrelloWorkspace(
		{
			TodoCard: { list: "list-todo" },
			WorkCard: { list: "list-progress" },
			LookCard: { list: "list-progress" },
		},
		{ localConfig: { status_source: "local" } },
	);
	editCycle(ws, (d) => {
		d.tasks[0].localStatus = "in-progress";
		d.tasks[1].localStatus = "completed";
		d.tasks[2].localStatus = "in-review";
	});
	const run = await runCli(ws, "sync.ts", ["--update"]);
	assert.equal(run.exitCode, 0, run.stderr);
	assert.match(run.stdout, /Pushed 3 status updates to Trello\./);
	const board = readBoard(ws);
	assert.deepEqual(
		[board.TodoCard.status, board.WorkCard.status, board.LookCard.status],
		["In Progress", "Done", "Review"],
	);
});

test("sync (Linear): local work outside the filter stays while open, leaves once done", async () => {
	const ws = makeLinearWorkspace(FOUR, { localIds: ["MP-3", "MP-4"] });
	editCycle(ws, (d) => {
		for (const t of d.tasks) t.localStatus = "in-progress";
		d.tasks[0].estimate = { hours: 2, updatedAt: "2026-11-01T00:00:00.000Z" };
	});
	const run = await runCli(ws, "sync.ts", []);
	assert.equal(run.exitCode, 0, run.stderr);
	const data = readCycle(ws);
	// MP-3 went to review at the source and is still open there; MP-4 is Done
	assert.deepEqual(readLocalStatuses(ws), {
		"MP-1": "pending",
		"MP-2": "in-progress",
		"MP-3": "in-review",
	});
	assert.equal(data.tasks.find((t) => t.id === "MP-3")?.estimate?.hours, 2);
});

test("sync (Linear): a claimed ticket closed at the source ends its work-store record at that sync (R4-F001)", async () => {
	const key = { MOCK_LINEAR_TEAM_KEY: "MP" };
	for (const [state, ended] of [
		["s-done", "done"],
		["s-released", "done"],
		["s-canceled", "dropped"],
		["s-duplicate", "dropped"],
	]) {
		const ws = makeLinearWorkspace(
			{ "MP-1": { state: "s-todo", assigneeId: "u1" } },
			{ localIds: [] },
		);
		const record = () => workStore(ws).list({ archived: true }).records[0];
		await runCli(ws, "sync.ts", [], key);
		await runCli(ws, "claim.ts", ["MP-1"], key);
		assert.equal(record().local.state, "claimed");
		moveRemote(ws, "MP-1", state);

		const run = await runCli(ws, "sync.ts", [], key);
		assert.equal(run.exitCode, 0, run.stderr);
		assert.deepEqual(readLocalStatuses(ws), {}, state);
		assert.equal(record().local.state, ended, state);
		assert.equal(record().remote?.cache?.mine, true, state);
	}
});

test("sync (Trello): a card in progress here that moved to review stays", async () => {
	const ws = makeTrelloWorkspace(CARDS, { localIds: ["ReviewCa", "DoneCard"] });
	editCycle(ws, (d) => {
		for (const t of d.tasks) t.localStatus = "in-progress";
	});
	const run = await runCli(ws, "sync.ts", []);
	assert.equal(run.exitCode, 0, run.stderr);
	assert.deepEqual(readLocalStatuses(ws), {
		TodoCard: "pending",
		WorkCard: "in-progress",
		ReviewCa: "in-review",
	});
});

test("show --remote (Trello): a failed card lookup is reported as a failure, not as absent", async () => {
	const ws = makeTrelloWorkspace(CARDS);
	const failed = await runCli(ws, "show.ts", ["WorkCard", "--remote"], {
		MOCK_TRELLO_FAIL_GET: "WorkCard",
	});
	assert.equal(failed.exitCode, EXIT_CODES.network);
	assert.match(failed.stderr, /Trello API error \(500\)/);
	assert.doesNotMatch(failed.stderr, /not found/);
	const absent = await runCli(ws, "show.ts", ["NoSuchCa", "--remote"]);
	assert.equal(absent.exitCode, EXIT_CODES.not_found);
	assert.match(absent.stderr, /not found/);
});

test("sync (Trello): sync <shortLink> syncs that card and keeps the others", async () => {
	const ws = makeTrelloWorkspace(CARDS, { localIds: ["TodoCard"] });
	const run = await runCli(ws, "sync.ts", ["ReviewCa"]);
	assert.equal(run.exitCode, 0, run.stderr);
	assert.match(run.stdout, /Synced card ReviewCa/);
	// A full sync would have taken WorkCard (In Progress) and left ReviewCa out
	assert.deepEqual(readLocalStatuses(ws), {
		TodoCard: "pending",
		ReviewCa: "in-review",
	});
});

test("sync (Trello): a single-card sync whose lookup fails or misses changes nothing", async () => {
	const ws = makeTrelloWorkspace(CARDS, { localIds: ["TodoCard", "WorkCard"] });
	const cyclePath = path.join(ws.dir, "cycle.toon");
	const before = readFileSync(cyclePath, "utf8");
	const failed = await runCli(ws, "sync.ts", ["WorkCard"], {
		MOCK_TRELLO_FAIL_GET: "WorkCard",
	});
	assert.equal(failed.exitCode, EXIT_CODES.network);
	assert.match(failed.stderr, /Trello API error \(500\)/);
	assert.equal(readFileSync(cyclePath, "utf8"), before);
	const missing = await runCli(ws, "sync.ts", ["NoSuchCa"]);
	assert.equal(missing.exitCode, EXIT_CODES.not_found);
	assert.match(missing.stderr, /Card NoSuchCa not found/);
	assert.equal(readFileSync(cyclePath, "utf8"), before);
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("sync (Linear): a claim landing while a remote-mode sync fetches is not undone by its older read (A-F005)", async () => {
	const ws = makeLinearWorkspace({ "MP-1": { state: "s-todo" } });
	// The sync reads MP-1 as Todo, then is held before it writes cycle.toon
	const s = runCli(ws, "sync.ts", [], {
		MOCK_LINEAR_DELAY: "issue_comments=2500",
	});
	await sleep(1200);
	const c = await runCli(ws, "claim.ts", ["MP-1"]);
	assert.equal(c.exitCode, 0, c.stderr);
	const rs = await s;
	assert.equal(rs.exitCode, 0, rs.stderr);

	assert.equal(readRemote(ws)["MP-1"].status, "In Progress");
	const cached = readCycle(ws).tasks.find((t) => t.id === "MP-1");
	assert.equal(cached?.localStatus, "in-progress");
	assert.equal(cached?.status, "In Progress");
});

test("sync (Linear): a full sync keeps a ticket outside its filter that another command claimed after it started (A-F005)", async () => {
	const ws = makeLinearWorkspace(
		{ "MP-1": { state: "s-backlog" }, "MP-2": { state: "s-todo" } },
		{ localIds: ["MP-2"] },
	);
	// The sync's filter leaves out Backlog MP-1; it is held before it writes
	const s = runCli(ws, "sync.ts", [], {
		MOCK_LINEAR_DELAY: "issue_comments=2500",
	});
	await sleep(1200);
	const c = await runCli(ws, "claim.ts", ["MP-1"]);
	assert.equal(c.exitCode, 0, c.stderr);
	assert.equal(readLocalStatuses(ws)["MP-1"], "in-progress");
	const rs = await s;
	assert.equal(rs.exitCode, 0, rs.stderr);

	assert.equal(readRemote(ws)["MP-1"].status, "In Progress");
	assert.deepEqual(readLocalStatuses(ws), {
		"MP-1": "in-progress",
		"MP-2": "pending",
	});
});

test("sync (Linear): a full sync keeps a ticket outside its filter whose estimate another command wrote after it started (A-F005)", async () => {
	const ws = makeLinearWorkspace({
		"MP-1": { state: "s-backlog" },
		"MP-2": { state: "s-todo" },
	});
	// The sync has read cycle.toon and is held on its filtered fetch, which
	// leaves out Backlog MP-1
	const hold = holdAt(ws, "issues");
	const s = runCli(ws, "sync.ts", [], hold.env);
	await hold.reached();
	const e = await runCli(ws, "estimate.ts", ["MP-1", "3", "--note", "spike"]);
	assert.equal(e.exitCode, 0, e.stderr);
	hold.release();
	const rs = await s;
	assert.equal(rs.exitCode, 0, rs.stderr);

	const cached = readCycle(ws).tasks.find((t) => t.id === "MP-1");
	assert.equal(cached?.estimate?.hours, 3);
	assert.equal(cached?.estimate?.note, "spike");
	assert.equal(cached?.localStatus, "pending");
});

test("sync (Linear): an estimate cleared while a sync fetched stays cleared (A-F005)", async () => {
	const ws = makeLinearWorkspace({ "MP-1": { state: "s-todo" } });
	editCycle(ws, (d) => {
		d.tasks[0].estimate = { hours: 3, updatedAt: "2026-11-01T00:00:00.000Z" };
	});
	const hold = holdAt(ws, "issues");
	const s = runCli(ws, "sync.ts", [], hold.env);
	await hold.reached();
	const e = await runCli(ws, "estimate.ts", ["MP-1", "--clear"]);
	assert.equal(e.exitCode, 0, e.stderr);
	hold.release();
	const rs = await s;
	assert.equal(rs.exitCode, 0, rs.stderr);

	const cached = readCycle(ws).tasks.find((t) => t.id === "MP-1");
	assert.equal(cached?.estimate ?? undefined, undefined);
});

test("sync (Linear): --update exits 1 when the source refuses a push, and still pushes the others (A-F006)", async () => {
	const ws = makeLinearWorkspace(
		{ "MP-1": { state: "s-todo" }, "MP-2": { state: "s-todo" } },
		{ localConfig: { status_source: "local" } },
	);
	editCycle(ws, (d) => {
		d.tasks[0].localStatus = "in-progress";
		d.tasks[1].localStatus = "in-progress";
	});
	const run = await runCli(ws, "sync.ts", ["--update"], {
		MOCK_LINEAR_FAIL_UPDATE: "MP-1",
	});
	assert.equal(run.exitCode, EXIT_CODES.refused, run.stdout);
	assert.match(run.stderr, /Failed to update MP-1/);
	assert.deepEqual(
		[readRemote(ws)["MP-1"].status, readRemote(ws)["MP-2"].status],
		["Todo", "In Progress"],
	);
	// The sync still ran: the refused claim stays local, waiting for a retry
	assert.deepEqual(readLocalStatuses(ws), {
		"MP-1": "in-progress",
		"MP-2": "in-progress",
	});
});

test("sync (Linear): a local completion whose push fails stays cached for the rerun, though the source has it in review (A-F006)", async () => {
	const ws = makeLinearWorkspace(
		{ "MP-1": { state: "s-review" }, "MP-2": { state: "s-todo" } },
		{ localConfig: { status_source: "local" } },
	);
	editCycle(ws, (d) => {
		d.tasks[0].localStatus = "completed";
	});
	const failed = await runCli(ws, "sync.ts", ["--update"], {
		MOCK_LINEAR_FAIL_UPDATE: "MP-1",
	});
	assert.equal(failed.exitCode, EXIT_CODES.refused, failed.stdout);
	assert.equal(readRemote(ws)["MP-1"].status, "In Review");
	assert.deepEqual(readLocalStatuses(ws), {
		"MP-1": "completed",
		"MP-2": "pending",
	});

	// A plain sync, which pushes nothing, keeps it too
	const plain = await runCli(ws, "sync.ts", []);
	assert.equal(plain.exitCode, 0, plain.stderr);
	assert.equal(readLocalStatuses(ws)["MP-1"], "completed");

	// The rerun pushes it; Done at the source, it then leaves the cache
	const rerun = await runCli(ws, "sync.ts", ["--update"]);
	assert.equal(rerun.exitCode, 0, rerun.stderr);
	assert.equal(readRemote(ws)["MP-1"].status, "Done");
	assert.deepEqual(readLocalStatuses(ws), { "MP-2": "pending" });
});

test("sync (Trello): a local completion whose push fails stays cached for the rerun, though the board has it in review (A-F006)", async () => {
	const ws = makeTrelloWorkspace(
		{ ReviewCa: { list: "list-review" }, TodoCard: { list: "list-todo" } },
		{ localConfig: { status_source: "local" } },
	);
	editCycle(ws, (d) => {
		const card = d.tasks.find((t) => t.id === "ReviewCa");
		if (card) card.localStatus = "completed";
	});
	const failed = await runCli(ws, "sync.ts", ["--update"], {
		MOCK_TRELLO_FAIL_UPDATE: "ReviewCa",
	});
	assert.equal(failed.exitCode, EXIT_CODES.network, failed.stdout);
	assert.equal(readBoard(ws).ReviewCa.status, "Review");
	assert.equal(readLocalStatuses(ws).ReviewCa, "completed");

	const rerun = await runCli(ws, "sync.ts", ["--update"]);
	assert.equal(rerun.exitCode, 0, rerun.stderr);
	assert.equal(readBoard(ws).ReviewCa.status, "Done");
	assert.equal(readLocalStatuses(ws).ReviewCa, undefined);
});

test("sync (Linear): a local completion keeps its intent when the source moved to review and the Done push is refused; the rerun pushes Done (A-F006)", async () => {
	const ws = makeLinearWorkspace(
		{ "MP-1": { state: "s-progress" }, "MP-2": { state: "s-todo" } },
		{ localConfig: { status_source: "local" } },
	);
	// Completed here while the cache saw In Progress; then someone sends it
	// to review at the source
	editCycle(ws, (d) => {
		d.tasks[0].localStatus = "completed";
	});
	moveRemote(ws, "MP-1", "s-review");

	const failed = await runCli(ws, "sync.ts", ["--update"], {
		MOCK_LINEAR_FAIL_UPDATE: "MP-1",
	});
	assert.equal(failed.exitCode, EXIT_CODES.refused, failed.stdout);
	assert.equal(readRemote(ws)["MP-1"].status, "In Review");
	const cached = readCycle(ws).tasks.find((t) => t.id === "MP-1");
	assert.equal(cached?.localStatus, "completed");
	assert.equal(cached?.status, "In Review");

	// A plain sync keeps the intent too
	const plain = await runCli(ws, "sync.ts", []);
	assert.equal(plain.exitCode, 0, plain.stderr);
	assert.equal(readLocalStatuses(ws)["MP-1"], "completed");

	const rerun = await runCli(ws, "sync.ts", ["--update"]);
	assert.equal(rerun.exitCode, 0, rerun.stderr);
	assert.equal(readRemote(ws)["MP-1"].status, "Done");
	assert.deepEqual(readLocalStatuses(ws), { "MP-2": "pending" });
});

test("sync (Trello): a local completion keeps its intent when the card moved to review and the Done push is refused; the rerun pushes Done (A-F006)", async () => {
	const ws = makeTrelloWorkspace(
		{ WorkCard: { list: "list-progress" }, TodoCard: { list: "list-todo" } },
		{ localConfig: { status_source: "local" } },
	);
	editCycle(ws, (d) => {
		const card = d.tasks.find((t) => t.id === "WorkCard");
		if (card) card.localStatus = "completed";
	});
	const board = JSON.parse(readFileSync(ws.statePath, "utf8"));
	board.cards.WorkCard.list = "list-review";
	writeFileSync(ws.statePath, JSON.stringify(board));

	const failed = await runCli(ws, "sync.ts", ["--update"], {
		MOCK_TRELLO_FAIL_UPDATE: "WorkCard",
	});
	assert.equal(failed.exitCode, EXIT_CODES.network, failed.stdout);
	assert.equal(readBoard(ws).WorkCard.status, "Review");
	assert.equal(readLocalStatuses(ws).WorkCard, "completed");

	const rerun = await runCli(ws, "sync.ts", ["--update"]);
	assert.equal(rerun.exitCode, 0, rerun.stderr);
	assert.equal(readBoard(ws).WorkCard.status, "Done");
	assert.equal(readLocalStatuses(ws).WorkCard, undefined);
});

test("sync (Trello): sync <shortLink> --update checks the card first and pushes only it (A-F007)", async () => {
	const ws = makeTrelloWorkspace(
		{ TodoCard: { list: "list-todo" }, WorkCard: { list: "list-todo" } },
		{ localConfig: { status_source: "local" } },
	);
	editCycle(ws, (d) => {
		for (const t of d.tasks) t.localStatus = "in-progress";
	});
	const missing = await runCli(ws, "sync.ts", ["NoSuchCa", "--update"]);
	assert.equal(missing.exitCode, EXIT_CODES.not_found);
	assert.match(missing.stderr, /Card NoSuchCa not found/);
	assert.deepEqual(
		[readBoard(ws).TodoCard.status, readBoard(ws).WorkCard.status],
		["Todo", "Todo"],
		"nothing moved at the source",
	);

	const one = await runCli(ws, "sync.ts", ["WorkCard", "--update"]);
	assert.equal(one.exitCode, 0, one.stderr);
	assert.deepEqual(
		[readBoard(ws).TodoCard.status, readBoard(ws).WorkCard.status],
		["Todo", "In Progress"],
	);
});

test("sync (Linear): sync <id> --update checks the ticket first and pushes only it (A-F007)", async () => {
	const ws = makeLinearWorkspace(
		{ "MP-1": { state: "s-todo" }, "MP-2": { state: "s-todo" } },
		{ localConfig: { status_source: "local" } },
	);
	editCycle(ws, (d) => {
		for (const t of d.tasks) t.localStatus = "in-progress";
	});
	const missing = await runCli(ws, "sync.ts", ["MP-9", "--update"]);
	assert.equal(missing.exitCode, EXIT_CODES.not_found);
	assert.match(missing.stderr, /Issue MP-9 not found/);
	assert.equal(
		missing.requests.some((r) => r.name === "updateIssue"),
		false,
		"nothing moved at the source",
	);

	const one = await runCli(ws, "sync.ts", ["MP-2", "--update"]);
	assert.equal(one.exitCode, 0, one.stderr);
	assert.deepEqual(
		[readRemote(ws)["MP-1"].status, readRemote(ws)["MP-2"].status],
		["Todo", "In Progress"],
	);
});

test("sync (Trello): sync <full card id> replaces the cached card, not adds a second (A-F009)", async () => {
	const fullId = "0123456789abcdef01234567";
	const ws = makeTrelloWorkspace({
		TodoCard: { list: "list-todo" },
		WorkCard: { id: fullId, list: "list-progress" },
	});
	const run = await runCli(ws, "sync.ts", [fullId]);
	assert.equal(run.exitCode, 0, run.stderr);
	const ids = readCycle(ws).tasks.map((t) => t.id);
	assert.deepEqual(ids.sort(), ["TodoCard", "WorkCard"]);
});

test("sync (Trello): an error that echoes the request URL does not print the key or token (A-F010)", async () => {
	const ws = makeTrelloWorkspace(CARDS);
	const run = await runCli(ws, "sync.ts", [], {
		TRELLO_API_KEY: "key-sekrit-1234",
		TRELLO_TOKEN: "token-sekrit-5678",
		MOCK_TRELLO_GATEWAY_ECHO: "1",
	});
	assert.equal(run.exitCode, EXIT_CODES.network);
	assert.match(run.stderr, /Trello API error \(502\)/);
	const output = run.stdout + run.stderr;
	assert.doesNotMatch(output, /key-sekrit-1234/);
	assert.doesNotMatch(output, /token-sekrit-5678/);
});

test("sync (Linear): --update reads cycle.toon after the cycle query, so a completion undone meanwhile is not pushed (B-F002)", async () => {
	const ws = makeLinearWorkspace(
		{ "MP-1": { state: "s-progress" } },
		{ localConfig: { status_source: "local" } },
	);
	editCycle(ws, (d) => {
		d.tasks[0].localStatus = "completed";
	});
	// The sync is held on the active cycle query ...
	const s = runCli(ws, "sync.ts", ["--update"], {
		MOCK_LINEAR_CYCLE: "1",
		MOCK_LINEAR_DELAY: "cycle=2000",
	});
	await sleep(1000);
	// ... while another session takes the completion back
	editCycle(ws, (d) => {
		d.tasks[0].localStatus = "in-progress";
	});
	const rs = await s;
	assert.equal(rs.exitCode, 0, rs.stderr);
	assert.equal(readRemote(ws)["MP-1"].status, "In Progress");
	assert.equal(
		rs.requests.some((r) => r.name === "updateIssue"),
		false,
	);
});

test("sync (Trello): --update says it is pushing before it reads the board's lists (B-F007)", async () => {
	const ws = makeTrelloWorkspace(
		{ TodoCard: { list: "list-todo" } },
		{ localConfig: { status_source: "local" } },
	);
	const run = await runCli(ws, "sync.ts", ["--update"], {
		MOCK_TRELLO_FAIL_LISTS: "1",
	});
	assert.equal(run.exitCode, EXIT_CODES.network);
	assert.match(run.stdout, /Pushing local status changes to Trello\.\.\./);
	assert.match(run.stderr, /Trello API error \(500\)/);
});

test("sync (Linear): --update does not reopen a ticket closed at the source since the cache saw it, single or full (A-F014)", async () => {
	for (const [state, args] of [
		["s-done", ["MP-1", "--update"]],
		["s-done", ["--update"]],
		["s-canceled", ["--update"]],
		["s-duplicate", ["--update"]],
	] as const) {
		const ws = makeLinearWorkspace(
			{ "MP-1": { state: "s-todo" }, "MP-2": { state: "s-todo" } },
			{ localConfig: { status_source: "local" } },
		);
		// Claimed here while the cache saw Todo; then someone closes it there
		editCycle(ws, (d) => {
			d.tasks[0].localStatus = "in-progress";
		});
		moveRemote(ws, "MP-1", state);

		const run = await runCli(ws, "sync.ts", [...args]);
		const label = `${state} ${args.join(" ")}`;
		assert.equal(run.exitCode, 0, `${label}: ${run.stderr}`);
		assert.equal(
			run.requests.some((r) => r.name === "updateIssue"),
			false,
			`${label}: nothing pushed`,
		);
		assert.equal(
			readRemote(ws)["MP-1"].status,
			{
				"s-done": "Done",
				"s-canceled": "Canceled",
				"s-duplicate": "Duplicate",
			}[state],
			label,
		);
		// The closed ticket ends the intent: completed here, or gone after a
		// full sync
		assert.equal(
			readLocalStatuses(ws)["MP-1"],
			args.length === 2 ? "completed" : undefined,
			label,
		);
		assert.match(
			run.stdout,
			/MP-1 is (Done|Canceled|Duplicate) at Linear, closed there; not pushed/,
		);
	}
});

test("sync (Trello): --update does not reopen a card moved to Done since the cache saw it, single or full (A-F014)", async () => {
	for (const args of [["WorkCard", "--update"], ["--update"]]) {
		const ws = makeTrelloWorkspace(
			{ WorkCard: { list: "list-todo" }, TodoCard: { list: "list-todo" } },
			{ localConfig: { status_source: "local" } },
		);
		editCycle(ws, (d) => {
			const card = d.tasks.find((t) => t.id === "WorkCard");
			if (card) card.localStatus = "in-progress";
		});
		const board = JSON.parse(readFileSync(ws.statePath, "utf8"));
		board.cards.WorkCard.list = "list-done";
		writeFileSync(ws.statePath, JSON.stringify(board));

		const run = await runCli(ws, "sync.ts", args);
		const label = args.join(" ");
		assert.equal(run.exitCode, 0, `${label}: ${run.stderr}`);
		assert.equal(readBoard(ws).WorkCard.status, "Done", label);
		assert.equal(
			readLocalStatuses(ws).WorkCard,
			args.length === 2 ? "completed" : undefined,
			label,
		);
		assert.match(
			run.stdout,
			/WorkCard is Done at Trello, closed there; not pushed/,
		);
	}
});

test("sync (Linear): an excluded label does not drop a local completion whose Done push was refused (A-F006)", async () => {
	const ws = makeLinearWorkspace(
		{ "MP-1": { state: "s-progress" }, "MP-2": { state: "s-todo" } },
		{ localConfig: { status_source: "local", exclude_labels: ["wip"] } },
	);
	editCycle(ws, (d) => {
		d.tasks[0].localStatus = "completed";
	});
	// Someone sends MP-1 to review and labels it wip, a label this machine hides
	const remote = JSON.parse(readFileSync(ws.statePath, "utf8"));
	remote.labels = [{ id: "l-wip", name: "wip" }];
	remote.issues["MP-1"].state = "s-review";
	remote.issues["MP-1"].labelIds = ["l-wip"];
	writeFileSync(ws.statePath, JSON.stringify(remote));

	const failed = await runCli(ws, "sync.ts", ["--update"], {
		MOCK_LINEAR_FAIL_UPDATE: "MP-1",
	});
	assert.equal(failed.exitCode, EXIT_CODES.refused, failed.stdout);
	assert.match(failed.stderr, /Not pushed to Linear: MP-1/);
	const cached = readCycle(ws).tasks.find((t) => t.id === "MP-1");
	assert.equal(cached?.localStatus, "completed", "kept, as the CLI says");
	assert.equal(cached?.status, "In Review");

	const rerun = await runCli(ws, "sync.ts", ["--update"]);
	assert.equal(rerun.exitCode, 0, rerun.stderr);
	assert.equal(readRemote(ws)["MP-1"].status, "Done");
	assert.deepEqual(readLocalStatuses(ws), { "MP-2": "pending" });
});

test("sync (Trello): an excluded label does not drop a local completion whose Done push was refused (A-F006)", async () => {
	const ws = makeTrelloWorkspace(
		{ WorkCard: { list: "list-progress" }, TodoCard: { list: "list-todo" } },
		{ localConfig: { status_source: "local", exclude_labels: ["wip"] } },
	);
	editCycle(ws, (d) => {
		const card = d.tasks.find((t) => t.id === "WorkCard");
		if (card) card.localStatus = "completed";
	});
	const board = JSON.parse(readFileSync(ws.statePath, "utf8"));
	board.cards.WorkCard.list = "list-review";
	board.cards.WorkCard.labels = ["wip"];
	writeFileSync(ws.statePath, JSON.stringify(board));

	const failed = await runCli(ws, "sync.ts", ["--update"], {
		MOCK_TRELLO_FAIL_UPDATE: "WorkCard",
	});
	assert.equal(failed.exitCode, EXIT_CODES.network, failed.stdout);
	assert.match(failed.stderr, /Not pushed to Trello: WorkCard/);
	const cached = readCycle(ws).tasks.find((t) => t.id === "WorkCard");
	assert.equal(cached?.localStatus, "completed", "kept, as the CLI says");
	assert.equal(cached?.status, "Review");

	const rerun = await runCli(ws, "sync.ts", ["--update"]);
	assert.equal(rerun.exitCode, 0, rerun.stderr);
	assert.equal(readBoard(ws).WorkCard.status, "Done");
	assert.equal(readLocalStatuses(ws).WorkCard, undefined);
});

test("sync (Linear): a sync that fails after its push still records the reviews it pushed (F009)", async () => {
	const ws = makeLinearWorkspace(
		{ "MP-1": { state: "s-progress" }, "MP-2": { state: "s-todo" } },
		{ localConfig: { status_source: "local" } },
	);
	editCycle(ws, (d) => {
		d.tasks[0].localStatus = "in-review";
	});
	// The review goes up; then the fetch fails
	const run = await runCli(ws, "sync.ts", ["--update"], {
		MOCK_LINEAR_FAIL_QUERY: "issues",
	});
	assert.equal(run.exitCode, EXIT_CODES.refused, run.stdout);
	assert.equal(readRemote(ws)["MP-1"].status, "In Review");
	const cached = readCycle(ws).tasks.find((t) => t.id === "MP-1");
	assert.equal(cached?.localStatus, "in-review");
	assert.ok(
		cached?.reviewPushedAt && !Number.isNaN(Date.parse(cached.reviewPushedAt)),
		"the pushed review is on record",
	);
	assert.equal(
		readCycle(ws).tasks.find((t) => t.id === "MP-2")?.reviewPushedAt,
		undefined,
	);
});

test("sync (Linear): a full sync drops every copy of a ticket that left the filter (F012)", async () => {
	const ws = makeLinearWorkspace({
		"MP-1": { state: "s-backlog" },
		"MP-2": { state: "s-todo" },
	});
	editCycle(ws, (d) => {
		d.tasks.push({ ...d.tasks[0] });
	});
	assert.equal(readCycle(ws).tasks.filter((t) => t.id === "MP-1").length, 2);
	const run = await runCli(ws, "sync.ts", []);
	assert.equal(run.exitCode, 0, run.stderr);
	assert.deepEqual(
		readCycle(ws).tasks.map((t) => t.id),
		["MP-2"],
	);
});

test.each([
	["", {}],
	[", dev_testing_status set or not", { dev_testing_status: "Todo" }],
])("a board without status_transitions syncs a card in Testing as in review%s", async (_, localConfig) => {
	const ws = makeTrelloWorkspace(
		{ CardAaaa: { list: "list-review" } },
		{ localConfig },
	);
	const board = JSON.parse(readFileSync(ws.statePath, "utf8"));
	for (const list of board.lists) {
		if (list.id === "list-review") list.name = "Testing";
	}
	writeFileSync(ws.statePath, JSON.stringify(board));
	withoutTransitions(ws);

	const run = await runCli(ws, "sync.ts", ["--all"]);
	assert.equal(run.exitCode, 0, run.stderr);
	const [card] = readCycle(ws).tasks;
	assert.deepEqual([card.status, card.localStatus], ["Testing", "in-review"]);
});

/** Drop status_transitions from a workspace: commands use the default names. */
function withoutTransitions(ws: LinearWorkspace): void {
	const file = path.join(ws.dir, "config.toon");
	const { status_transitions: _, ...config } = decode(
		readFileSync(file, "utf8"),
	) as Record<string, unknown>;
	writeFileSync(file, encode(config));
}

test.each([
	[
		"no Testing list, no dev_testing_status",
		"Review",
		undefined,
		"In Progress",
	],
	["no Testing list", "Review", "Review", "Review"],
	["a Testing list, but dev_testing_status set", "Testing", "Todo", "Todo"],
	["a Testing list", "Testing", undefined, "Testing"],
])("without status_transitions a review is pushed to a list the board has: %s", async (_, list, dev, expected) => {
	const ws = makeTrelloWorkspace(
		{ CardAaaa: { list: "list-progress" } },
		{
			localConfig: {
				status_source: "local",
				...(dev && { dev_testing_status: dev }),
			},
		},
	);
	const board = JSON.parse(readFileSync(ws.statePath, "utf8"));
	for (const l of board.lists) if (l.id === "list-review") l.name = list;
	writeFileSync(ws.statePath, JSON.stringify(board));
	withoutTransitions(ws);

	const set = await runCli(ws, "status.ts", ["CardAaaa", "--set", "in-review"]);
	assert.equal(set.exitCode, 0, set.stderr);
	const run = await runCli(ws, "sync.ts", ["--update"]);
	assert.equal(run.exitCode, 0, run.stderr);
	const after = JSON.parse(readFileSync(ws.statePath, "utf8"));
	const at = after.lists.find(
		(l: { id: string }) => l.id === after.cards.CardAaaa.list,
	);
	assert.equal(at.name, expected);
	assert.equal(readCycle(ws).tasks[0].localStatus, "in-review");
});

test("without status_transitions a Linear review goes to dev_testing_status when the team has no Testing", async () => {
	const ws = makeLinearWorkspace(
		{ "MP-1": { state: "s-progress" } },
		{
			localConfig: {
				status_source: "local",
				dev_testing_status: "Code Review",
			},
		},
	);
	withoutTransitions(ws);
	const set = await runCli(ws, "status.ts", ["MP-1", "--set", "in-review"]);
	assert.equal(set.exitCode, 0, set.stderr);
	const run = await runCli(ws, "sync.ts", ["--update"]);
	assert.equal(run.exitCode, 0, run.stderr);
	assert.equal(readRemote(ws)["MP-1"].status, "Code Review");
});

test("a status_source ttt does not know is local to every command, a sync included", async () => {
	const ws = makeLinearWorkspace(
		{ "MP-1": { state: "s-todo" } },
		{ localConfig: { status_source: "Local" } },
	);
	const set = await runCli(ws, "status.ts", ["MP-1", "--set", "in-progress"]);
	assert.equal(set.exitCode, 0, set.stderr);
	assert.match(set.stdout, /Linear status not updated/);
	const sync = await runCli(ws, "sync.ts", []);
	assert.equal(sync.exitCode, 0, sync.stderr);
	assert.equal(readCycle(ws).tasks[0].localStatus, "in-progress");
	const done = await runCli(ws, "done-job.ts", ["MP-1"]);
	assert.equal(done.exitCode, 0, done.stderr);
	assert.match(done.stdout, /Linear status not updated/);
	assert.equal(readRemote(ws)["MP-1"].status, "Todo");
});
