/**
 * The merge rule of docs/specs/2026-11-29-sync-merge.md, row by row, on the
 * pure functions: no source, no cycle.toon.
 */
import { test } from "bun:test";
import assert from "node:assert/strict";
import type { LocalConfig, Task } from "../../utils.js";
import {
	type MergeContext,
	mergeSync,
	mergeTicket,
	pullLocalStatus,
	type SourceRead,
} from "./merge.js";

const transitions = {
	todo: "Todo",
	in_progress: "In Progress",
	done: "Done",
	testing: "In Review",
};
const ctx = (mode: "remote" | "local"): MergeContext => ({
	mode,
	transitions,
	localConfig: { status_source: mode } as LocalConfig,
});

const task = (fields: Partial<Task>): Task => ({
	id: "MP-1",
	linearId: "uuid-MP-1",
	title: "Task MP-1",
	status: "Todo",
	localStatus: "pending",
	priority: 3,
	labels: [],
	...fields,
});
const read = (status: string, closed = false): SourceRead => ({
	task: task({ status }),
	closed,
});

// [localStatus, seen, source now, after]: the state table, local mode
const LOCAL_ROWS: [Task["localStatus"], string, string, Task["localStatus"]][] =
	[
		["pending", "Todo", "Todo", "pending"],
		["pending", "Todo", "In Progress", "in-progress"],
		["in-progress", "Todo", "Todo", "in-progress"],
		["in-progress", "Todo", "In Progress", "in-progress"],
		["in-progress", "Todo", "In Review", "in-progress"],
		["in-progress", "In Progress", "Todo", "pending"],
		["in-review", "In Progress", "Todo", "in-review"],
		["in-review", "In Progress", "In Review", "in-review"],
		["in-review", "In Review", "In Progress", "in-progress"],
		["in-review", "In Progress", "Done", "completed"],
		["completed", "In Progress", "In Review", "completed"],
		["completed", "In Review", "In Progress", "completed"],
		["completed", "In Progress", "Done", "completed"],
		["blocked", "Todo", "Todo", "blocked"],
		["blocked", "Todo", "In Progress", "in-progress"],
	];

test("pullLocalStatus: local intent stays until the source shows it applied (state table)", () => {
	for (const [local, seen, now, after] of LOCAL_ROWS) {
		assert.equal(
			pullLocalStatus(
				task({ localStatus: local, status: seen }),
				read(now),
				ctx("local"),
			),
			after,
			`${local} (saw ${seen}), source ${now}`,
		);
	}
});

test("pullLocalStatus: a ticket closed at the source ends its intent", () => {
	assert.equal(
		pullLocalStatus(
			task({ localStatus: "in-progress", status: "Todo" }),
			read("Canceled", true),
			ctx("local"),
		),
		"pending",
	);
});

test("pullLocalStatus: remote mode takes the source's status", () => {
	assert.equal(
		pullLocalStatus(
			task({ localStatus: "completed", status: "In Progress" }),
			read("In Review"),
			ctx("remote"),
		),
		"in-review",
	);
});

test("mergeTicket: each field follows its owner", () => {
	const base = task({ status: "Todo", title: "Old", description: "old" });
	const local = task({
		status: "Todo",
		title: "Old",
		description: "edited here",
		estimate: { hours: 2, updatedAt: "2026-11-29T00:00:00.000Z" },
	});
	const remote: SourceRead = {
		task: task({ status: "In Progress", title: "New", description: "new" }),
		closed: false,
	};
	const merged = mergeTicket(base, local, remote, ctx("remote"));
	assert.equal(merged?.title, "New", "a source field nobody changed");
	assert.equal(merged?.description, "edited here", "changed during the sync");
	assert.equal(merged?.estimate?.hours, 2, "local only");
	assert.equal(merged?.status, "In Progress");
	assert.equal(merged?.localStatus, "in-progress");
});

test("mergeTicket: projecting Plane's stored text is not a concurrent edit", () => {
	const base = task({
		sourceType: "plane",
		description: "https://example.test/old?k=inert",
	});
	const projected = {
		...base,
		description: "https://example.test/old",
		estimate: { hours: 3, updatedAt: "2026-12-10" },
	};
	const remote = {
		closed: false,
		task: { ...base, description: "https://example.test/new" },
	};
	const merged = mergeTicket(
		base,
		projected,
		remote,
		ctx("remote"),
		undefined,
		{ trusted: new Set() },
	);
	assert.equal(merged?.description, "https://example.test/new");
	assert.deepEqual(merged?.estimate, projected.estimate);
});

test("mergeTicket: a status unit changed during the sync comes from the cache", () => {
	const base = task({ status: "Todo", localStatus: "pending" });
	const local = task({ status: "In Progress", localStatus: "in-progress" });
	const merged = mergeTicket(base, local, read("Todo"), ctx("remote"));
	assert.equal(merged?.status, "In Progress");
	assert.equal(merged?.localStatus, "in-progress");
});

test("mergeTicket: removed during the sync stays removed; new from the source is added", () => {
	assert.equal(
		mergeTicket(task({}), undefined, read("Todo"), ctx("remote")),
		undefined,
	);
	assert.equal(
		mergeTicket(undefined, undefined, read("Todo"), ctx("remote"))?.id,
		"MP-1",
	);
});

test("mergeTicket: only a valid review record is kept, never as null", () => {
	const base = task({});
	const local = { ...task({}), reviewPushedAt: null } as unknown as Task;
	const merged = mergeTicket(base, local, read("Todo"), ctx("local"));
	assert.equal(merged && "reviewPushedAt" in merged, false);
	const pushed = mergeTicket(
		base,
		task({}),
		read("In Review"),
		ctx("local"),
		"2026-11-29T12:00:00.000Z",
	);
	assert.equal(pushed?.reviewPushedAt, "2026-11-29T12:00:00.000Z");
});

test("mergeSync: an unfetched ticket stays when any field changed during the sync", () => {
	const started = task({ id: "MP-1", status: "Backlog" });
	const other = task({ id: "MP-2", status: "Backlog" });
	const kept = mergeSync({
		base: {
			cycleId: "c",
			cycleName: "c",
			updatedAt: "",
			tasks: [started, other],
		},
		local: {
			cycleId: "c",
			cycleName: "c",
			updatedAt: "",
			tasks: [{ ...started, estimate: { hours: 1, updatedAt: "x" } }, other],
		},
		reads: [],
		ctx: ctx("remote"),
	});
	assert.deepEqual(
		kept.map((t) => t.id),
		["MP-1"],
	);
});

test("mergeSync: a hidden ticket stays only while its local change waits and it is open (A-F006)", () => {
	const at = { cycleId: "c", cycleName: "c", updatedAt: "" };
	const waiting = task({ localStatus: "completed", status: "In Progress" });
	const merge = (local: Task, status: string, closed = false) =>
		mergeSync({
			base: { ...at, tasks: [local] },
			local: { ...at, tasks: [local] },
			reads: [{ task: task({ status }), closed, hidden: true }],
			ctx: ctx("local"),
		});
	const [kept] = merge(waiting, "In Review");
	assert.equal(kept?.localStatus, "completed", "still waits for its Done push");
	assert.equal(kept?.status, "In Review");
	assert.deepEqual(merge(waiting, "Canceled", true), [], "closed there");
	assert.deepEqual(
		merge(task({ status: "In Review", localStatus: "in-review" }), "In Review"),
		[],
		"nothing waits: the filter hides it",
	);
});

const cycle = (tasks: Task[]) => ({
	cycleId: "c",
	cycleName: "c",
	updatedAt: "",
	tasks,
});

test("mergeSync: a review this sync pushed is on record though its re-read failed (F009)", () => {
	const review = task({ localStatus: "in-review", status: "In Progress" });
	const at = "2026-11-29T12:00:00.000Z";
	const [kept] = mergeSync({
		base: cycle([review]),
		local: cycle([review]),
		reads: [],
		keepAsIs: new Set(["MP-1"]),
		pushed: { reviewed: ["MP-1"], at },
		ctx: ctx("local"),
	});
	assert.equal(kept?.reviewPushedAt, at);
	assert.equal(kept?.localStatus, "in-review");
	assert.equal(kept?.status, "In Progress", "the next read updates the status");

	// Reworked here while the sync ran: that change is newer than the push
	const reworked = { ...review, localStatus: "in-progress" as const };
	const [changed] = mergeSync({
		base: cycle([review]),
		local: cycle([reworked]),
		reads: [],
		keepAsIs: new Set(["MP-1"]),
		pushed: { reviewed: ["MP-1"], at },
		ctx: ctx("local"),
	});
	assert.equal(changed?.localStatus, "in-progress");
	assert.equal(changed && "reviewPushedAt" in changed, false);
});

test("mergeSync: a single-ticket sync lists the tickets it kept, then the synced one, before a stable sort by priority (F010)", () => {
	const tasks = ["MP-1", "MP-2", "MP-3"].map((id) =>
		task({ id, linearId: `uuid-${id}` }),
	);
	const synced = mergeSync({
		base: cycle(tasks),
		local: cycle(tasks),
		reads: [
			{ task: task({ id: "MP-2", linearId: "uuid-MP-2" }), closed: false },
		],
		singleIssueId: "MP-2",
		ctx: ctx("remote"),
	});
	// As before the sync-merge design (dfcd627): equal priorities keep the
	// others' order, and the synced ticket follows them
	assert.deepEqual(
		synced.map((t) => t.id),
		["MP-1", "MP-3", "MP-2"],
	);
});
