/**
 * upsertTaskInCycleData and removeTaskFromCycleData are public (package
 * root and ./utils): a caller that awaits them and reads the object it
 * passed in sees the change, as it did before they went through
 * updateCycleData.
 */
import { afterEach, test } from "bun:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { encode } from "@toon-format/toon";
import {
	type CycleData,
	loadCycleData,
	removeTaskFromCycleData,
	type Task,
	upsertTaskInCycleData,
} from "./utils.js";

const savedToonDir = process.env.TOON_DIR;
afterEach(() => {
	if (savedToonDir === undefined) delete process.env.TOON_DIR;
	else process.env.TOON_DIR = savedToonDir;
});

function task(id: string, title = `Task ${id}`): Task {
	return {
		id,
		linearId: `uuid-${id}`,
		title,
		status: "Todo",
		localStatus: "pending",
		priority: 0,
		labels: [],
	};
}

function workspace(tasks: Task[]): void {
	const dir = mkdtempSync(path.join(tmpdir(), "ttt-cycle-compat-"));
	const data: CycleData = {
		cycleId: "c1",
		cycleName: "Cycle 1",
		updatedAt: "2026-09-01T00:00:00.000Z",
		tasks,
	};
	writeFileSync(path.join(dir, "cycle.toon"), encode(data));
	process.env.TOON_DIR = dir;
}

test("upsertTaskInCycleData changes and returns the object passed in (B-F006)", async () => {
	workspace([task("MP-1")]);
	const data = (await loadCycleData()) as CycleData;

	const returned = await upsertTaskInCycleData(task("MP-2"), data);
	assert.equal(returned, data);
	assert.deepEqual(
		data.tasks.map((t) => t.id),
		["MP-1", "MP-2"],
	);

	await upsertTaskInCycleData(task("MP-1", "renamed"), data);
	assert.equal(data.tasks.find((t) => t.id === "MP-1")?.title, "renamed");
	assert.deepEqual(
		(await loadCycleData())?.tasks.map((t) => t.title),
		["renamed", "Task MP-2"],
	);
});

test("removeTaskFromCycleData changes and returns the object passed in (B-F006)", async () => {
	workspace([task("MP-1"), task("MP-2")]);
	const data = (await loadCycleData()) as CycleData;

	const returned = await removeTaskFromCycleData("MP-1", data);
	assert.equal(returned, data);
	assert.deepEqual(
		data.tasks.map((t) => t.id),
		["MP-2"],
	);
	assert.deepEqual(
		(await loadCycleData())?.tasks.map((t) => t.id),
		["MP-2"],
	);
});
