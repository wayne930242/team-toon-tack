/**
 * `ttt init --source itsaplan` and `ttt migrate --to itsaplan`, run as the
 * CLI against the fake It's a Plan API (test-support/itsaplan-mock.ts), and
 * for a Linear workspace the fake Linear too.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { decode, encode } from "@toon-format/toon";
import { EXIT_CODES } from "./lib/machine/index.js";
import type { ItsaplanJournal } from "./lib/migrate/itsaplan.js";
import { workspaceFiles } from "./lib/personal-paths.js";
import type { ItsaplanMockState } from "./test-support/itsaplan-mock.js";
import {
	ITSAPLAN_BASE_URL,
	itsaplanEnv,
	itsaplanState,
	readItsaplanState,
} from "./test-support/itsaplan-workspace.js";
import {
	type LinearWorkspace,
	makeLinearWorkspace,
	runCli,
} from "./test-support/linear-workspace.js";
import {
	type LocalWorkspace,
	makeLocalProject,
	makeLocalWorkspace,
	readToonFile,
	runLocal,
} from "./test-support/local-workspace.js";
import { fixtureConfig, fixtureLocal } from "./test-support/personal-home.js";

const supportDir = path.join(
	path.dirname(fileURLToPath(import.meta.url)),
	"test-support",
);

interface Logged {
	method: string;
	path: string;
	body?: Record<string, unknown>;
}

/** Shaped like an API key; built here so no key literal sits in the file. */
const FAKE_KEY = ["sk", "live", "abcdef123456"].join("-");

const TARGET = ["--base-url", ITSAPLAN_BASE_URL, "--project", "acme.MKT"];

/** Point `ws` at a fresh fake instance (with Alice as a member). */
function withPlan<T extends LinearWorkspace>(ws: T, linear = false): T {
	const statePath = path.join(path.dirname(ws.logPath), "mock-itsaplan.json");
	const state = itsaplanState();
	state.assignees.push({
		userId: "u-alice",
		name: "Alice",
		email: "alice@example.com",
		username: "alice",
		kind: "member",
		canAssign: true,
	});
	writeFileSync(statePath, JSON.stringify(state));
	ws.preload = path.join(
		supportDir,
		linear ? "itsaplan-linear-mock.ts" : "itsaplan-mock.ts",
	);
	ws.env = { ...ws.env, ...itsaplanEnv(statePath, ws.logPath) };
	return ws;
}

const planPath = (ws: LinearWorkspace) =>
	path.join(path.dirname(ws.logPath), "mock-itsaplan.json");
const planState = (ws: LinearWorkspace) => readItsaplanState(planPath(ws));

function addUnrelatedIssues(state: ItsaplanMockState, count: number): void {
	const firstNumber = (state.issues.at(-1)?.number ?? 0) + 1;
	for (let i = 0; i < count; i++) {
		state.issues.push({
			id: state.nextId++,
			number: firstNumber + i,
			title: `Unrelated issue ${i + 1}`,
			columnId: 2,
		});
	}
}

function cycle(ws: LinearWorkspace) {
	return decode(readFileSync(path.join(ws.dir, "cycle.toon"), "utf8"), {
		strict: false,
	}) as {
		cycleId: string;
		tasks: {
			id: string;
			sourceId: string;
			sourceType: string;
			status: string;
			parentIssueId?: string;
		}[];
	};
}

async function source(ws: LocalWorkspace | LinearWorkspace, local: boolean) {
	const run = local
		? await runLocal(ws as LocalWorkspace, "capabilities.ts", ["--toon"])
		: await runCli(ws, "capabilities.ts", ["--toon"]);
	return (decode(run.stdout) as { workspace: { source: string } }).workspace
		.source;
}

/** A local board MP with three issues: a parent, a child, a comment, a link. */
async function boardWithIssues(): Promise<LocalWorkspace> {
	const ws = await makeLocalWorkspace(["--labels", "Bug,Docs"]);
	for (const args of [
		["-t", "Parent task", "-d", "The parent", "-p", "2", "-l", "Bug"],
		["-t", "Child task", "--parent", "MP-1", "-l", "Docs"],
		["-t", "Loose end", "-a", "alice"],
	]) {
		const run = await runLocal(ws, "create.ts", [...args, "--no-interactive"]);
		if (run.exitCode !== 0) throw new Error(run.stderr);
	}
	for (const [script, args] of [
		["comment.ts", ["MP-1", "-m", "First note"]],
		["edit.ts", ["MP-2", "--blocks", "MP-3", "--no-interactive"]],
		["claim.ts", ["MP-1"]],
	] as const) {
		const run = await runLocal(ws, script, [...args]);
		if (run.exitCode !== 0) throw new Error(`${script}: ${run.stderr}`);
	}
	return withPlan(ws);
}

describe("ttt init --source itsaplan", () => {
	test("writes the project, its columns, members, and transitions from the column types", async () => {
		const ws = withPlan(makeLocalProject());
		const run = await runLocal(
			ws,
			"init.ts",
			[
				"--source",
				"itsaplan",
				// Stored without the trailing slash
				"--base-url",
				`${ITSAPLAN_BASE_URL}/`,
				"--project",
				"acme.MKT",
				"--api-key-env",
				"TEAM_PLAN_KEY",
				"-y",
			],
			{ ITSAPLAN_API_KEY: "", TEAM_PLAN_KEY: "test-itsaplan-key" },
		);
		expect(run.exitCode, run.stderr).toBe(0);
		const data = {
			config: fixtureConfig(ws.dir),
			local: fixtureLocal(ws.dir),
		};
		const config = decode(readFileSync(data.config, "utf8")) as Record<
			string,
			unknown
		>;
		expect(config.source).toEqual({
			type: "itsaplan",
			itsaplan: {
				base_url: ITSAPLAN_BASE_URL,
				project: "acme.MKT",
				key: "MKT",
			},
		});
		expect(config.status_transitions).toEqual({
			todo: "Todo",
			in_progress: "In Progress",
			done: "Done",
			testing: "In Review",
		});
		const local = decode(readFileSync(data.local, "utf8")) as Record<
			string,
			unknown
		>;
		expect(local).toMatchObject({
			current_user: "me",
			team: "mkt",
			itsaplan_api_key_env: "TEAM_PLAN_KEY",
		});
		// The key is in no file init wrote
		for (const file of [data.config, data.local]) {
			expect(readFileSync(file, "utf8")).not.toContain("test-itsaplan-key");
		}
		const sync = await runLocal(ws, "sync.ts", [], {
			ITSAPLAN_API_KEY: "",
			TEAM_PLAN_KEY: "test-itsaplan-key",
		});
		expect(sync.exitCode, sync.stderr).toBe(0);
	}, 30_000);

	test("refuses a key in --api-key-env, plain http, and a missing key, before any request", async () => {
		const ws = withPlan(makeLocalProject());
		const asKey = await runLocal(ws, "init.ts", [
			"--source",
			"itsaplan",
			...TARGET,
			"--api-key-env",
			FAKE_KEY,
			"-y",
		]);
		expect(asKey.exitCode).toBe(EXIT_CODES.usage);
		expect(`${asKey.stdout}${asKey.stderr}`).not.toContain(FAKE_KEY);
		const http = await runLocal(ws, "init.ts", [
			"--source",
			"itsaplan",
			"--base-url",
			"http://plan.test/api",
			"--project",
			"acme.MKT",
			"-y",
		]);
		expect(http.exitCode).toBe(EXIT_CODES.usage);
		expect(http.stderr).toContain("must be https");
		const noKey = await runLocal(
			ws,
			"init.ts",
			["--source", "itsaplan", ...TARGET, "-y"],
			{ ITSAPLAN_API_KEY: "" },
		);
		expect(noKey.exitCode).toBe(EXIT_CODES.auth);
		expect(noKey.requests).toEqual([]);
	}, 30_000);
});

describe("ttt migrate --to itsaplan", () => {
	test("from the local board: a dry run writes nothing; a run copies every issue and switches the workspace", async () => {
		const ws = await boardWithIssues();
		const dry = await runLocal(ws, "migrate.ts", [
			"--to",
			"itsaplan",
			...TARGET,
			"--dry-run",
		]);
		expect(dry.exitCode, dry.stderr).toBe(0);
		expect(dry.stdout).toContain("Status In Progress → column In Progress");
		expect(dry.stdout).toContain("to create: Docs");
		expect(
			(dry.requests as Logged[]).filter((r) => r.method !== "GET"),
		).toEqual([]);
		expect(planState(ws).issues).toEqual([]);

		const run = await runLocal(ws, "migrate.ts", [
			"--to",
			"itsaplan",
			...TARGET,
		]);
		expect(run.exitCode, run.stderr).toBe(0);
		const state = planState(ws);
		const byTitle = new Map(state.issues.map((i) => [i.title, i]));
		const parent = byTitle.get("Parent task");
		const child = byTitle.get("Child task");
		const loose = byTitle.get("Loose end");
		expect(parent).toMatchObject({
			columnId: 3,
			priority: "high",
			labelIds: [11],
			description: "The parent\n\n---\nMigrated from MP-1 by ttt.",
		});
		expect(parent?.comments?.[0]?.body).toMatch(
			/^\*Alice, \d{4}-\d\d-\d\d, from MP-1:\*\n\nFirst note$/,
		);
		const docs = state.labels.find((l) => l.name === "Docs");
		expect(child).toMatchObject({
			parentId: parent?.id,
			labelIds: [docs?.id],
			columnId: 2,
		});
		expect(loose?.assigneeUserId).toBe("u-alice");
		expect(state.links).toEqual([
			expect.objectContaining({
				source: child?.id,
				target: loose?.id,
				kind: "blocks",
			}),
		]);

		expect(await source(ws, true)).toBe("itsaplan");
		const moved = cycle(ws);
		expect(moved.cycleId).toBe("acme.MKT");
		expect(moved.tasks.every((t) => t.sourceType === "itsaplan")).toBe(true);
		const childTask = moved.tasks.find((t) => t.sourceId === String(child?.id));
		expect(childTask?.parentIssueId).toBe(`MKT-${parent?.number}`);
		expect(existsSync(path.join(ws.dir, "migration.toon"))).toBe(false);

		// The workspace now syncs from the project, as Alice
		const sync = await runLocal(ws, "sync.ts", []);
		expect(sync.exitCode, sync.stderr).toBe(0);
		const again = await runLocal(ws, "migrate.ts", [
			"--to",
			"itsaplan",
			...TARGET,
		]);
		expect(again.exitCode).toBe(EXIT_CODES.refused);
		expect(again.stderr).toContain("This workspace's source is itsaplan");
		expect(planState(ws).issues).toHaveLength(3);
	}, 120_000);

	test("a create answered with an error after it landed is found on the rerun, not sent twice", async () => {
		const ws = await boardWithIssues();
		const lost = await runLocal(
			ws,
			"migrate.ts",
			["--to", "itsaplan", ...TARGET],
			{ MOCK_ITSAPLAN_LOSE_CREATE: "2" },
		);
		expect(lost.exitCode).toBe(EXIT_CODES.network);
		expect(lost.stderr).toContain("Nothing is lost");
		expect(planState(ws).issues).toHaveLength(2);
		// Unplanned, the marker went: the board still takes writes
		expect(existsSync(path.join(ws.dir, "migration.toon"))).toBe(false);
		expect(await source(ws, true)).toBe("local");

		const rerun = await runLocal(ws, "migrate.ts", [
			"--to",
			"itsaplan",
			...TARGET,
		]);
		expect(rerun.exitCode, rerun.stderr).toBe(0);
		const titles = planState(ws)
			.issues.map((i) => i.title)
			.sort();
		expect(titles).toEqual(["Child task", "Loose end", "Parent task"]);
		expect(await source(ws, true)).toBe("itsaplan");
	}, 120_000);

	test("a confirmed permission refusal allows a rerun, without duplicating issues", async () => {
		const ws = await boardWithIssues();
		const args = ["--to", "itsaplan", ...TARGET];
		const refused = await runLocal(ws, "migrate.ts", args, {
			MOCK_ITSAPLAN_FAIL: "POST ^/projects/[^/]+/issues$=403",
		});
		expect(refused.exitCode).toBe(EXIT_CODES.auth);
		expect(planState(ws).issues).toEqual([]);

		const rerun = await runLocal(ws, "migrate.ts", args);
		expect(rerun.exitCode, rerun.stderr).toBe(0);
		expect(planState(ws).issues.map((i) => i.title).sort()).toEqual([
			"Child task",
			"Loose end",
			"Parent task",
		]);
	}, 120_000);

	test("a 400 after the issue landed still recovers it, without resending", async () => {
		const ws = await boardWithIssues();
		const args = ["--to", "itsaplan", ...TARGET];
		const failed = await runLocal(ws, "migrate.ts", args, {
			MOCK_ITSAPLAN_LOSE_CREATE: "2",
			MOCK_ITSAPLAN_LOSE_CREATE_STATUS: "400",
		});
		expect(failed.exitCode).toBe(EXIT_CODES.refused);
		const original = planState(ws).issues;
		expect(original).toHaveLength(2);

		const rerun = await runLocal(ws, "migrate.ts", args);
		expect(rerun.exitCode, rerun.stderr).toBe(0);
		const issues = planState(ws).issues;
		expect(issues).toHaveLength(3);
		expect(issues.slice(0, 2).map((i) => i.id)).toEqual(
			original.map((i) => i.id),
		);
	}, 120_000);

	test("a lost create is recovered by provenance after a rename and 100 newer issues", async () => {
		const ws = await boardWithIssues();
		const lost = await runLocal(
			ws,
			"migrate.ts",
			["--to", "itsaplan", ...TARGET],
			{ MOCK_ITSAPLAN_LOSE_CREATE: "2" },
		);
		expect(lost.exitCode).toBe(EXIT_CODES.network);
		const state = planState(ws);
		const unrecorded = state.issues[1];
		unrecorded.title = "Renamed by hand";
		addUnrelatedIssues(state, 100);
		writeFileSync(planPath(ws), JSON.stringify(state));

		const rerun = await runLocal(ws, "migrate.ts", [
			"--to",
			"itsaplan",
			...TARGET,
		]);
		expect(rerun.exitCode, rerun.stderr).toBe(0);
		const issues = planState(ws).issues;
		expect(issues).toHaveLength(103);
		expect(
			issues.filter((i) => i.description === unrecorded.description),
		).toEqual([
			expect.objectContaining({ id: unrecorded.id, title: "Renamed by hand" }),
		]);
	}, 120_000);

	test.each([
		["full page", "500-issue list is full"],
		["no match", "No issue has the exact provenance line"],
		["multiple matches", "Multiple issues have the same provenance line"],
		["read failed", "failed (502)"],
	])(
		"a lost create with inconclusive recovery (%s) keeps the journal pending and sends no writes",
		async (condition, reason) => {
			const ws = await boardWithIssues();
			if (condition === "full page") {
				const state = planState(ws);
				addUnrelatedIssues(state, 498);
				writeFileSync(planPath(ws), JSON.stringify(state));
			}
			const lost = await runLocal(
				ws,
				"migrate.ts",
				["--to", "itsaplan", ...TARGET],
				{ MOCK_ITSAPLAN_LOSE_CREATE: "2" },
			);
			expect(lost.exitCode).toBe(EXIT_CODES.network);
			const state = planState(ws);
			const unrecorded = state.issues.at(-1);
			if (!unrecorded) throw new Error("The lost create did not land");
			if (condition === "no match") state.issues.pop();
			if (condition === "multiple matches") {
				state.issues.push({
					...unrecorded,
					id: state.nextId++,
					number: unrecorded.number + 1,
				});
			}
			writeFileSync(planPath(ws), JSON.stringify(state));

			const rerun = await runLocal(
				ws,
				"migrate.ts",
				["--to", "itsaplan", ...TARGET],
				condition === "read failed"
					? { MOCK_ITSAPLAN_FAIL: "GET ^/issues/\\d+$=502" }
					: {},
			);
			expect(rerun.exitCode, rerun.stderr).toBe(EXIT_CODES.conflict);
			const journalPath = path.join(
				workspaceFiles(ws.dir).personal,
				"migration-itsaplan.toon",
			);
			expect(rerun.stderr).toContain(reason);
			expect(rerun.stderr).toContain(journalPath);
			expect(rerun.stderr).toContain(`"${unrecorded.description}"`);
			expect(rerun.stderr).toContain("numeric id and identifier");
			expect(rerun.stderr).toContain("Not finding a match is not proof");
			const journal = readToonFile<ItsaplanJournal>(journalPath);
			const pending = journal.issues.find((entry) => entry.local === "MP-2");
			expect(pending).toEqual({ local: "MP-2", attempted: true, comments: [] });
			expect(journal.switch).toBeUndefined();
			expect(
				(rerun.requests as Logged[]).filter((r) => r.method !== "GET"),
			).toEqual([]);
			expect(planState(ws).issues).toEqual(state.issues);
			expect(await source(ws, true)).toBe("local");

			if (condition === "full page") {
				if (!pending) throw new Error("No pending journal entry to reconcile");
				pending.id = unrecorded.id;
				pending.identifier = `MKT-${unrecorded.number}`;
				writeFileSync(journalPath, encode(journal));
				const resumed = await runLocal(ws, "migrate.ts", [
					"--to",
					"itsaplan",
					...TARGET,
				]);
				expect(resumed.exitCode, resumed.stderr).toBe(0);
				expect(planState(ws).issues).toHaveLength(501);
				expect(await source(ws, true)).toBe("itsaplan");
			}
		},
		120_000,
	);

	test("a blocks link whose opposite the project already holds is reported, not carried", async () => {
		const ws = await boardWithIssues();
		// MP-2 blocks MP-3 already; now MP-3 blocks MP-2 too
		const edit = await runLocal(ws, "edit.ts", [
			"MP-3",
			"--blocks",
			"MP-2",
			"--no-interactive",
		]);
		expect(edit.exitCode, edit.stderr).toBe(0);
		const run = await runLocal(ws, "migrate.ts", [
			"--to",
			"itsaplan",
			...TARGET,
		]);
		expect(run.exitCode, run.stderr).toBe(0);
		expect(run.stdout).toMatch(
			/Not carried: MP-\d blocks MP-\d \(the project holds the opposite link\)/,
		);
		expect(planState(ws).links).toHaveLength(1);
	}, 120_000);

	test("a description or comment over It's a Plan's 50,000 characters is refused before anything is written", async () => {
		const ws = withPlan(await makeLocalWorkspace());
		const created = await runLocal(ws, "create.ts", [
			"-t",
			"Long one",
			"-d",
			"x".repeat(50_000),
			"--no-interactive",
		]);
		expect(created.exitCode, created.stderr).toBe(0);
		for (const extra of [["--dry-run"], []]) {
			const run = await runLocal(ws, "migrate.ts", [
				"--to",
				"itsaplan",
				...TARGET,
				...extra,
			]);
			expect(run.exitCode, extra.join(" ")).toBe(EXIT_CODES.refused);
			expect(run.stderr).toContain("MP-1 (description)");
			expect(
				(run.requests as Logged[]).filter((r) => r.method !== "GET"),
			).toEqual([]);
		}
		expect(planState(ws).issues).toEqual([]);
		expect(await source(ws, true)).toBe("local");
	}, 120_000);

	test("refuses another project than the one an unfinished run copied to", async () => {
		const ws = await boardWithIssues();
		const lost = await runLocal(
			ws,
			"migrate.ts",
			["--to", "itsaplan", ...TARGET],
			{ MOCK_ITSAPLAN_LOSE_CREATE: "1" },
		);
		expect(lost.exitCode).toBe(EXIT_CODES.network);
		const other = await runLocal(ws, "migrate.ts", [
			"--to",
			"itsaplan",
			"--base-url",
			ITSAPLAN_BASE_URL,
			"--project",
			"acme.OPS",
		]);
		expect(other.exitCode).toBe(EXIT_CODES.refused);
		expect(other.stderr).toContain("Rerun with that --base-url and --project");
	}, 120_000);

	test("from Linear: the team's issues with their comments and parents, then the switch", async () => {
		const ws = withPlan(
			makeLinearWorkspace({
				"MP-1": { state: "s-progress", comments: ["Linear note"] },
				"MP-2": { state: "s-todo", parent: "MP-1", assigneeId: "u1" },
			}),
			true,
		);
		const run = await runCli(ws, "migrate.ts", ["--to", "itsaplan", ...TARGET]);
		expect(run.exitCode, run.stderr).toBe(0);
		const state = planState(ws);
		expect(state.issues).toHaveLength(2);
		const one = state.issues.find((i) =>
			i.description?.endsWith("Migrated from MP-1 by ttt."),
		);
		const two = state.issues.find((i) =>
			i.description?.endsWith("Migrated from MP-2 by ttt."),
		);
		expect(one?.columnId).toBe(3);
		expect(one?.comments?.[0]?.body).toContain("Linear note");
		expect(two).toMatchObject({
			columnId: 2,
			parentId: one?.id,
			assigneeUserId: "u-me",
		});
		expect(await source(ws, false)).toBe("itsaplan");
		const tasks = cycle(ws).tasks;
		expect(tasks.map((t) => t.id).sort()).toEqual([
			`MKT-${one?.number}`,
			`MKT-${two?.number}`,
		]);
		expect(tasks.find((t) => t.id === `MKT-${one?.number}`)?.status).toBe(
			"In Progress",
		);
	}, 120_000);
});
