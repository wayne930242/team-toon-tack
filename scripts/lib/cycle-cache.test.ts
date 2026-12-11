/**
 * writeTickets, the one way commands write cached tickets: a writer sets
 * only fields of the groups it owns, on the copy cycle.toon holds.
 */
import { afterEach, test } from "bun:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { decode, encode } from "@toon-format/toon";
import {
	type CycleData,
	removeTaskFromCycleData,
	type Task,
} from "../utils.js";
import { loadCycleData, writeTickets } from "./cycle-cache.js";

const savedToonDir = process.env.TOON_DIR;
afterEach(() => {
	if (savedToonDir === undefined) delete process.env.TOON_DIR;
	else process.env.TOON_DIR = savedToonDir;
});

const task = (id: string, fields: Partial<Task> = {}): Task => ({
	id,
	linearId: `uuid-${id}`,
	title: `Task ${id}`,
	status: "Todo",
	localStatus: "pending",
	priority: 3,
	labels: [],
	...fields,
});

function workspace(tasks: Task[]): string {
	const dir = mkdtempSync(path.join(tmpdir(), "ttt-cycle-cache-"));
	const data: CycleData = {
		cycleId: "c1",
		cycleName: "Cycle 1",
		updatedAt: "2026-09-01T00:00:00.000Z",
		tasks,
	};
	writeFileSync(path.join(dir, "cycle.toon"), encode(data));
	process.env.TOON_DIR = dir;
	return dir;
}

test("a write sets its fields on the copy cycle.toon holds; the others stay", async () => {
	workspace([
		task("MP-1", { estimate: { hours: 5, updatedAt: "2026-11-29" } }),
		task("MP-2"),
	]);
	await writeTickets("claim", () => ({
		tickets: [
			{
				id: "MP-1",
				fields: { localStatus: "in-progress", assignee: undefined },
			},
		],
	}));
	const [mp1, mp2] = (await loadCycleData())?.tasks ?? [];
	assert.equal(mp1.localStatus, "in-progress");
	assert.equal(mp1.estimate?.hours, 5, "a local field the claim does not own");
	assert.equal(mp1.title, "Task MP-1");
	assert.equal("assignee" in mp1, false, "undefined removes a field");
	assert.equal(mp2.localStatus, "pending");
});

test("a writer naming a field of a group it does not own writes nothing", async () => {
	const dir = workspace([task("MP-1")]);
	const before = readFileSync(path.join(dir, "cycle.toon"), "utf8");
	await assert.rejects(
		writeTickets("estimate", () => ({
			tickets: [
				{
					id: "MP-1",
					fields: { localStatus: "completed" } as Partial<Task>,
				},
			],
		})),
		/estimate may not write localStatus of MP-1/,
	);
	assert.equal(readFileSync(path.join(dir, "cycle.toon"), "utf8"), before);
});

test("a ticket cycle.toon lacks is added only from a copy read from the source", async () => {
	workspace([task("MP-1")]);
	await writeTickets("claim", () => ({
		tickets: [
			{ id: "MP-2", fields: { localStatus: "in-progress" } },
			{
				id: "MP-3",
				fields: { localStatus: "in-progress" },
				add: task("MP-3"),
			},
		],
	}));
	const tasks = (await loadCycleData())?.tasks ?? [];
	assert.deepEqual(
		tasks.map((t) => [t.id, t.localStatus]),
		[
			["MP-1", "pending"],
			["MP-3", "in-progress"],
		],
	);
});

test("without cycle.toon only a write naming the cycle creates it", async () => {
	const dir = mkdtempSync(path.join(tmpdir(), "ttt-cycle-cache-"));
	process.env.TOON_DIR = dir;
	const add = task("MP-1");
	assert.equal(
		await writeTickets("claim", () => ({
			tickets: [{ id: "MP-1", fields: {}, add }],
		})),
		null,
	);
	await writeTickets("sync", () => ({
		cycle: { cycleId: "c2", cycleName: "Cycle 2" },
		tickets: [{ id: "MP-1", fields: {}, add }],
	}));
	const data = decode(readFileSync(path.join(dir, "cycle.toon"), "utf8"), {
		strict: false,
	}) as unknown as CycleData;
	assert.equal(data.cycleId, "c2");
	assert.deepEqual(
		data.tasks.map((t) => t.id),
		["MP-1"],
	);
});

test("each write names a ticket as cycle.toon held it before the write, so renames that overlap do not collide (A-F016)", async () => {
	workspace([
		task("ENG-1", { title: "One", branch: "feat/one" }),
		task("ENG-2", { title: "Two", branch: "feat/two" }),
	]);
	await writeTickets("migrate", () => ({
		tickets: [
			{ id: "ENG-1", fields: { id: "ENG-2" } },
			{ id: "ENG-2", fields: { id: "ENG-3" } },
		],
	}));
	assert.deepEqual(
		(await loadCycleData())?.tasks.map((t) => [t.id, t.title, t.branch]),
		[
			["ENG-2", "One", "feat/one"],
			["ENG-3", "Two", "feat/two"],
		],
	);
});

test("a rename onto an id another ticket keeps writes nothing", async () => {
	const dir = workspace([task("ENG-1"), task("ENG-2")]);
	const before = readFileSync(path.join(dir, "cycle.toon"), "utf8");
	await assert.rejects(
		writeTickets("migrate", () => ({
			tickets: [{ id: "ENG-1", fields: { id: "ENG-2" } }],
		})),
		/ENG-1 would take the id ENG-2, which another ticket in cycle.toon holds/,
	);
	assert.equal(readFileSync(path.join(dir, "cycle.toon"), "utf8"), before);
});

test("only migrate renames a ticket", async () => {
	workspace([task("MP-1")]);
	await assert.rejects(
		writeTickets("sync", () => ({
			tickets: [{ id: "MP-1", fields: { id: "MP-9" } }],
		})),
		/sync may not rename MP-1 to MP-9/,
	);
});

test("a removal drops every row cycle.toon holds under the id (F012)", async () => {
	workspace([
		task("MP-1", { title: "first" }),
		task("MP-2"),
		task("MP-1", { title: "second" }),
	]);
	await removeTaskFromCycleData("MP-1", await loadCycleData());
	assert.deepEqual(
		(await loadCycleData())?.tasks.map((t) => t.id),
		["MP-2"],
	);
});

test("a ticket whose labels an older ttt wrote as a string reads as a list", async () => {
	const dir = workspace([task("GAM-1"), task("GAM-2"), task("GAM-3")]);
	const file = path.join(dir, "cycle.toon");
	const data = decode(readFileSync(file, "utf8"), {
		strict: false,
	}) as unknown as { tasks: Record<string, unknown>[] };
	data.tasks[0].labels = "[]";
	data.tasks[1].labels = '["Bug","UI"]';
	delete data.tasks[2].labels;
	writeFileSync(file, encode(data));
	const loaded = await loadCycleData();
	assert.deepEqual(
		loaded?.tasks.map((t) => t.labels),
		[[], ["Bug", "UI"], []],
	);
});
