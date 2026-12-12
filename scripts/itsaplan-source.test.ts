/**
 * The It's a Plan source end to end: each command run as the CLI against
 * the fake REST API in test-support/itsaplan-mock.ts.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { decode } from "@toon-format/toon";
import { EXIT_CODES } from "./lib/machine/index.js";
import {
	ITSAPLAN_KEY,
	makeItsaplanWorkspace,
	readItsaplanState,
} from "./test-support/itsaplan-workspace.js";
import {
	type LinearWorkspace,
	runCli,
} from "./test-support/linear-workspace.js";

interface Logged {
	method: string;
	path: string;
	body?: Record<string, unknown>;
	key: boolean;
}

const writes = (requests: unknown[]) =>
	(requests as Logged[]).filter((r) => r.method !== "GET");

function cycleTasks(ws: LinearWorkspace) {
	return (
		decode(readFileSync(path.join(ws.dir, "cycle.toon"), "utf8"), {
			strict: false,
		}) as {
			tasks: {
				id: string;
				sourceId: string;
				sourceType: string;
				status: string;
				description?: string;
				comments?: { body: string }[];
				parentIssueId?: string;
				url?: string;
				priority: number;
				labels: string[];
			}[];
		}
	).tasks;
}

function issueOf(ws: LinearWorkspace, number: number) {
	const issue = readItsaplanState(ws.statePath).issues.find(
		(i) => i.number === number,
	);
	if (!issue) throw new Error(`MKT-${number} is not in the fake`);
	return issue;
}

const SEED = () => [
	{
		id: 101,
		number: 1,
		title: "Write the launch post",
		description: "Draft and publish.",
		columnId: 2,
		assigneeUserId: "u-me",
		priority: "high",
		labelIds: [11],
		comments: [
			{
				id: 501,
				body: "Use the new logo.",
				actorUserId: "u-bob",
				actorName: "Bob",
				createdAt: "2026-02-01T10:00:00.000Z",
			},
		],
	},
	{
		id: 102,
		number: 2,
		title: "Fix the signup form",
		columnId: 3,
		assigneeUserId: "u-me",
		parentId: 101,
	},
	{
		id: 103,
		number: 3,
		title: "Bob's task",
		columnId: 2,
		assigneeUserId: "u-bob",
	},
	{ id: 104, number: 4, title: "Shipped", columnId: 5, assigneeUserId: "u-me" },
];

describe("It's a Plan source", () => {
	test("sync stores the current user's open issues with descriptions, comments, and parents", async () => {
		const ws = makeItsaplanWorkspace(SEED());
		const run = await runCli(ws, "sync.ts", []);
		expect(run.exitCode, run.stderr).toBe(0);
		const tasks = cycleTasks(ws);
		expect(tasks.map((t) => t.id).sort()).toEqual(["MKT-1", "MKT-2"]);
		const first = tasks.find((t) => t.id === "MKT-1");
		expect(first).toMatchObject({
			sourceId: "101",
			sourceType: "itsaplan",
			status: "Todo",
			description: "Draft and publish.",
			priority: 2,
			labels: ["Bug"],
			url: "https://plan.test/issue/101",
		});
		expect(first?.comments?.map((c) => c.body)).toEqual(["Use the new logo."]);
		expect(tasks.find((t) => t.id === "MKT-2")?.parentIssueId).toBe("MKT-1");
		// Every request carried the key; none wrote
		expect((run.requests as Logged[]).every((r) => r.key)).toBe(true);
		expect(writes(run.requests)).toEqual([]);
	}, 30_000);

	test("sync warns when a list fills the API's 500-issue page, which cannot be paged past", async () => {
		const full = Array.from({ length: 500 }, (_, i) => ({
			id: 2000 + i,
			number: 100 + i,
			title: `Bulk ${i}`,
			columnId: 2,
			assigneeUserId: "u-me",
		}));
		const ws = makeItsaplanWorkspace(full);
		const run = await runCli(ws, "sync.ts", []);
		expect(run.exitCode, run.stderr).toBe(0);
		expect(run.stderr).toContain(
			"500-issue maximum for column Todo and me@example.com",
		);
		expect(run.stderr).not.toContain("column In Progress");
	}, 60_000);

	test("show --remote reads a ticket by key, bare number, or '#n'; another project's key is not found", async () => {
		const ws = makeItsaplanWorkspace(SEED());
		for (const id of ["MKT-1", "mkt-1", "1", "#1"]) {
			const run = await runCli(ws, "show.ts", [id, "--remote"]);
			expect({ id, exitCode: run.exitCode }).toEqual({ id, exitCode: 0 });
			expect(run.stdout).toContain("Write the launch post");
		}
		const other = await runCli(ws, "show.ts", ["OPS-1", "--remote"]);
		expect(other.exitCode).toBe(EXIT_CODES.not_found);
		expect(
			(other.requests as Logged[]).some((r) => r.path.includes("/issues/1")),
		).toBe(false);
	}, 30_000);

	test("status --set, claim, and done move the issue between columns; done posts its comment", async () => {
		const ws = makeItsaplanWorkspace(SEED(), { localIds: ["MKT-1", "MKT-2"] });
		const status = await runCli(ws, "status.ts", ["MKT-1"]);
		expect(status.exitCode, status.stderr).toBe(0);
		expect(status.stdout).toContain("Todo");

		const claim = await runCli(ws, "claim.ts", ["MKT-1"]);
		expect(claim.exitCode, claim.stderr).toBe(0);
		expect(issueOf(ws, 1).columnId).toBe(3);
		expect(writes(claim.requests)).toEqual([
			expect.objectContaining({
				method: "PATCH",
				path: "/issues/101",
				body: { columnId: 3 },
			}),
		]);

		const review = await runCli(ws, "status.ts", [
			"MKT-2",
			"--set",
			"in-review",
		]);
		expect(review.exitCode, review.stderr).toBe(0);
		expect(issueOf(ws, 2).columnId).toBe(4);

		const done = await runCli(ws, "done-job.ts", ["MKT-1", "-m", "Published"]);
		expect(done.exitCode, done.stderr).toBe(0);
		const issue = issueOf(ws, 1);
		expect(issue.columnId).toBe(5);
		expect(issue.comments?.at(-1)?.body).toContain("Published");
	}, 60_000);

	test("create sends the column, priority, labels, assignee, parent, and estimate, and caches the issue", async () => {
		const ws = makeItsaplanWorkspace(SEED());
		const run = await runCli(ws, "create.ts", [
			"-t",
			"New landing page",
			"-d",
			"Hero and pricing",
			"-p",
			"1",
			"-l",
			"Bug",
			"-a",
			"bob",
			"--parent",
			"MKT-1",
			"--estimate",
			"3",
			"--no-interactive",
		]);
		expect(run.exitCode, run.stderr).toBe(0);
		const create = writes(run.requests).find(
			(r) => r.method === "POST" && r.path === "/projects/acme.MKT/issues",
		);
		expect(create?.body).toEqual({
			title: "New landing page",
			description: "Hero and pricing",
			columnId: 2,
			assigneeUserId: "u-bob",
			priority: "urgent",
			labelIds: [11],
			parentId: 101,
			estimatePoints: 3,
		});
		expect(run.stdout).toContain("Created MKT-5");
		expect(cycleTasks(ws).find((t) => t.id === "MKT-5")).toMatchObject({
			parentIssueId: "MKT-1",
			priority: 1,
		});
	}, 30_000);

	test("edit patches fields and adds relations; comment posts the text", async () => {
		const ws = makeItsaplanWorkspace(SEED(), { localIds: ["MKT-1", "MKT-2"] });
		const edit = await runCli(ws, "edit.ts", [
			"MKT-1",
			"-t",
			"Launch post v2",
			"-p",
			"0",
			"--blocks",
			"MKT-2",
			"--no-interactive",
		]);
		expect(edit.exitCode, edit.stderr).toBe(0);
		expect(issueOf(ws, 1)).toMatchObject({
			title: "Launch post v2",
			priority: null,
		});
		const state = readItsaplanState(ws.statePath);
		expect(state.links).toEqual([
			expect.objectContaining({ source: 101, target: 102, kind: "blocks" }),
		]);

		const comment = await runCli(ws, "comment.ts", ["MKT-2", "-m", "On it"]);
		expect(comment.exitCode, comment.stderr).toBe(0);
		expect(issueOf(ws, 2).comments?.map((c) => c.body)).toEqual(["On it"]);
	}, 30_000);

	test("a relation the project holds already passes; its opposite, which the API also answers 409, is refused", async () => {
		const ws = makeItsaplanWorkspace(SEED(), { localIds: ["MKT-1", "MKT-2"] });
		const state = readItsaplanState(ws.statePath);
		// MKT-1 blocks MKT-2
		state.links.push({ id: 900, source: 101, target: 102, kind: "blocks" });
		writeFileSync(ws.statePath, JSON.stringify(state));

		for (const args of [
			["MKT-1", "--blocks", "MKT-2"],
			["MKT-2", "--blocked-by", "MKT-1"],
		]) {
			const same = await runCli(ws, "edit.ts", [...args, "--no-interactive"]);
			expect(same.exitCode, `${args.join(" ")}: ${same.stderr}`).toBe(0);
		}
		const opposite = await runCli(ws, "edit.ts", [
			"MKT-2",
			"--blocks",
			"MKT-1",
			"--no-interactive",
		]);
		expect(opposite.exitCode).toBe(EXIT_CODES.refused);
		expect(opposite.stderr).toContain("other way round");
		expect(readItsaplanState(ws.statePath).links).toHaveLength(1);
	}, 30_000);

	test("an old number of an issue moved to another project is not this project's issue", async () => {
		const ws = makeItsaplanWorkspace([
			...SEED(),
			{
				id: 105,
				number: 9,
				projectKey: "OPS",
				formerNumber: 5,
				title: "Moved away",
				columnId: 2,
			},
		]);
		for (const id of ["MKT-5", "5"]) {
			const run = await runCli(ws, "show.ts", [id, "--remote"]);
			expect({ id, exitCode: run.exitCode }).toEqual({
				id,
				exitCode: EXIT_CODES.not_found,
			});
			expect(run.stdout).not.toContain("Moved away");
			// Refused on the answer, not before asking
			expect(
				(run.requests as Logged[]).some(
					(r) => r.path === "/projects/acme.MKT/issues/5",
				),
			).toBe(true);
		}
	}, 30_000);

	test("cancel moves to the canceled column, and refuses before any request without one", async () => {
		const ws = makeItsaplanWorkspace(SEED(), { localIds: ["MKT-1"] });
		const run = await runCli(ws, "cancel.ts", ["MKT-1", "-y"]);
		expect(run.exitCode, run.stderr).toBe(0);
		expect(issueOf(ws, 1).columnId).toBe(6);

		const none = makeItsaplanWorkspace(SEED(), {
			localIds: ["MKT-1"],
			statuses: { todo: { name: "Todo", type: "unstarted" } },
		});
		const refused = await runCli(none, "cancel.ts", ["MKT-1", "-y"]);
		expect(refused.exitCode).toBe(EXIT_CODES.refused);
		expect(refused.stderr).toContain("no column of type canceled");
		expect(refused.requests).toEqual([]);
	}, 30_000);

	test("a missing or refused key fails as auth, and the key never reaches the output", async () => {
		const ws = makeItsaplanWorkspace(SEED());
		const missing = await runCli(ws, "sync.ts", [], { ITSAPLAN_API_KEY: "" });
		expect(missing.exitCode).toBe(EXIT_CODES.auth);
		expect(missing.stderr).toContain("ITSAPLAN_API_KEY is empty");
		expect(missing.requests).toEqual([]);

		const wrong = await runCli(ws, "show.ts", ["MKT-1", "--remote", "--json"], {
			ITSAPLAN_API_KEY: "wrong-key-value-123",
		});
		expect(wrong.exitCode).toBe(EXIT_CODES.auth);
		expect(`${wrong.stdout}${wrong.stderr}`).not.toContain(
			"wrong-key-value-123",
		);

		// A key in a variable local.toon names, never the default one
		const named = makeItsaplanWorkspace(SEED(), {
			localConfig: { itsaplan_api_key_env: "TEAM_PLAN_KEY" },
		});
		const run = await runCli(named, "sync.ts", [], {
			ITSAPLAN_API_KEY: "",
			TEAM_PLAN_KEY: ITSAPLAN_KEY,
		});
		expect(run.exitCode, run.stderr).toBe(0);
	}, 30_000);

	test("a redirect is refused, not followed with the key", async () => {
		const ws = makeItsaplanWorkspace(SEED());
		const run = await runCli(ws, "show.ts", ["MKT-1", "--remote"], {
			MOCK_ITSAPLAN_REDIRECT: "1",
		});
		expect(run.exitCode).not.toBe(0);
		expect(run.stderr).toContain("redirect");
		expect(run.requests).toHaveLength(1);
	}, 30_000);
});
