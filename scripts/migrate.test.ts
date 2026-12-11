import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { hostname } from "node:os";
import path from "node:path";
import { encode } from "@toon-format/toon";
import { EXIT_CODES } from "./lib/machine/index.js";
import { storeDir, workspaceFiles } from "./lib/personal-paths.js";
import {
	type LocalWorkspace,
	makeLocalWorkspace,
	readLocalIssue,
	readRecord,
	readToonFile,
	runLocal,
	workStore,
} from "./test-support/local-workspace.js";
import { fixtureConfig, fixtureLocal } from "./test-support/personal-home.js";

/** A file of the workspace's personal folder, beside the work store. */
function personalFile(ws: LocalWorkspace, name: string): string {
	return path.join(workspaceFiles(ws.dir).personal, name);
}

/** Remove a record from the store by hand, as a person deleting its file. */
function removeRecord(ws: LocalWorkspace, id: string) {
	rmSync(
		path.join(storeDir(ws.dir), "records", `${readRecord(ws, id).uid}.json`),
	);
}

interface RemoteIssue {
	id: string;
	state: string;
	title: string;
	parent?: string;
	comments?: string[];
	labelIds?: string[];
	priority?: number;
	assigneeId?: string;
	estimate?: number;
	createdAt?: string;
}

interface RemoteState {
	issues: Record<string, RemoteIssue>;
	labels?: { id: string; name: string }[];
	relations?: {
		id: string;
		issueId: string;
		relatedIssueId: string;
		type: string;
	}[];
}

function readRemoteState(ws: LocalWorkspace): RemoteState {
	return JSON.parse(readFileSync(ws.statePath, "utf8"));
}

const MUTATIONS = /Create|Update|Delete/;

/** Run with a Linear key so migrate reaches the fake Linear. */
function migrate(
	ws: LocalWorkspace,
	args: string[],
	env: Record<string, string> = {},
) {
	return runLocal(ws, "migrate.ts", ["--to", "linear", ...args], {
		LINEAR_API_KEY: "test-key",
		...env,
	});
}

/** Run `ttt` through its command entry (bin/cli.ts), as a user does. */
function ttt(
	ws: LocalWorkspace,
	args: string[],
	env: Record<string, string> = {},
) {
	return runLocal(ws, "../bin/cli.ts", args, env);
}

async function waitFor(ready: () => boolean, ms = 60_000): Promise<void> {
	const deadline = Date.now() + ms;
	while (!ready()) {
		if (Date.now() > deadline) throw new Error("timed out waiting");
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
}

/** Every file under `dir`, relative path to content. */
function filesUnder(dir: string): Record<string, string> {
	const list = (at: string): string[] =>
		readdirSync(at, { withFileTypes: true }).flatMap((e) =>
			e.isDirectory() ? list(path.join(at, e.name)) : [path.join(at, e.name)],
		);
	return Object.fromEntries(
		list(dir).map((f) => [path.relative(dir, f), readFileSync(f, "utf8")]),
	);
}

/**
 * Team ENG, Linear numbering from 2: local ENG-1 (sealed in order
 * app/2026-11-12-a) and ENG-2 (in review in app/2026-11-12-b) become Linear
 * ENG-2 and ENG-3, so an order renamed to the Linear ids names the board's
 * own ENG-2.
 */
async function ordersBoard() {
	const ws = await makeLocalWorkspace(["--team", "ENG"]);
	writeFileSync(ws.statePath, JSON.stringify({ issues: {}, nextNumber: 2 }));
	const order = "app/2026-11-12-a";
	const other = "app/2026-11-12-b";
	const steps: [string, string[]][] = [
		["create.ts", ["-t", "One", "-a", "alice"]],
		["create.ts", ["-t", "Two", "-a", "alice"]],
		["order.ts", ["open", order]],
		["claim.ts", ["ENG-1", "--order", order]],
		[
			"order.ts",
			["set", order, "ENG-1", "--head", "abc1234", "--review", "P0/P1=0"],
		],
		["order.ts", ["review", order, "ENG-1"]],
		["order.ts", ["seal", order, "--gated-head", "abc1234"]],
		["order.ts", ["open", other]],
		["claim.ts", ["ENG-2", "--order", other]],
		["order.ts", ["review", other, "ENG-2"]],
	];
	for (const [script, args] of steps) {
		const result = await runLocal(ws, script, args);
		expect(result.exitCode, `${script}: ${result.stderr}`).toBe(0);
	}
	return {
		ws,
		order,
		other,
		orderFile: path.join(ws.dir, "orders", "app", "2026-11-12-a.toon"),
		otherFile: path.join(ws.dir, "orders", "app", "2026-11-12-b.toon"),
		issueStatus: (id: string) => readLocalIssue(ws, id).state,
		ticketsOf: (file: string) =>
			readToonFile<{ tickets: { id: string }[] }>(file).tickets.map(
				(t) => t.id,
			),
		sourceType: () =>
			readToonFile<{ source: { type: string } }>(fixtureConfig(ws.dir)).source
				.type,
	};
}

/**
 * Board: MP-1 parent (Todo, Bug, urgent, estimate 3), MP-2 its child
 * (In Progress, one comment), MP-3 blocked by MP-2, MP-4 canceled.
 */
async function seededBoard(): Promise<LocalWorkspace> {
	const ws = await makeLocalWorkspace(["--labels", "Bug,Feature"]);
	const steps: [string, string[]][] = [
		[
			"create.ts",
			[
				"-t",
				"Parent",
				"-l",
				"Bug",
				"-p",
				"1",
				"-a",
				"alice",
				"--estimate",
				"3",
				"-s",
				"Todo",
			],
		],
		["create.ts", ["-t", "Child", "--parent", "MP-1", "-s", "In Progress"]],
		["create.ts", ["-t", "Blocked", "-l", "Feature"]],
		["create.ts", ["-t", "Dropped"]],
		["comment.ts", ["MP-2", "-m", "first note\nsecond line"]],
		["edit.ts", ["MP-3", "--blocked-by", "MP-2"]],
		["cancel.ts", ["MP-4", "-y"]],
	];
	for (const [script, args] of steps) {
		const result = await runLocal(ws, script, args);
		if (result.exitCode !== 0) {
			throw new Error(
				`${script} ${args.join(" ")}: ${result.stdout}\n${result.stderr}`,
			);
		}
	}
	return ws;
}

describe("ttt migrate --to linear", () => {
	test("--dry-run plans every issue and sends no mutation", async () => {
		const ws = await seededBoard();

		const result = await migrate(ws, ["--dry-run"]);

		expect(result.exitCode).toBe(0);
		for (const id of ["MP-1", "MP-2", "MP-3", "MP-4"]) {
			expect(result.stdout).toContain(id);
		}
		expect(result.stdout).toContain("Dry run");
		expect(result.requests.filter((r) => MUTATIONS.test(r.name))).toEqual([]);
		expect(Object.keys(readRemoteState(ws).issues)).toEqual([]);
		const config = readToonFile<{ source: { type: string } }>(
			fixtureConfig(ws.dir),
		);
		expect(config.source.type).toBe("local");
	}, 60_000);

	test("creates every issue with its fields, then switches the source", async () => {
		const ws = await seededBoard();

		const result = await migrate(ws, []);

		expect(result.exitCode).toBe(0);
		const remote = readRemoteState(ws);
		const byTitle = Object.fromEntries(
			Object.entries(remote.issues).map(([key, issue]) => [
				issue.title,
				{ key, ...issue },
			]),
		);
		expect(Object.keys(byTitle).sort()).toEqual([
			"Blocked",
			"Child",
			"Dropped",
			"Parent",
		]);
		expect(byTitle.Parent.state).toBe("s-todo");
		expect(byTitle.Parent.priority).toBe(1);
		expect(byTitle.Parent.estimate).toBe(3);
		expect(byTitle.Parent.assigneeId).toBe("u-alice");
		const bug = remote.labels?.find((l) => l.name === "Bug");
		expect(bug).toBeDefined();
		expect(byTitle.Parent.labelIds).toEqual([bug?.id as string]);
		expect(byTitle.Child.state).toBe("s-progress");
		expect(byTitle.Child.parent).toBe(byTitle.Parent.key);
		expect(byTitle.Child.comments?.length).toBe(1);
		expect(byTitle.Child.comments?.[0]).toContain("first note\nsecond line");
		expect(byTitle.Dropped.state).toBe("s-canceled");
		expect(remote.relations).toEqual([
			expect.objectContaining({
				issueId: byTitle.Child.id,
				relatedIssueId: byTitle.Blocked.id,
				type: "blocks",
			}),
		]);

		const mapping = readToonFile<{
			issues: { local: string; identifier: string }[];
		}>(personalFile(ws, "migration-linear.toon"));
		expect(mapping.issues.map((e) => e.local)).toEqual([
			"MP-1",
			"MP-2",
			"MP-3",
			"MP-4",
		]);
		expect(mapping.issues[0].identifier).toBe(byTitle.Parent.key);

		const config = readToonFile<{
			source: { type: string };
			teams: Record<string, { id: string }>;
		}>(fixtureConfig(ws.dir));
		expect(config.source.type).toBe("linear");
		expect(Object.values(config.teams).map((t) => t.id)).toEqual(["team-dev"]);
		// The records stay in the store: the live ones bound to their Linear
		// issue, the store bound to the team, its local ids moved off ENG's key
		const store = workStore(ws);
		expect(store.info()?.binding).toEqual({
			source: "linear",
			targets: [byTitle.Parent.key.split("-")[0]],
		});
		expect(readRecord(ws, "MP-1").remote).toMatchObject({
			source: "linear",
			id: byTitle.Parent.key,
		});
	}, 60_000);

	test("a failed run keeps the local source and a rerun finishes without duplicates", async () => {
		const ws = await seededBoard();
		const titles = () =>
			Object.values(readRemoteState(ws).issues)
				.map((i) => i.title)
				.sort();
		const sourceType = () =>
			readToonFile<{ source: { type: string } }>(fixtureConfig(ws.dir)).source
				.type;

		// Killed after Linear stored "Child", before the run could record it
		const crashed = await migrate(ws, [], {
			MOCK_LINEAR_CRASH_AFTER_CREATE: "Child",
		});
		expect(crashed.exitCode).not.toBe(0);
		expect(sourceType()).toBe("local");
		expect(titles()).toEqual(["Child", "Parent"]);

		// Linear refuses "Dropped": the run stops and says how to go on
		const refused = await migrate(ws, [], {
			MOCK_LINEAR_FAIL_CREATE: "Dropped",
		});
		expect(refused.exitCode).toBe(EXIT_CODES.refused);
		expect(refused.stderr).toContain("rerun");
		expect(sourceType()).toBe("local");
		expect(titles()).toEqual(["Blocked", "Child", "Parent"]);
		expect(
			refused.requests.filter((r) => r.name === "createIssue").length,
		).toBe(2);

		const finished = await migrate(ws, []);
		expect(finished.exitCode).toBe(0);
		expect(sourceType()).toBe("linear");
		const remote = readRemoteState(ws);
		expect(titles()).toEqual(["Blocked", "Child", "Dropped", "Parent"]);
		expect(remote.relations?.length).toBe(1);
		const child = Object.values(remote.issues).find((i) => i.title === "Child");
		expect(child?.comments?.length).toBe(1);
		expect(remote.labels?.map((l) => l.name).sort()).toEqual([
			"Bug",
			"Feature",
		]);
		expect(
			finished.requests.filter((r) => r.name === "createIssue").length,
		).toBe(1);

		// Done: a third run creates nothing
		const third = await migrate(ws, []);
		expect(third.exitCode).not.toBe(0);
		expect(third.requests.filter((r) => MUTATIONS.test(r.name))).toEqual([]);
	}, 90_000);

	test("a rerun carries local edits made to issues an earlier run created", async () => {
		const ws = await seededBoard();
		const failed = await migrate(ws, [], {
			MOCK_LINEAR_FAIL_CREATE: "Dropped",
		});
		expect(failed.exitCode).toBe(EXIT_CODES.refused);

		// Between the runs: edits through ttt, and a parent set by hand
		for (const [script, args] of [
			[
				"edit.ts",
				[
					"MP-1",
					"-t",
					"Parent v2",
					"-l",
					"Feature",
					"--estimate",
					"5",
					"--no-interactive",
				],
			],
			["assign.ts", ["MP-3", "-a", "alice"]],
			["cancel.ts", ["MP-3", "-y"]],
		] as [string, string[]][]) {
			const result = await runLocal(ws, script, args);
			expect(result.exitCode, `${script}: ${result.stderr}`).toBe(0);
		}
		// An edit only the store's file holds: MP-3 under MP-1
		const parentUid = readRecord(ws, "MP-1").uid;
		workStore(ws).transact(readRecord(ws, "MP-3").uid, "ttt", (r) => {
			r.ext = { ...r.ext, ttt: { ...r.ext?.ttt, parent: parentUid } };
			return r;
		});

		const finished = await migrate(ws, []);

		expect(finished.exitCode, finished.stderr).toBe(0);
		const remote = readRemoteState(ws);
		const key = (title: string) =>
			Object.entries(remote.issues).find(([, i]) => i.title === title)?.[0];
		expect(key("Parent"), "the old title is gone").toBeUndefined();
		const parent = remote.issues[key("Parent v2") as string];
		const feature = remote.labels?.find((l) => l.name === "Feature");
		expect(parent.labelIds).toEqual([feature?.id as string]);
		expect(parent.estimate).toBe(5);
		const moved = remote.issues[key("Blocked") as string];
		expect(moved.assigneeId).toBe("u-alice");
		expect(moved.state).toBe("s-canceled");
		expect(moved.parent).toBe(key("Parent v2"));
		// Child was not edited: its only update sets the parent, which the
		// failed run had not reached
		const childId = remote.issues[key("Child") as string].id;
		expect(
			finished.requests
				.filter((r) => r.name === "updateIssue" && r.variables.id === childId)
				.map((r) => Object.keys(r.variables.input as object)),
		).toEqual([["parentId"]]);
	}, 90_000);

	test("a rerun skips a relation whose issue left the board before it was created", async () => {
		const ws = await seededBoard();
		// Linear refuses MP-3, which MP-2 blocks; then MP-3 is removed by hand
		const failed = await migrate(ws, [], {
			MOCK_LINEAR_FAIL_CREATE: "Blocked",
		});
		expect(failed.exitCode).toBe(EXIT_CODES.refused);
		removeRecord(ws, "MP-3");

		const result = await migrate(ws, []);

		expect(result.exitCode, result.stderr).toBe(0);
		expect(result.stdout).toContain("MP-2 blocks MP-3");
		expect(readRemoteState(ws).relations ?? []).toEqual([]);
		expect(
			Object.values(readRemoteState(ws).issues)
				.map((i) => i.title)
				.sort(),
		).toEqual(["Child", "Dropped", "Parent"]);
	}, 60_000);

	test("a rerun takes a label someone made in Linear after the first run missed it", async () => {
		const ws = await seededBoard();
		const failed = await migrate(ws, [], {
			MOCK_LINEAR_FAIL_CREATE: "Feature",
		});
		expect(failed.exitCode).toBe(EXIT_CODES.refused);
		const state = readRemoteState(ws);
		state.labels = [
			...(state.labels ?? []),
			{ id: "by-hand", name: "feature" },
		];
		writeFileSync(ws.statePath, JSON.stringify(state));

		const result = await migrate(ws, []);

		expect(result.exitCode, result.stderr).toBe(0);
		const remote = readRemoteState(ws);
		expect(remote.labels?.map((l) => l.name).sort()).toEqual([
			"Bug",
			"feature",
		]);
		const blocked = Object.values(remote.issues).find(
			(i) => i.title === "Blocked",
		);
		expect(blocked?.labelIds).toEqual(["by-hand"]);
	}, 60_000);

	test("the plan names what Linear sets itself and flags a name two Linear users share", async () => {
		const ws = await seededBoard();
		const twin = { MOCK_LINEAR_DUPLICATE_USER: "Alice" };

		const plan = await migrate(ws, ["--dry-run"], twin);

		expect(plan.exitCode, plan.stderr).toBe(0);
		expect(plan.stdout).toContain("creator");
		expect(plan.stdout).toContain("MP-4"); // canceled_at
		expect(plan.stdout).toMatch(
			/Alice.*alice@example\.com.*alice2@example\.com/,
		);
		const result = await migrate(ws, [], twin);
		expect(result.exitCode, result.stderr).toBe(0);
		const parent = Object.values(readRemoteState(ws).issues).find(
			(i) => i.title === "Parent",
		);
		expect(parent?.assigneeId).toBeUndefined();
	}, 60_000);

	test("an estimate off the team's scale is named in the plan and left out", async () => {
		const ws = await makeLocalWorkspace();
		for (const [title, estimate] of [
			["Fits", "3"],
			["Too big", "8"],
		]) {
			const result = await runLocal(ws, "create.ts", [
				"-t",
				title,
				"--estimate",
				estimate,
			]);
			expect(result.exitCode, result.stderr).toBe(0);
		}
		// Linear scale 1-5
		const scale = { MOCK_LINEAR_ESTIMATION: "linear" };

		const plan = await migrate(ws, ["--dry-run"], scale);
		expect(plan.exitCode, plan.stderr).toBe(0);
		expect(plan.stdout).toContain("MP-2 (8)");
		expect(plan.stdout).not.toContain("MP-1 (3)");

		const result = await migrate(ws, [], scale);
		expect(result.exitCode, result.stderr).toBe(0);
		const byTitle = Object.fromEntries(
			Object.values(readRemoteState(ws).issues).map((i) => [i.title, i]),
		);
		expect(byTitle.Fits.estimate).toBe(3);
		expect(byTitle["Too big"].estimate).toBeUndefined();
		// The board keeps it
		expect(readLocalIssue(ws, "MP-2").estimate).toBe(8);
	}, 60_000);

	test("open work orders move to the Linear ids, so order commands leave Linear's own MP-1 alone", async () => {
		const ws = await makeLocalWorkspace();
		// The workspace already has issues of its own under the same key
		writeFileSync(
			ws.statePath,
			JSON.stringify({
				issues: {
					"MP-1": { state: "s-review", title: "Someone else's MP-1" },
					"MP-2": { state: "s-review", title: "Someone else's MP-2" },
				},
			}),
		);
		const order = "app/2026-11-12-a";
		const steps: [string, string[]][] = [
			["create.ts", ["-t", "One", "-a", "alice"]],
			["create.ts", ["-t", "Two", "-a", "alice"]],
			["order.ts", ["open", order]],
			["claim.ts", ["MP-1", "MP-2", "--order", order]],
			["order.ts", ["review", order, "MP-1", "MP-2"]],
		];
		for (const [script, args] of steps) {
			const result = await runLocal(ws, script, args);
			expect(result.exitCode, `${script}: ${result.stderr}`).toBe(0);
		}

		const result = await migrate(ws, []);
		expect(result.exitCode, result.stderr).toBe(0);

		const mapping = readToonFile<{
			issues: { local: string; identifier: string }[];
		}>(personalFile(ws, "migration-linear.toon"));
		const linearId = (local: string) =>
			mapping.issues.find((e) => e.local === local)?.identifier as string;
		const orderFile = path.join(ws.dir, "orders", "app", "2026-11-12-a.toon");
		const stored = readToonFile<{
			tickets: { id: string }[];
			log: { event: string }[];
		}>(orderFile);
		expect(stored.tickets.map((t) => t.id)).toEqual([
			linearId("MP-1"),
			linearId("MP-2"),
		]);
		expect(stored.log.at(-1)?.event).toContain(`MP-1 → ${linearId("MP-1")}`);

		// The integrator closes the batch, now against Linear
		const linear = { LINEAR_API_KEY: "test-key" };
		for (const args of [
			[
				"set",
				order,
				linearId("MP-1"),
				"--head",
				"abc1234",
				"--review",
				"P0/P1=0",
			],
			[
				"set",
				order,
				linearId("MP-2"),
				"--head",
				"abc1234",
				"--review",
				"P0/P1=0",
			],
			["seal", order, "--gated-head", "abc1234"],
			["close", order, "--merged", "def5678"],
		]) {
			const run = await runLocal(ws, "order.ts", args, linear);
			expect(run.exitCode, `${run.stdout}\n${run.stderr}`).toBe(0);
		}

		const remote = readRemoteState(ws);
		for (const id of ["MP-1", "MP-2"]) {
			expect(remote.issues[id].state).toBe("s-review");
			expect(remote.issues[id].comments ?? []).toEqual([]);
			const migrated = remote.issues[linearId(id)];
			expect(migrated.state).toBe("s-done");
			expect(migrated.comments?.at(-1)).toContain(
				`**Work order:** \`${order}\``,
			);
		}
	}, 90_000);

	test("cycle.toon moves each ticket to its own Linear id when the new ids overlap the old ones (A-F016)", async () => {
		// Local ENG-1 and ENG-2 become Linear ENG-2 and ENG-3
		const ws = await makeLocalWorkspace(["--team", "ENG"]);
		writeFileSync(ws.statePath, JSON.stringify({ issues: {}, nextNumber: 2 }));
		const steps: [string, string[]][] = [
			["create.ts", ["-t", "One"]],
			["create.ts", ["-t", "Two"]],
			["estimate.ts", ["ENG-1", "3"]],
			["estimate.ts", ["ENG-2", "5"]],
		];
		for (const [script, args] of steps) {
			const result = await runLocal(ws, script, args);
			expect(result.exitCode, `${script}: ${result.stderr}`).toBe(0);
		}
		const cyclePath = path.join(ws.dir, "cycle.toon");
		const before = readToonFile<{ tasks: Record<string, unknown>[] }>(
			cyclePath,
		);
		for (const t of before.tasks) t.branch = `feat/${String(t.title)}`;
		writeFileSync(cyclePath, encode(before));

		const result = await migrate(ws, []);
		expect(result.exitCode, result.stderr).toBe(0);

		const mapping = readToonFile<{
			issues: { local: string; identifier: string }[];
		}>(personalFile(ws, "migration-linear.toon"));
		expect(mapping.issues.map((e) => [e.local, e.identifier])).toEqual([
			["ENG-1", "ENG-2"],
			["ENG-2", "ENG-3"],
		]);
		const after = readToonFile<{
			tasks: {
				id: string;
				title: string;
				sourceType: string;
				branch?: string;
				estimate?: { hours: number };
			}[];
		}>(cyclePath);
		expect(
			after.tasks
				.map((t) => [t.id, t.title, t.sourceType, t.estimate?.hours, t.branch])
				.sort(),
		).toEqual([
			["ENG-2", "One", "linear", 3, "feat/One"],
			["ENG-3", "Two", "linear", 5, "feat/Two"],
		]);
	}, 60_000);

	test("a migration cycle.toon refuses leaves work orders, cycle.toon, and the config as they were; the rerun reuses the issues (A-F017)", async () => {
		// Local ENG-1 and ENG-2 become Linear ENG-2 and ENG-3, but cycle.toon
		// also holds an ENG-3 this migration does not move
		const ws = await makeLocalWorkspace(["--team", "ENG"]);
		writeFileSync(ws.statePath, JSON.stringify({ issues: {}, nextNumber: 2 }));
		const order = "app/2026-11-12-a";
		const steps: [string, string[]][] = [
			["create.ts", ["-t", "One", "-a", "alice"]],
			["create.ts", ["-t", "Two", "-a", "alice"]],
			["order.ts", ["open", order]],
			["claim.ts", ["ENG-1", "--order", order]],
		];
		for (const [script, args] of steps) {
			const result = await runLocal(ws, script, args);
			expect(result.exitCode, `${script}: ${result.stderr}`).toBe(0);
		}
		const cyclePath = path.join(ws.dir, "cycle.toon");
		const cycle = readToonFile<{ tasks: Record<string, unknown>[] }>(cyclePath);
		const stale = {
			...cycle.tasks[0],
			id: "ENG-3",
			title: "Not on the board",
			sourceType: "linear",
			localStatus: "pending",
		};
		writeFileSync(
			cyclePath,
			encode({ ...cycle, tasks: [...cycle.tasks, stale] }),
		);
		const files = () => {
			const ordersDir = path.join(ws.dir, "orders");
			const list = (dir: string): string[] =>
				readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
					e.isDirectory()
						? list(path.join(dir, e.name))
						: [path.join(dir, e.name)],
				);
			return Object.fromEntries(
				[
					...list(ordersDir),
					cyclePath,
					fixtureConfig(ws.dir),
					fixtureLocal(ws.dir),
				].map((f) => [path.relative(ws.dir, f), readFileSync(f, "utf8")]),
			);
		};
		const before = files();

		const refused = await migrate(ws, []);
		expect(refused.exitCode).toBe(EXIT_CODES.refused);
		expect(refused.stderr).toContain(
			"ENG-2 would take the id ENG-3, which another ticket in cycle.toon holds",
		);
		expect(refused.stderr).toContain("rerun");
		expect(files()).toEqual(before);
		// Nor is any command blocked: the refused run left no marker
		expect(existsSync(path.join(ws.dir, "migration.toon"))).toBe(false);

		// With the stale ENG-3 gone, the rerun finishes on the issues it made
		writeFileSync(cyclePath, encode(cycle));
		const rerun = await migrate(ws, []);
		expect(rerun.exitCode, rerun.stderr).toBe(0);
		expect(rerun.requests.filter((r) => r.name === "createIssue")).toEqual([]);
		const stored = readToonFile<{ tickets: { id: string }[] }>(
			path.join(ws.dir, "orders", "app", "2026-11-12-a.toon"),
		);
		expect(stored.tickets.map((t) => t.id)).toEqual(["ENG-2"]);
		expect(
			readToonFile<{ tasks: { id: string; title: string }[] }>(cyclePath)
				.tasks.map((t) => [t.id, t.title])
				.sort(),
		).toEqual([
			["ENG-2", "One"],
			["ENG-3", "Two"],
		]);
	}, 90_000);

	test("a migration that stopped between the work orders and config.toon blocks every write until its rerun finishes it (A-F018)", async () => {
		const {
			ws,
			order,
			orderFile,
			otherFile,
			issueStatus,
			ticketsOf,
			sourceType,
		} = await ordersBoard();
		expect([issueStatus("ENG-1"), issueStatus("ENG-2")]).toEqual([
			"In Review",
			"In Review",
		]);

		// The run dies after the work orders took the Linear ids, before
		// config.toon names Linear
		const crashed = await migrate(ws, [], {
			MOCK_CRASH_BEFORE_WRITE: "local.toon",
		});
		expect(crashed.exitCode).toBe(137);
		expect([ticketsOf(orderFile), ticketsOf(otherFile)]).toEqual([
			["ENG-2"],
			["ENG-3"],
		]);
		expect(sourceType()).toBe("local");

		const files = () => filesUnder(ws.dir);
		const before = files();
		// order close would complete the board's own ENG-2 by the renamed id
		const close = await runLocal(ws, "order.ts", [
			"close",
			order,
			"--merged",
			"def5678",
		]);
		expect(close.exitCode, close.stdout).not.toBe(0);
		expect(close.stdout + close.stderr).toContain("ttt migrate --to linear");
		for (const [script, args] of [
			["estimate.ts", ["ENG-2", "1"]],
			["create.ts", ["-t", "Three"]],
			["order.ts", ["drop", order, "ENG-2", "--reason", "probe"]],
		] as [string, string[]][]) {
			const refused = await runLocal(ws, script, args);
			expect(refused.exitCode, `${script}: ${refused.stdout}`).not.toBe(0);
			expect(refused.stdout + refused.stderr).toContain(
				"ttt migrate --to linear",
			);
		}
		expect(files()).toEqual(before);
		expect([issueStatus("ENG-1"), issueStatus("ENG-2")]).toEqual([
			"In Review",
			"In Review",
		]);
		// Reading still works (cycle.toon moved first: ENG-1 is ENG-2 there)
		const show = await runLocal(ws, "show.ts", ["ENG-2"]);
		expect(show.exitCode, show.stderr).toBe(0);

		// The rerun finishes the switch from the marker and removes it; a new
		// plan would refuse the order naming ENG-3, which the board lacks
		const rerun = await migrate(ws, []);
		expect(rerun.exitCode, rerun.stderr).toBe(0);
		expect(rerun.requests.filter((r) => r.name === "createIssue")).toEqual([]);
		expect(sourceType()).toBe("linear");
		expect(existsSync(path.join(ws.dir, "migration.toon"))).toBe(false);
		expect([ticketsOf(orderFile), ticketsOf(otherFile)]).toEqual([
			["ENG-2"],
			["ENG-3"],
		]);
		expect(
			readToonFile<{ tasks: { id: string; title: string }[] }>(
				path.join(ws.dir, "cycle.toon"),
			)
				.tasks.map((t) => [t.id, t.title])
				.sort(),
		).toEqual([
			["ENG-2", "One"],
			["ENG-3", "Two"],
		]);
	}, 120_000);

	test("pre-3.21 switch record stays intact and explains recovery with the originating version", async () => {
		const ws = await makeLocalWorkspace();
		const marker = path.join(ws.dir, "migration.toon");
		const record = encode({ to: "linear", switch: { team: "ENG" } });
		writeFileSync(marker, record);
		const r = await ttt(ws, ["migrate", "--to", "linear"]);
		expect(r.exitCode).toBe(1);
		expect(r.stderr).toMatch(/previous.*version|version.*started/i);
		expect(r.stderr).toContain("ttt migrate --to linear");
		expect(r.stderr).toContain("trusted");
		expect(r.requests).toEqual([]);
		expect(readFileSync(marker, "utf8")).toBe(record);
	});
	test("a migration that stopped after config.toon switched still blocks writes; its rerun only removes the marker (A-F018)", async () => {
		const ws = await makeLocalWorkspace();
		for (const title of ["One", "Two"]) {
			const created = await runLocal(ws, "create.ts", ["-t", title]);
			expect(created.exitCode, created.stderr).toBe(0);
		}
		const crashed = await migrate(ws, [], {
			MOCK_CRASH_AFTER_WRITE: "config.toon",
		});
		expect(crashed.exitCode).toBe(137);
		const config = readToonFile<{ source: { type: string } }>(
			fixtureConfig(ws.dir),
		);
		expect(config.source.type).toBe("linear");
		const marker = path.join(ws.dir, "migration.toon");
		expect(existsSync(marker)).toBe(true);
		const privatePlan = path.join(
			path.dirname(fixtureConfig(ws.dir)),
			"migration.json",
		);
		expect(existsSync(privatePlan)).toBe(true);
		const savedPlan = readFileSync(privatePlan);
		rmSync(privatePlan);
		const refused = await migrate(ws, []);
		expect(refused.exitCode).toBe(1);
		expect(refused.requests).toEqual([]);
		writeFileSync(privatePlan, savedPlan, { mode: 0o600 });
		expect(readFileSync(marker, "utf8")).not.toContain("current_user");
		const linear = { LINEAR_API_KEY: "test-key" };
		const estimate = await runLocal(ws, "estimate.ts", ["ENG-1", "2"], linear);
		expect(estimate.exitCode).not.toBe(0);
		expect(estimate.stdout + estimate.stderr).toContain(
			"ttt migrate --to linear",
		);

		const rerun = await migrate(ws, []);
		expect(rerun.exitCode, rerun.stderr).toBe(0);
		expect(rerun.requests.filter((r) => MUTATIONS.test(r.name))).toEqual([]);
		expect(existsSync(marker)).toBe(false);
		const mapping = readToonFile<{ finished_at?: string }>(
			personalFile(ws, "migration-linear.toon"),
		);
		expect(mapping.finished_at).toBeDefined();
		const after = await runLocal(ws, "estimate.ts", ["ENG-1", "2"], linear);
		expect(after.exitCode, after.stderr).toBe(0);
	}, 90_000);

	test("a write command already running when migrate starts refuses the migration, and it finishes on the board's ids (A-F018b)", async () => {
		const b = await ordersBoard();
		const signal = path.join(b.ws.project, "close-paused");
		const gate = path.join(b.ws.project, "close-go");
		// order close has read the local config; it waits before it reads
		// the order, as a slow close would
		const closing = ttt(
			b.ws,
			["order", "close", b.order, "--merged", "def5678"],
			{
				MOCK_PAUSE_BEFORE_READ: "2026-11-12-a.toon",
				MOCK_PAUSE_SIGNAL: signal,
				MOCK_PAUSE_GATE: gate,
			},
		);
		await waitFor(() => existsSync(signal));
		const before = filesUnder(b.ws.dir);

		const refused = await migrate(b.ws, []);
		expect(refused.exitCode, refused.stdout).toBe(EXIT_CODES.conflict);
		expect(refused.stdout + refused.stderr).toContain("ttt order close");
		expect(refused.requests).toEqual([]);
		expect(filesUnder(b.ws.dir)).toEqual(before);

		writeFileSync(gate, "");
		const closed = await closing;
		expect(closed.exitCode, closed.stdout + closed.stderr).toBe(0);
		expect([b.issueStatus("ENG-1"), b.issueStatus("ENG-2")]).toEqual([
			"Done",
			"In Review",
		]);
		expect(readdirSync(path.join(b.ws.dir, "leases"))).toEqual([]);

		// With the close finished, the migration runs
		const after = await migrate(b.ws, []);
		expect(after.exitCode, after.stderr).toBe(0);
		expect(b.sourceType()).toBe("linear");
	}, 120_000);

	test("a lease of a running command refuses the migration and changes nothing; one whose process is gone is ignored", async () => {
		const ws = await makeLocalWorkspace();
		const created = await runLocal(ws, "create.ts", ["-t", "One"]);
		expect(created.exitCode, created.stderr).toBe(0);
		const leases = path.join(ws.dir, "leases");
		mkdirSync(leases);
		const lease = (pid: number) => {
			const file = path.join(leases, `${pid}.test.toon`);
			writeFileSync(
				file,
				encode({
					pid,
					host: hostname(),
					command: "claim MP-1",
					started_at: new Date().toISOString(),
				}),
			);
			return file;
		};
		// This test's own process: alive
		const live = lease(process.pid);
		const before = filesUnder(ws.dir);
		const refused = await migrate(ws, []);
		expect(refused.exitCode, refused.stdout).toBe(EXIT_CODES.conflict);
		expect(refused.stdout + refused.stderr).toContain("ttt claim MP-1");
		expect(refused.requests).toEqual([]);
		expect(filesUnder(ws.dir)).toEqual(before);

		rmSync(live);
		const stale = lease(spawnSync("true").pid as number);
		const run = await migrate(ws, []);
		expect(run.exitCode, run.stderr).toBe(0);
		expect(existsSync(stale)).toBe(false);
		expect(
			readToonFile<{ source: { type: string } }>(fixtureConfig(ws.dir)).source
				.type,
		).toBe("linear");
	}, 90_000);

	test("a run stopped by a signal before it planned its switch removes its marker; one a killed run left is safe to rerun (R9C-F001)", async () => {
		const ws = await makeLocalWorkspace();
		const created = await runLocal(ws, "create.ts", ["-t", "One"]);
		expect(created.exitCode, created.stderr).toBe(0);
		const marker = path.join(ws.dir, "migration.toon");
		for (const [signal, code] of [
			["SIGINT", 130],
			["SIGTERM", 143],
		] as const) {
			// Paused once its marker is written, as it reads config.toon
			const paused = path.join(ws.project, `paused-${signal}`);
			const running = migrate(ws, [], {
				MOCK_PAUSE_BEFORE_READ: "config.toon",
				MOCK_PAUSE_SIGNAL: paused,
				MOCK_PAUSE_GATE: path.join(ws.project, "never"),
			});
			await waitFor(
				() => existsSync(paused) && readFileSync(paused, "utf8") !== "",
			);
			expect(existsSync(marker)).toBe(true);
			process.kill(Number(readFileSync(paused, "utf8")), signal);
			const stopped = await running;
			expect(stopped.exitCode, signal).toBe(code);
			expect(existsSync(marker), signal).toBe(false);
		}
		const estimate = await runLocal(ws, "estimate.ts", ["MP-1", "2"]);
		expect(estimate.exitCode, estimate.stderr).toBe(0);

		// A run killed outright leaves its marker without a plan
		writeFileSync(
			marker,
			encode({
				to: "linear",
				marked_at: new Date().toISOString(),
				pid: spawnSync("true").pid as number,
				host: hostname(),
			}),
		);
		const refused = await runLocal(ws, "estimate.ts", ["MP-1", "3"]);
		expect(refused.exitCode).not.toBe(0);
		expect(refused.stdout + refused.stderr).toContain(
			"nothing of the switch was written",
		);
		expect(refused.stdout + refused.stderr).toContain("either is safe");
		// The rerun starts over under its own marker and finishes
		const rerun = await migrate(ws, []);
		expect(rerun.exitCode, rerun.stderr).toBe(0);
		expect(existsSync(marker)).toBe(false);
		expect(
			readToonFile<{ source: { type: string } }>(fixtureConfig(ws.dir)).source
				.type,
		).toBe("linear");
	}, 90_000);

	test("init refuses while a migration is unfinished; the rerun renames the work orders the crash left (A-F019)", async () => {
		const b = await ordersBoard();
		// The run dies once cycle.toon moved, before any work order is renamed
		const crashed = await migrate(b.ws, [], {
			MOCK_CRASH_AFTER_WRITE: "cycle.toon",
		});
		expect(crashed.exitCode).toBe(137);
		// The crash left cycle.toon's lock, stale after 30 s: gone sooner here
		rmSync(path.join(b.ws.dir, "cycle.toon.lock"));
		expect([b.ticketsOf(b.orderFile), b.ticketsOf(b.otherFile)]).toEqual([
			["ENG-1"],
			["ENG-2"],
		]);
		const before = filesUnder(b.ws.dir);
		const linear = { LINEAR_API_KEY: "test-key" };
		const init = ["init", "--source", "linear", "--force", "-y"];
		const refused = await ttt(b.ws, init, linear);
		expect(refused.exitCode, refused.stdout).not.toBe(0);
		expect(refused.stdout + refused.stderr).toContain(
			"ttt migrate --to linear",
		);
		// The init script run on its own refuses at its config write
		const direct = await runLocal(b.ws, "init.ts", init.slice(1), linear);
		expect(direct.exitCode, direct.stdout).not.toBe(0);
		expect(filesUnder(b.ws.dir)).toEqual(before);
		expect(b.sourceType()).toBe("local");

		const rerun = await migrate(b.ws, []);
		expect(rerun.exitCode, rerun.stderr).toBe(0);
		expect(rerun.requests.filter((r) => MUTATIONS.test(r.name))).toEqual([]);
		expect([b.ticketsOf(b.orderFile), b.ticketsOf(b.otherFile)]).toEqual([
			["ENG-2"],
			["ENG-3"],
		]);
		expect(b.sourceType()).toBe("linear");
		expect(existsSync(path.join(b.ws.dir, "migration.toon"))).toBe(false);
	}, 120_000);

	test("a rerun keeps current_user as the run mapped it, though local.toon switched before the crash (A-F020)", async () => {
		const ws = await makeLocalWorkspace();
		const created = await runLocal(ws, "create.ts", ["-t", "One"]);
		expect(created.exitCode, created.stderr).toBe(0);
		// The board knows Alice as `lead`; Linear knows her as alice
		const configPath = fixtureConfig(ws.dir);
		const localPath = fixtureLocal(ws.dir);
		const config = readToonFile<{ users: Record<string, unknown> }>(configPath);
		config.users = { lead: config.users.alice };
		writeFileSync(configPath, encode(config));
		const local = readToonFile(localPath);
		writeFileSync(localPath, encode({ ...local, current_user: "lead" }));

		const crashed = await migrate(ws, [], {
			MOCK_CRASH_BEFORE_WRITE: "config.toon",
		});
		expect(crashed.exitCode).toBe(137);
		const currentUser = () =>
			readToonFile<{ current_user: unknown }>(localPath).current_user;
		expect(currentUser()).toBe("alice");

		const rerun = await migrate(ws, []);
		expect(rerun.exitCode, rerun.stderr).toBe(0);
		expect(currentUser()).toBe("alice");
		expect(
			readToonFile<{ source: { type: string } }>(configPath).source.type,
		).toBe("linear");
	}, 90_000);

	test("an order still working a ticket that is not on the board refuses the migration", async () => {
		const ws = await makeLocalWorkspace();
		for (const [script, args] of [
			["create.ts", ["-t", "One", "-a", "alice"]],
			["create.ts", ["-t", "Two", "-a", "alice"]],
			["claim.ts", ["MP-1", "MP-2", "--order", "auto", "--project", "app"]],
		] as [string, string[]][]) {
			const result = await runLocal(ws, script, args);
			expect(result.exitCode, `${script}: ${result.stderr}`).toBe(0);
		}
		const [order] = readdirSync(path.join(ws.dir, "orders", "app"))
			.filter((f) => f.endsWith(".toon"))
			.map((f) => `app/${f.slice(0, -".toon".length)}`);
		// Removed by hand from the board
		removeRecord(ws, "MP-2");

		for (const args of [["--dry-run"], []]) {
			const result = await migrate(ws, args);
			expect(result.exitCode).toBe(EXIT_CODES.refused);
			expect(result.stderr).toContain(`MP-2 (${order})`);
			expect(result.requests.filter((r) => MUTATIONS.test(r.name))).toEqual([]);
		}
	}, 60_000);

	test("two runs at once: one migrates, the other is refused", async () => {
		const ws = await seededBoard();
		// Both runs sit in their first Linear query, before any mapping exists
		const slow = { MOCK_LINEAR_DELAY: "teams=1500" };

		const runs = await Promise.all([
			migrate(ws, [], slow),
			migrate(ws, [], slow),
		]);

		expect(runs.map((r) => r.exitCode).sort()).toEqual([
			0,
			EXIT_CODES.conflict,
		]);
		const refused = runs.find((r) => r.exitCode === EXIT_CODES.conflict);
		expect(refused?.stderr).toContain("migration.lock");
		expect(refused?.stderr).not.toContain("Nothing is lost");
		expect(refused?.requests.filter((r) => MUTATIONS.test(r.name))).toEqual([]);
		expect(
			Object.values(readRemoteState(ws).issues)
				.map((i) => i.title)
				.sort(),
		).toEqual(["Blocked", "Child", "Dropped", "Parent"]);
	}, 60_000);

	test("a lock left by a live process refuses; one left by a dead process is taken over", async () => {
		const ws = await seededBoard();
		const lock = personalFile(ws, "migration.lock");
		const holder = (pid: number) =>
			`${pid}@${hostname()} 2026-11-12T00:00:00.000Z test\n`;

		// This test process is alive
		writeFileSync(lock, holder(process.pid));
		const busy = await migrate(ws, []);
		expect(busy.exitCode).toBe(EXIT_CODES.conflict);
		expect(busy.stderr).toContain(`${process.pid}@`);
		expect(busy.requests.filter((r) => MUTATIONS.test(r.name))).toEqual([]);
		expect(existsSync(personalFile(ws, "migration-linear.toon"))).toBe(false);

		// A process that has exited
		const dead = spawnSync("true").pid as number;
		writeFileSync(lock, holder(dead));
		const taken = await migrate(ws, []);
		expect(taken.exitCode).toBe(0);
		expect(Object.keys(readRemoteState(ws).issues).length).toBe(4);
		expect(existsSync(lock)).toBe(false);
	}, 60_000);
});
