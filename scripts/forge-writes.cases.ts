/**
 * A forge source's writes through its fake CLI: create, comment, assign,
 * edit, status --set, done -m, cancel, order review, claim and sync
 * --update through the claim protocol (forge/claim.ts), and every refusal
 * before a write. Run once per provider by forge-source.<provider>.test.ts;
 * nothing here reaches a real forge.
 */
import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { decode } from "@toon-format/toon";
import type { ForgeFixture, ForgeRequest } from "./forge-source.cases.js";
import { EXIT_CODES } from "./lib/machine/index.js";
import type { ForgeIssueSeed } from "./test-support/forge-mock.js";
import { editForge, readCycleText } from "./test-support/forge-workspace.js";
import {
	type LinearWorkspace,
	runCli,
} from "./test-support/linear-workspace.js";
import { workStore } from "./test-support/local-workspace.js";

const writesOf = (requests: unknown[]) =>
	(requests as ForgeRequest[]).filter((r) => r.method !== "GET");

interface Cached {
	id: string;
	status: string;
	localStatus: string;
	assignee?: string;
	assignees?: string[];
}

function cachedTasks(ws: LinearWorkspace): Cached[] {
	const data = decode(readCycleText(ws), { strict: false }) as unknown as {
		tasks: Cached[];
	};
	return data.tasks;
}

const cachedIds = (ws: LinearWorkspace) => cachedTasks(ws).map((t) => t.id);
const cached = (ws: LinearWorkspace, id = "SKALD-1") =>
	cachedTasks(ws).find((t) => t.id === id);

/** local.toon with `edit` applied. */
function editLocal(ws: LinearWorkspace, edit: (text: string) => string) {
	const local = path.join(ws.dir, "local.toon");
	writeFileSync(local, edit(readFileSync(local, "utf8")));
}

export function forgeWriteCases(fx: ForgeFixture): void {
	const { name, project } = fx;
	const MAPPED = fx.mapped;
	const LABEL = MAPPED.in_progress;
	const workspace = (
		issues: Record<string, ForgeIssueSeed>,
		options: Parameters<ForgeFixture["workspace"]>[1] = {},
	) => fx.workspace(issues, { labels: MAPPED, ...options });

	test(`${name}: ttt create -t ... -a <login> -l <name> creates the issue as the CLI's issue create -a does`, async () => {
		const ws = workspace({ "1": {} }, { localIds: ["SKALD-1"] });
		const run = await runCli(ws, "create.ts", [
			"-t",
			"New one",
			"-d",
			"Body",
			"-a",
			"wayne930242",
			"-l",
			"bug",
		]);
		expect(run.exitCode, run.stderr).toBe(0);
		expect(run.stdout).toContain("✅ Created SKALD-2: New one");
		expect(fx.readForge(ws).issues["2"]).toMatchObject({
			title: "New one",
			body: "Body",
			assignees: ["wayne930242"],
			labels: ["bug"],
		});
		expect(cachedIds(ws)).toContain("SKALD-2");
	});

	test(`${name}: ttt create refuses an unknown user, --priority, and --estimate before creating`, async () => {
		const ws = workspace({ "1": {} }, { localIds: ["SKALD-1"] });
		const labelsBefore = fx.readForge(ws).labels;
		const cases: [string[], string, number][] = [
			[
				["-t", "x", "-a", "octocat"],
				'User "octocat" not found in config.',
				EXIT_CODES.not_found,
			],
			[
				["-t", "x", "-p", "2"],
				`${name} issues have no priority field`,
				EXIT_CODES.refused,
			],
			[
				["-t", "x", "--estimate", "3"],
				`${name} has no estimate field`,
				EXIT_CODES.refused,
			],
		];
		for (const [args, message, exitCode] of cases) {
			const run = await runCli(ws, "create.ts", args);
			expect({ args, exitCode: run.exitCode }).toEqual({ args, exitCode });
			expect(run.stderr).toContain(message);
			expect(writesOf(run.requests)).toEqual([]);
		}
		// F004: a label the repo lacks refuses the create; nothing is written
		const label = await runCli(ws, "create.ts", ["-t", "x", "-l", "bug,nope"]);
		expect(label.exitCode, label.stderr).toBe(EXIT_CODES.not_found);
		expect(label.stderr).toContain('label "nope" is not in config');
		expect(writesOf(label.requests)).toEqual([]);
		expect(fx.readForge(ws).issues["2"]).toBeUndefined();
		expect(fx.readForge(ws).labels).toEqual(labelsBefore);
		// A failed label lookup refuses too, with what the failure means
		const down = await runCli(ws, "create.ts", ["-t", "x", "-l", "nope"], {
			MOCK_FORGE_FAIL_ALL: "502",
		});
		expect(down.exitCode, down.stderr).toBe(EXIT_CODES.network);
		expect(writesOf(down.requests)).toEqual([]);
		expect(fx.readForge(ws).issues["2"]).toBeUndefined();
	});

	test(`${name}: ttt create -a refuses a configured login the forge would drop`, async () => {
		const ws = workspace({ "1": {} }, { state: { assignable: ["octocat"] } });
		const run = await runCli(ws, "create.ts", ["-t", "x", "-a", "wayne930242"]);
		expect(run.exitCode).toBe(EXIT_CODES.refused);
		expect(run.stderr).toContain(
			`wayne930242 cannot be assigned in ${project}`,
		);
		expect(writesOf(run.requests)).toEqual([]);
	});

	test(`${name}: ttt comment posts a comment`, async () => {
		const ws = workspace({ "1": {} }, { localIds: ["SKALD-1"] });
		const run = await runCli(ws, "comment.ts", ["1", "-m", "Looks good"]);
		expect(run.exitCode, run.stderr).toBe(0);
		expect(run.stdout).toContain(`${name}: Comment added to SKALD-1`);
		expect(fx.readForge(ws).issues["1"].comments).toEqual(["Looks good"]);
	});

	test(`${name}: F003 a failed write exits with what its HTTP status means`, async () => {
		const cases: [string, number][] = [
			["401", EXIT_CODES.auth],
			["403", EXIT_CODES.auth],
			["404", EXIT_CODES.not_found],
			["405", EXIT_CODES.refused],
			["409", EXIT_CODES.conflict],
			["422", EXIT_CODES.refused],
			["429", EXIT_CODES.network],
			["502", EXIT_CODES.network],
		];
		for (const [status, exitCode] of cases) {
			const ws = workspace(
				{ "1": { labels: ["bug", LABEL] } },
				{
					localIds: ["SKALD-1"],
					cached: { "SKALD-1": { status: LABEL, localStatus: "in-progress" } },
				},
			);
			const comment = await runCli(ws, "comment.ts", ["1", "-m", "x"], {
				MOCK_FORGE_FAIL_WRITE: `comments:${status}`,
			});
			expect({ status, comment: comment.exitCode }).toEqual({
				status,
				comment: exitCode,
			});
			const labelled = await runCli(
				ws,
				"status.ts",
				["SKALD-1", "--set", "in-review"],
				{
					MOCK_FORGE_FAIL_WRITE: `labels:${status},unlabel:${status},issue:${status}`,
				},
			);
			expect({ status, label: labelled.exitCode }).toEqual({
				status,
				label: exitCode,
			});
			const edited = await runCli(ws, "edit.ts", ["SKALD-1", "-t", "Renamed"], {
				MOCK_FORGE_FAIL_WRITE: `issue:${status}`,
			});
			expect({ status, edit: edited.exitCode }).toEqual({
				status,
				edit: exitCode,
			});
		}
	}, 120_000);

	test(`${name}: ttt status --set in-review swaps the mapped labels and keeps the others`, async () => {
		const ws = workspace(
			{ "1": { labels: ["bug", LABEL] } },
			{
				localIds: ["SKALD-1"],
				cached: { "SKALD-1": { status: LABEL, localStatus: "in-progress" } },
			},
		);
		const run = await runCli(ws, "status.ts", [
			"SKALD-1",
			"--set",
			"in-review",
		]);
		expect(run.exitCode, run.stderr).toBe(0);
		expect(run.stdout).toContain(`${name}: SKALD-1 → ${MAPPED.in_review}`);
		const issue = fx.readForge(ws).issues["1"];
		expect(issue.labels).toEqual(["bug", MAPPED.in_review]);
		expect(issue.state ?? "open").toBe("open");
	});

	test(`${name}: without mapped labels, status --set in-progress and in-review, claim, and order review refuse naming the config key, before any request`, async () => {
		const ws = fx.workspace({ "1": {} }, { localIds: ["SKALD-1"] });
		const before = readCycleText(ws);
		const key = `${fx.configKey}.labels`;
		const runs: [string, string[], string][] = [
			["status.ts", ["SKALD-1", "--set", "in-progress"], `${key}.in_progress`],
			["status.ts", ["SKALD-1", "--set", "+1"], `${key}.in_progress`],
			["status.ts", ["SKALD-1", "--set", "in-review"], `${key}.in_review`],
			["claim.ts", ["SKALD-1"], `${key}.in_progress`],
			[
				"order.ts",
				["review", "skald/2026-11-30-a", "SKALD-1"],
				`${key}.in_review`,
			],
		];
		for (const [script, args, configKey] of runs) {
			const run = await runCli(ws, script, args);
			expect({ script, args, exitCode: run.exitCode }).toEqual({
				script,
				args,
				exitCode: EXIT_CODES.refused,
			});
			expect(run.stderr).toContain(configKey);
			expect(run.stderr).toContain(`"${LABEL}"`);
			expect(run.stderr).toContain("ttt label bind");
			expect({ script, requests: run.requests }).toEqual({
				script,
				requests: [],
			});
		}
		expect(readCycleText(ws)).toBe(before);
	});

	test(`${name}: a mapped label the repo lacks is refused at the command, listing the repo's labels, and is not created`, async () => {
		const ws = fx.workspace(
			{ "1": {} },
			{ labels: { in_progress: "status: wip" }, localIds: ["SKALD-1"] },
		);
		const run = await runCli(ws, "status.ts", [
			"SKALD-1",
			"--set",
			"in-progress",
		]);
		expect(run.exitCode).toBe(EXIT_CODES.refused);
		expect(run.stderr).toContain(
			`${fx.configKey}.labels.in_progress "status: wip" is not a label of ${project}, and ticket commands do not create labels. Its labels: ${fx.labelList}.`,
		);
		expect(writesOf(run.requests)).toEqual([]);
		expect(fx.readForge(ws).labels).not.toContain("status: wip");
	});

	test(`${name}: ttt done -m closes the issue as completed and comments once, across a rerun with 120 prior comments`, async () => {
		const ws = workspace(
			{ "1": { labels: [LABEL], comments: 120 } },
			{
				localIds: ["SKALD-1"],
				cached: { "SKALD-1": { status: LABEL, localStatus: "in-progress" } },
			},
		);
		const first = await runCli(ws, "done-job.ts", [
			"SKALD-1",
			"-m",
			"Fixed it",
		]);
		expect(first.exitCode, first.stderr).toBe(0);
		const issue = fx.readForge(ws).issues["1"];
		expect(issue.state).toBe("closed");
		expect(fx.closedAs(issue)).toBe("completed");
		expect(issue.labels).toEqual([]);
		const count = () =>
			(fx.readForge(ws).issues["1"].comments as string[]).filter((c) =>
				c.includes("Fixed it"),
			).length;
		expect(count()).toBe(1);

		const rerun = await runCli(ws, "done-job.ts", [
			"SKALD-1",
			"-m",
			"Fixed it",
		]);
		expect(rerun.exitCode, rerun.stderr).toBe(0);
		expect(count()).toBe(1);
		expect(writesOf(rerun.requests)).toEqual([]);
	});

	test(`${name}: ttt done refuses to reopen an issue closed as canceled`, async () => {
		const ws = workspace(
			{ "1": fx.canceledSeed },
			{
				localIds: ["SKALD-1"],
				cached: { "SKALD-1": { status: LABEL, localStatus: "in-progress" } },
			},
		);
		const run = await runCli(ws, "done-job.ts", ["SKALD-1", "-m", "x"]);
		expect(run.exitCode).toBe(EXIT_CODES.refused);
		expect(run.stderr).toContain(fx.notReopened);
		expect(writesOf(run.requests)).toEqual([]);
		expect(fx.closedAs(fx.readForge(ws).issues["1"])).toBe("canceled");
	});

	test(`${name}: ttt cancel closes the issue as canceled and drops it from cycle.toon`, async () => {
		const ws = workspace(
			{ "1": { labels: [LABEL] } },
			{ localIds: ["SKALD-1"] },
		);
		const run = await runCli(ws, "cancel.ts", ["SKALD-1", "--yes"]);
		expect(run.exitCode, run.stderr).toBe(0);
		const issue = fx.readForge(ws).issues["1"];
		expect(issue.state).toBe("closed");
		expect(fx.closedAs(issue)).toBe("canceled");
		expect(cachedIds(ws)).toEqual([]);
	});

	test(`${name}: ttt assign sets the assignee by login; ttt edit sets the title and labels and keeps the status label`, async () => {
		const ws = workspace(
			{ "1": { labels: [LABEL], assignees: ["wayne930242"] } },
			{
				localIds: ["SKALD-1"],
				state: { assignable: ["wayne930242", "octocat"] },
			},
		);
		// octocat is a configured user only once init saw it; add it here
		const config = path.join(ws.dir, "config.toon");
		const text = readFileSync(config, "utf8");
		writeFileSync(
			config,
			text.replace(
				"users:",
				'users:\n  octocat:\n    id: "2"\n    login: octocat\n    email: ""\n    displayName: octocat',
			),
		);
		const assign = await runCli(ws, "assign.ts", ["SKALD-1", "-a", "octocat"]);
		expect(assign.exitCode, assign.stderr).toBe(0);
		expect(fx.readForge(ws).issues["1"].assignees).toEqual(["octocat"]);

		const edit = await runCli(ws, "edit.ts", [
			"SKALD-1",
			"-t",
			"Renamed",
			"-l",
			"bug",
		]);
		expect(edit.exitCode, edit.stderr).toBe(0);
		expect(fx.readForge(ws).issues["1"]).toMatchObject({
			title: "Renamed",
			labels: ["bug", LABEL],
		});

		const priority = await runCli(ws, "edit.ts", ["SKALD-1", "-p", "2"]);
		expect(priority.exitCode).toBe(EXIT_CODES.refused);
		expect(priority.stderr).toContain(`${name} issues have no priority field`);
		expect(priority.requests).toEqual([]);

		const relation = await runCli(ws, "edit.ts", [
			"SKALD-1",
			"-t",
			"Again",
			"--blocks",
			"2",
		]);
		expect(relation.exitCode).toBe(EXIT_CODES.refused);
		expect(relation.stderr).toContain("Relations are not supported");
		expect(writesOf(relation.requests)).toEqual([]);
	});

	test(`${name}: ttt claim adds the label and the login, keeps the other assignee, and records both`, async () => {
		const ws = workspace(
			{ "1": { assignees: ["octocat"] } },
			{
				localIds: ["SKALD-1"],
				state: { assignable: ["wayne930242", "octocat"] },
			},
		);
		const run = await runCli(ws, "claim.ts", ["1"]);
		expect(run.exitCode, run.stderr).toBe(0);
		expect(run.stdout).toContain(`${name}: SKALD-1 → ${LABEL}`);
		expect(fx.readForge(ws).issues["1"]).toMatchObject({
			labels: [LABEL],
			assignees: ["octocat", "wayne930242"],
		});
		expect(cached(ws)).toMatchObject({
			status: LABEL,
			localStatus: "in-progress",
			assignee: "wayne930242",
			assignees: ["octocat", "wayne930242"],
		});
	});

	test(`${name}: a re-claim of my own in-progress ticket writes nothing`, async () => {
		const ws = workspace(
			{ "1": { labels: [LABEL], assignees: ["wayne930242"] } },
			{ localIds: ["SKALD-1"] },
		);
		const run = await runCli(ws, "claim.ts", ["SKALD-1"]);
		expect(run.exitCode, run.stderr).toBe(0);
		expect(writesOf(run.requests)).toEqual([]);
		expect(cached(ws)?.localStatus).toBe("in-progress");
	});

	test(`${name}: a ticket in progress for someone else is refused before any write`, async () => {
		const ws = workspace(
			{ "1": { labels: [LABEL], assignees: ["octocat"] } },
			{ localIds: ["SKALD-1"] },
		);
		const before = readCycleText(ws);
		const run = await runCli(ws, "claim.ts", ["SKALD-1"]);
		expect(run.exitCode).toBe(EXIT_CODES.conflict);
		expect(run.stderr).toContain("assigned to octocat");
		expect(writesOf(run.requests)).toEqual([]);
		expect(readCycleText(ws)).toBe(before);
	});

	test(`${name}: sync --update pushes a local claim through the claim protocol`, async () => {
		const ws = workspace(
			{ "1": {} },
			{
				localIds: ["SKALD-1"],
				cached: { "SKALD-1": { status: "Open", localStatus: "in-progress" } },
			},
		);
		editLocal(ws, (text) =>
			text.replace("status_source: remote", "status_source: local"),
		);
		const run = await runCli(ws, "sync.ts", ["--update"]);
		expect(run.exitCode, run.stderr).toBe(0);
		expect(fx.readForge(ws).issues["1"]).toMatchObject({
			labels: [LABEL],
			assignees: ["wayne930242"],
		});
		expect(writesOf(run.requests).map(fx.describeWrite)).toEqual(
			fx.claimWrites,
		);
	});

	test(`${name}: an issue closed as canceled ends the local claim on it, in every sync`, async () => {
		for (const args of [["--update"], [], ["1", "--update"]]) {
			const ws = workspace(
				{ "1": fx.canceledSeed },
				{
					localIds: ["SKALD-1"],
					cached: { "SKALD-1": { status: "Open", localStatus: "in-progress" } },
				},
			);
			editLocal(ws, (text) =>
				text.replace("status_source: remote", "status_source: local"),
			);
			const run = await runCli(ws, "sync.ts", args);
			const label = `sync ${args.join(" ")}: ${run.stderr}`;
			expect(run.exitCode, label).toBe(0);
			expect(writesOf(run.requests), label).toEqual([]);
			if (args.includes("--update")) {
				expect(run.stdout).toContain(
					`SKALD-1 is Not planned at ${name}, closed there; not pushed`,
				);
			}
			// Gone after a full sync; asked for by id, it stays with no work on it
			expect(cached(ws)?.localStatus, label).toBe(
				args.includes("1") ? "pending" : undefined,
			);
		}
	});

	test(`${name}: a claimed issue closed at the source ends its work-store record at that sync (R4-F001)`, async () => {
		for (const [seed, ended] of [
			[fx.canceledSeed, "dropped"],
			[{ state: "closed" }, "done"],
		] as const) {
			const ws = workspace({ "1": { assignees: ["wayne930242"] } });
			const record = () => workStore(ws).list({ archived: true }).records[0];
			await runCli(ws, "sync.ts", []);
			await runCli(ws, "claim.ts", ["1"]);
			expect(record().local.state).toBe("claimed");
			editForge(ws, (state) => {
				Object.assign(state.issues["1"], { labels: [] }, seed);
			});
			const run = await runCli(ws, "sync.ts", []);
			expect(run.exitCode, run.stderr).toBe(0);
			expect(cachedIds(ws)).toEqual([]);
			expect(record().local.state).toBe(ended);
		}
	});

	test(`${name}: sync --update with no current user refuses the claim push instead of a bare label (rv2-F002)`, async () => {
		const ws = workspace(
			{ "1": {} },
			{
				localIds: ["SKALD-1"],
				cached: { "SKALD-1": { status: "Open", localStatus: "in-progress" } },
			},
		);
		editLocal(ws, (text) =>
			text
				.replace("status_source: remote", "status_source: local")
				.replace(/^current_user: .*\n/m, ""),
		);
		const run = await runCli(ws, "sync.ts", ["--update"]);
		expect(run.stdout + run.stderr).toContain(
			"no current user to claim it for: set current_user in local.toon",
		);
		expect(writesOf(run.requests)).toEqual([]);
		expect(fx.readForge(ws).issues["1"].labels ?? []).toEqual([]);
		expect(cached(ws)?.localStatus).toBe("in-progress");
	});
}
