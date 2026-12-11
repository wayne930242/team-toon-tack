import "../../test-support/personal-home.js";
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { encode } from "@toon-format/toon";
import { openStore } from "@weihung1017/work-store";
import { storeDir } from "../personal-paths.js";
import { migrateToStore, recordOf } from "./migrate-store.js";
import { boardStore } from "./store.js";

const GAM_STATUSES = [
	{ id: "backlog", name: "Backlog", type: "backlog" },
	{ id: "todo", name: "Todo", type: "unstarted" },
	{ id: "in-progress", name: "In Progress", type: "started" },
	{ id: "in-review", name: "In Review", type: "started" },
	{ id: "done", name: "Done", type: "completed" },
	{ id: "canceled", name: "Canceled", type: "canceled" },
];

/** A ttt 3 board in a fresh project's `.ttt/local`, as game-doc-template has it. */
function legacyBoard(
	issues: Record<string, unknown>[],
	board: Record<string, unknown> = {},
) {
	const project = mkdtempSync(path.join(tmpdir(), "ttt-migrate-store-"));
	const dir = path.join(project, ".ttt");
	mkdirSync(path.join(dir, "local", "issues"), { recursive: true });
	writeFileSync(
		path.join(dir, "local", "board.toon"),
		encode({
			version: 1,
			team: { key: "GAM", name: "GAM" },
			next_number: issues.length + 1,
			statuses: GAM_STATUSES,
			labels: [],
			...board,
		}),
	);
	for (const issue of issues) {
		writeFileSync(
			path.join(dir, "local", "issues", `${issue.identifier}.toon`),
			encode(issue),
		);
	}
	return dir;
}

const GAM_1 = {
	identifier: "GAM-1",
	number: 1,
	title: "Agent system 重構：pi 優先、單一份提示詞、skill 瘦身",
	state: "Done",
	priority: 0,
	labels: [],
	assignee: "weihung",
	relations: [],
	comments: [
		{
			id: "4bbd7d2f-ea0b-4eab-bf49-2860516f0488",
			body: "agent-system-refactor @ 60fed13（本機，未 push）",
			user: "weihung",
			user_id: "weihung",
			created_at: "2026-12-05T06:37:48.799Z",
		},
		{
			id: "44b720e7-59c1-42b3-80fa-56a93e90d471",
			body: "## ✅ 開發完成\n\n已合併 main 5267518 並 push。",
			user: "weihung",
			user_id: "weihung",
			created_at: "2026-12-05T06:47:46.004Z",
		},
	],
	creator: "weihung",
	created_at: "2026-12-05T05:46:19.648Z",
	updated_at: "2026-12-05T06:47:46.004Z",
	completed_at: "2026-12-05T06:47:45.902Z",
};
const GAM_2 = {
	identifier: "GAM-2",
	number: 2,
	title: "generate_nav.py 不解析參數：--help 會直接重產首頁與側欄",
	state: "Todo",
	priority: 0,
	labels: [],
	assignee: "weihung",
	relations: [],
	comments: [],
	creator: "weihung",
	created_at: "2026-12-05T06:31:21.235Z",
	updated_at: "2026-12-05T06:31:21.235Z",
};

describe("ttt migrate --to-store", () => {
	test("the GAM board migrates by the mapping table into a new store", async () => {
		const dir = legacyBoard([GAM_1, GAM_2]);

		const summary = await migrateToStore({ baseDir: dir, user: "weihung" });

		expect(summary).toMatchObject({
			migrated: ["GAM-1", "GAM-2"],
			prefix: "GAM",
			next: 3,
			newStore: true,
		});
		const store = openStore(storeDir(dir));
		const info = store.info();
		expect(info?.prefix).toBe("GAM");
		expect(info?.next).toBe(3);
		expect(
			(info?.ext.ttt as { board: { statuses: unknown } }).board.statuses,
		).toEqual(GAM_STATUSES);

		const gam1 = store.get("GAM-1");
		expect(gam1).toMatchObject({
			alias: "GAM-1",
			aliases: [],
			created: GAM_1.created_at,
			by: { user: "weihung" },
			local: { state: "done", ended: GAM_1.completed_at, priority: "normal" },
			ext: { ttt: { status: "Done", assignee: "weihung", priority: 0 } },
		});
		// The issue's last change time, not the migration's
		expect(gam1?.updated).toBe(GAM_1.updated_at);
		expect(gam1?.ext?.ttt).not.toHaveProperty("updated_at");
		expect(gam1?.local.holder).toBeUndefined();
		expect(gam1?.local.notes).toEqual([
			{
				id: "4bbd7d2f-ea0b-4eab-bf49-2860516f0488",
				at: "2026-12-05T06:37:48.799Z",
				text: "agent-system-refactor @ 60fed13（本機，未 push）",
				by: { user: "weihung", name: "weihung" },
			},
			{
				id: "44b720e7-59c1-42b3-80fa-56a93e90d471",
				at: "2026-12-05T06:47:46.004Z",
				text: "## ✅ 開發完成\n\n已合併 main 5267518 並 push。",
				by: { user: "weihung", name: "weihung" },
			},
		]);
		const gam2 = store.get("GAM-2");
		expect(gam2?.local).toMatchObject({
			state: "open",
			for: { user: "weihung" },
		});
		expect(gam2?.local.ended).toBeUndefined();

		// The old board is kept aside, and ttt shows the issues as before
		expect(existsSync(path.join(dir, "local"))).toBe(false);
		expect(existsSync(path.join(dir, "local.migrated", "board.toon"))).toBe(
			true,
		);
		const issue = await boardStore(dir).issue("GAM-1");
		expect(issue).toMatchObject({
			identifier: "GAM-1",
			state: "Done",
			assignee: "weihung",
			completed_at: GAM_1.completed_at,
		});
		expect(issue?.comments.map((c) => c.id)).toEqual(
			GAM_1.comments.map((c) => c.id),
		);
		expect((await boardStore(dir).issue("2"))?.state).toBe("Todo");
	});

	test("a board migrating into a store sb made first keeps its prefix and puts the board's ids in aliases", async () => {
		const dir = legacyBoard([GAM_1, GAM_2]);
		const store = openStore(storeDir(dir));
		store.init({ root: path.dirname(dir), prefix: "L", next: 50 });

		const summary = await migrateToStore({ baseDir: dir, user: "weihung" });

		expect(summary).toMatchObject({ prefix: "L", newStore: false });
		expect(store.info()?.prefix).toBe("L");
		expect(store.info()?.next).toBe(52);
		const records = store.list().records;
		expect(records.map((r) => [r.alias, r.aliases])).toEqual(
			expect.arrayContaining([
				["L-50", ["GAM-1"]],
				["L-51", ["GAM-2"]],
			]),
		);
		// An old id still names its record
		expect((await boardStore(dir).issue("GAM-2"))?.identifier).toBe("L-51");
	});

	test("a rerun after a partial run keeps the remaining ids and skips the migrated ones", async () => {
		const dir = legacyBoard([GAM_1, GAM_2]);
		// An earlier run stored GAM-1 and stopped before GAM-2
		const store = openStore(storeDir(dir));
		store.init({ root: path.dirname(dir), prefix: "GAM", next: 1 });
		const first = store.create(
			"ttt",
			recordOf(GAM_1, "completed", new Map(), "weihung", []),
		);
		expect(first.alias).toBe("GAM-1");

		const summary = await migrateToStore({ baseDir: dir, user: "weihung" });

		expect(summary).toMatchObject({
			migrated: ["GAM-2"],
			skipped: ["GAM-1"],
			aliases: { "GAM-1": "GAM-1", "GAM-2": "GAM-2" },
			prefix: "GAM",
			next: 3,
			newStore: true,
		});
		expect(store.get("GAM-2")?.aliases).toEqual([]);
		expect(store.get("GAM-1")?.uid).toBe(first.uid);
	});

	test("an L board joining an L store sb made mints past the board's ids, so no old id names another record", async () => {
		const ids = ["L-1", "L-2", "L-3"];
		const dir = legacyBoard(
			ids.map((identifier, i) => ({
				...GAM_2,
				identifier,
				number: i + 1,
				title: `Old ${identifier}`,
			})),
			{ team: { key: "L", name: "Local" } },
		);
		const store = openStore(storeDir(dir));
		store.init({ root: path.dirname(dir), prefix: "L", next: 1 });
		store.create("pool", { local: { state: "open", title: "sb's own" } });

		const summary = await migrateToStore({ baseDir: dir, user: "weihung" });

		expect(summary).toMatchObject({ newStore: false, prefix: "L", next: 7 });
		expect(summary.aliases).toEqual({
			"L-1": "L-4",
			"L-2": "L-5",
			"L-3": "L-6",
		});
		// Every old id but L-1 (sb's record holds that alias) names its issue
		for (const old of ["L-2", "L-3"]) {
			expect((await boardStore(dir).issue(old))?.title).toBe(`Old ${old}`);
		}
	});

	test("an existing store with no records takes the board's key and keeps its ids", async () => {
		const dir = legacyBoard([GAM_1, GAM_2]);
		const store = openStore(storeDir(dir));
		store.init({ root: path.dirname(dir) });
		expect(store.info()?.prefix).toBe("L");

		const summary = await migrateToStore({ baseDir: dir, user: "weihung" });

		expect(summary).toMatchObject({
			newStore: true,
			prefix: "GAM",
			next: 3,
			aliases: { "GAM-1": "GAM-1", "GAM-2": "GAM-2" },
		});
		expect(store.get("GAM-1")?.aliases).toEqual([]);
	});

	test("started, canceled, and blocked issues: holder, ended, waits", async () => {
		const dir = legacyBoard([
			{
				...GAM_2,
				identifier: "GAM-1",
				number: 1,
				state: "In Progress",
				assignee: undefined,
				creator: undefined,
				relations: [{ type: "blocked_by", issue: "GAM-2" }],
				priority: 2,
				estimate: 3,
				labels: ["Bug"],
			},
			{
				...GAM_2,
				identifier: "GAM-2",
				number: 2,
				state: "Canceled",
				relations: [{ type: "blocks", issue: "GAM-1" }],
				updated_at: "2026-12-06T00:00:00.000Z",
			},
		]);

		await migrateToStore({ baseDir: dir, user: "lead" });

		const store = openStore(storeDir(dir));
		const one = store.get("GAM-1");
		const two = store.get("GAM-2");
		expect(one?.local).toMatchObject({
			state: "claimed",
			holder: { kind: "user", user: "lead" },
			waits: [`item:${two?.uid}`],
			priority: "high",
			points: 3,
		});
		expect(one?.ext?.ttt).toMatchObject({
			labels: ["Bug"],
			status: "In Progress",
		});
		expect(two?.local).toMatchObject({
			state: "dropped",
			ended: "2026-12-06T00:00:00.000Z",
		});
		expect(two?.local.waits).toBeUndefined();
	});

	test("no ttt 3 board: nothing to migrate", async () => {
		const project = mkdtempSync(path.join(tmpdir(), "ttt-migrate-store-"));
		const dir = path.join(project, ".ttt");
		mkdirSync(dir);
		await expect(migrateToStore({ baseDir: dir, user: "a" })).rejects.toThrow(
			"No ttt 3 local board",
		);
	});
});
