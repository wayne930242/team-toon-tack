import { test } from "bun:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { decode, encode } from "@toon-format/toon";
import { EXIT_CODES } from "./lib/machine/index.js";
import {
	makeLinearWorkspace,
	moveRemote,
	readLocalStatuses,
	readRemote,
	runCli,
} from "./test-support/linear-workspace.js";
import {
	makeLocalWorkspace,
	runLocal,
	workStore,
} from "./test-support/local-workspace.js";

/** Trello + status_source=local workspace so `ttt done` never reaches a remote. */
function makeWorkspace(localStatus: string): string {
	const dir = mkdtempSync(path.join(tmpdir(), "ttt-done-test-"));

	writeFileSync(
		path.join(dir, "config.toon"),
		encode({
			source: { type: "trello" },
			teams: { dev: { id: "board-1", name: "Dev" } },
			users: { me: { id: "u1", email: "me@example.com", displayName: "Me" } },
			status_transitions: {
				todo: "Todo",
				in_progress: "In Progress",
				done: "Done",
			},
		}),
	);
	writeFileSync(
		path.join(dir, "local.toon"),
		encode({ current_user: "me", team: "dev", status_source: "local" }),
	);
	writeFileSync(
		path.join(dir, "cycle.toon"),
		encode({
			cycleId: "c1",
			cycleName: "Cycle 1",
			updatedAt: "2026-09-01T00:00:00.000Z",
			tasks: [
				{
					id: "MP-1",
					linearId: "card-1",
					sourceId: "card-1",
					sourceType: "trello",
					title: "Task MP-1",
					status: "Todo",
					localStatus,
					assignee: "me@example.com",
					priority: 3,
					labels: ["backend"],
				},
			],
		}),
	);

	return dir;
}

/** A repo with an older commit and a newer HEAD, so --commit is distinguishable. */
function makeRepo(): { dir: string; firstHash: string; headHash: string } {
	const dir = mkdtempSync(path.join(tmpdir(), "ttt-done-repo-"));
	const run = (cmd: string) =>
		execSync(cmd, { cwd: dir, encoding: "utf-8" }).trim();

	run("git init -q");
	run('git config user.email "test@example.com"');
	run('git config user.name "Test"');
	writeFileSync(path.join(dir, "f.txt"), "1\n");
	run("git add f.txt");
	run('git commit -q -m "older ticket commit"');
	writeFileSync(path.join(dir, "f.txt"), "2\n");
	run("git add f.txt");
	run('git commit -q -m "newer unrelated commit"');

	return {
		dir,
		firstHash: run("git rev-parse HEAD~1"),
		headHash: run("git rev-parse HEAD"),
	};
}

async function runDone(dir: string, args: string[], cwd?: string) {
	const proc = Bun.spawn(
		["bun", path.join(import.meta.dirname, "done-job.ts"), ...args],
		{
			cwd,
			env: { ...process.env, TOON_DIR: dir },
			stdin: "ignore",
			stdout: "pipe",
			stderr: "pipe",
		},
	);
	const [stdout, stderr] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
	]);
	await proc.exited;
	return { stdout, stderr, exitCode: proc.exitCode };
}

test("ttt done on a pending ticket fails with a hint naming claim and --from-remote", async () => {
	const dir = makeWorkspace("pending");

	const { stdout, stderr, exitCode } = await runDone(dir, ["MP-1"]);

	assert.equal(exitCode, EXIT_CODES.refused);
	assert.match(stderr, /MP-1 不在進行中狀態 \(目前: pending\)/);
	assert.match(stderr, /ttt claim MP-1/);
	assert.match(stderr, /ttt done MP-1 --from-remote/);
	assert.doesNotMatch(stdout, /沒有進行中的任務/);
});

test("standalone close without a commit posts its message once, never the checkout HEAD", async () => {
	const repo = makeRepo();
	const ws = makeLinearWorkspace({ "MP-1": { state: "s-progress" } });
	try {
		for (const extra of [[], ["--from-remote"]]) {
			const r = await runCli(
				ws,
				"../bin/cli.ts",
				["done", "MP-1", "-m", "Analysis complete", "--json", ...extra],
				{},
				undefined,
				repo.dir,
			);
			assert.equal(r.exitCode, 0, r.stderr);
			assert.equal(JSON.parse(r.stdout).data.commit, null);
			const { comments } = readRemote(ws)["MP-1"];
			assert.equal(comments.length, 1);
			assert.match(comments[0], /Analysis complete/);
			assert.doesNotMatch(
				comments[0],
				/Commit|Changes|newer unrelated commit/i,
			);
		}
	} finally {
		rmSync(repo.dir, { recursive: true, force: true });
	}
});

test("message-only done rerun tolerates surrounding whitespace on the posted comment", async () => {
	const body = "\n## ✅ 任務完成\n\nAnalysis complete\n";
	const ws = makeLinearWorkspace({
		"MP-1": { state: "s-done", comments: [body] },
	});
	const run = await runCli(ws, "done-job.ts", [
		"MP-1",
		"-m",
		"Analysis complete  ",
	]);
	assert.equal(run.exitCode, 0, run.stderr);
	assert.deepEqual(readRemote(ws)["MP-1"].comments, [body]);
});

test("ttt done --commit/--repo records that commit, not HEAD of the cwd", async () => {
	const dir = makeWorkspace("in-progress");
	const repo = makeRepo();

	const { stdout, exitCode } = await runDone(
		dir,
		["MP-1", "-m", "fixed", "--commit", repo.firstHash, "--repo", repo.dir],
		tmpdir(),
	);

	assert.equal(exitCode, 0);
	assert.match(stdout, new RegExp(`Commit: ${repo.firstHash.slice(0, 7)}`));
	assert.match(stdout, /older ticket commit/);
	assert.doesNotMatch(stdout, /newer unrelated commit/);
});

test("ttt done refuses --repo alone before reading or changing the ticket", async () => {
	const ws = makeLinearWorkspace({ "MP-1": { state: "s-progress" } });
	const r = await runCli(ws, "done-job.ts", [
		"MP-1",
		"-m",
		"fixed",
		"--repo",
		ws.dir,
	]);
	assert.equal(r.exitCode, EXIT_CODES.usage);
	assert.match(r.stderr, /--repo only applies with --commit/);
	assert.deepEqual(r.requests, []);
	assert.equal(readRemote(ws)["MP-1"].status, "In Progress");
});

test("ttt done --commit with an unreadable commit changes nothing and exits non-zero", async () => {
	const dir = makeWorkspace("in-progress");
	const repo = makeRepo();

	const { stderr, exitCode } = await runDone(
		dir,
		["MP-1", "--commit", "deadbeefnotacommit", "--repo", repo.dir],
		tmpdir(),
	);

	assert.equal(exitCode, EXIT_CODES.not_found);
	assert.match(stderr, /Cannot read commit deadbeefnotacommit/);
});

test("ttt done reports a missing option value with a non-zero exit", async () => {
	const dir = makeWorkspace("in-progress");

	const { stderr, exitCode } = await runDone(dir, ["MP-1", "--commit"]);

	assert.notEqual(exitCode, 0);
	assert.match(stderr, /--commit requires a value/);
});

test("ttt done with several IDs completes each, skips the done one, and fails on the refused one", async () => {
	const workspace = makeLinearWorkspace({
		"MP-1": { state: "s-review" },
		"MP-2": { state: "s-done" },
		"MP-3": { state: "s-review" },
		"MP-4": { state: "s-review" },
	});

	const { stdout, stderr, exitCode, requests } = await runCli(
		workspace,
		"done-job.ts",
		["MP-1", "MP-2", "MP-3", "MP-4", "--from-remote", "-m", "merged"],
		{ MOCK_LINEAR_FAIL_UPDATE: "MP-3" },
	);

	assert.equal(
		exitCode,
		EXIT_CODES.refused,
		"one failed ticket makes the run fail",
	);
	assert.match(stdout, /✅ MP-1 → Done/);
	assert.match(stdout, /⏭️ MP-2 already Done \(skipped\)/);
	assert.match(stdout, /❌ MP-3 failed: Failed to move MP-3 to Done/);
	assert.match(stdout, /✅ MP-4 → Done/);
	assert.match(stdout, /Done: 2, already done: 1, failed: 1/);
	assert.match(stderr, /Failed to move MP-3 to Done/);

	const remote = readRemote(workspace);
	assert.equal(remote["MP-1"].status, "Done");
	assert.equal(remote["MP-3"].status, "In Review");
	assert.equal(remote["MP-4"].status, "Done", "the batch goes on after MP-3");
	assert.deepEqual(
		requests.filter((r) => r.name === "updateIssue").map((r) => r.variables.id),
		["uuid-MP-1", "uuid-MP-3", "uuid-MP-4"],
		"the already-done ticket is never written to",
	);
	assert.equal(readLocalStatuses(workspace)["MP-1"], "completed");
});

test("ttt done with several IDs exits 0 when every ticket is done or already done", async () => {
	const workspace = makeLinearWorkspace({
		"MP-1": { state: "s-progress" },
		"MP-2": { state: "s-done" },
	});

	const { stdout, exitCode } = await runCli(workspace, "done-job.ts", [
		"MP-1",
		"MP-2",
		"-m",
		"merged",
	]);

	assert.equal(exitCode, 0);
	assert.match(stdout, /✅ MP-1 → Done/);
	assert.match(stdout, /⏭️ MP-2 already Done \(skipped\)/);
	assert.equal(readRemote(workspace)["MP-1"].status, "Done");
});

test("ttt done on one already completed ticket reports it and exits 0", async () => {
	const dir = makeWorkspace("completed");

	const { stdout, stderr, exitCode } = await runDone(dir, ["MP-1"]);

	assert.equal(exitCode, 0);
	assert.match(stdout, /MP-1 already Todo \(skipped\)/);
	assert.equal(stderr, "");
});

test("ttt done with an ID that does not resolve changes nothing", async () => {
	const workspace = makeLinearWorkspace(
		{ "MP-1": { state: "s-progress" }, "MP-9": { state: "s-progress" } },
		{ localIds: ["MP-1"] },
	);

	const { stderr, exitCode, requests } = await runCli(
		workspace,
		"done-job.ts",
		["MP-1", "MP-9", "-m", "merged"],
	);

	assert.equal(exitCode, EXIT_CODES.not_found);
	assert.match(stderr, /MP-9 not found in local data/);
	assert.match(stderr, /Nothing was changed/);
	assert.equal(
		requests.some((r) => /update|create/i.test(r.name)),
		false,
	);
	assert.equal(readRemote(workspace)["MP-1"].status, "In Progress");
});

test("ttt done under strict_review skips a ticket already at the testing status", async () => {
	const workspace = makeLinearWorkspace(
		{ "MP-1": { state: "s-review" }, "MP-2": { state: "s-progress" } },
		{ localConfig: { completion_mode: "strict_review" } },
	);

	const { stdout, exitCode, requests } = await runCli(
		workspace,
		"done-job.ts",
		["MP-1", "MP-2", "-m", "merged"],
	);

	assert.equal(exitCode, 0, stdout);
	assert.match(stdout, /⏭️ MP-1 already In Review \(skipped\)/);
	assert.match(stdout, /✅ MP-2 → In Review/);
	assert.deepEqual(
		requests.filter((r) => r.name === "updateIssue").map((r) => r.variables.id),
		["uuid-MP-2"],
	);
});

test("local-mode ttt done --from-remote without cycle.toon records nothing and exits 1 (A-F001)", async () => {
	const workspace = makeLinearWorkspace(
		{ "MP-1": { state: "s-progress" } },
		{ localConfig: { status_source: "local" } },
	);
	rmSync(path.join(workspace.dir, "cycle.toon"));

	const { stdout, stderr, exitCode, requests } = await runCli(
		workspace,
		"done-job.ts",
		["MP-1", "--from-remote", "-m", "merged"],
	);

	assert.equal(exitCode, EXIT_CODES.not_found, stdout);
	assert.doesNotMatch(stdout, /任務完成/);
	assert.match(stderr, /MP-1/);
	assert.equal(readRemote(workspace)["MP-1"].status, "In Progress");
	assert.equal(
		requests.some((r) => /update|create/i.test(r.name)),
		false,
	);
});

test("ttt done --from-remote -m rerun on a Done ticket posts the missing comment once (A-F002)", async () => {
	const workspace = makeLinearWorkspace({ "MP-1": { state: "s-progress" } });
	const repo = makeRepo();
	const args = [
		"MP-1",
		"--from-remote",
		"-m",
		"merged",
		"--commit",
		repo.firstHash,
		"--repo",
		repo.dir,
	];

	const first = await runCli(workspace, "done-job.ts", args, {
		MOCK_LINEAR_FAIL_QUERY: "createComment",
	});
	assert.equal(first.exitCode, EXIT_CODES.refused, first.stdout);
	assert.equal(readRemote(workspace)["MP-1"].status, "Done");
	assert.deepEqual(readRemote(workspace)["MP-1"].comments, []);

	const second = await runCli(workspace, "done-job.ts", args);
	assert.equal(second.exitCode, 0, second.stdout + second.stderr);
	assert.equal(readRemote(workspace)["MP-1"].comments.length, 1);
	assert.equal(
		second.requests.some((r) => r.name === "updateIssue"),
		false,
		"the status is not written again",
	);

	const third = await runCli(workspace, "done-job.ts", args);
	assert.equal(third.exitCode, 0);
	assert.equal(readRemote(workspace)["MP-1"].comments.length, 1);
});

test("ttt done --from-remote -m on a Done ticket whose comment cannot be posted exits 1 (A-F002)", async () => {
	const workspace = makeLinearWorkspace({ "MP-1": { state: "s-done" } });
	const repo = makeRepo();

	const { exitCode, stdout, stderr } = await runCli(
		workspace,
		"done-job.ts",
		[
			"MP-1",
			"--from-remote",
			"-m",
			"merged",
			"--commit",
			repo.firstHash,
			"--repo",
			repo.dir,
		],
		{ MOCK_LINEAR_FAIL_QUERY: "createComment" },
	);

	assert.equal(exitCode, EXIT_CODES.refused, stdout);
	assert.match(stderr, /MP-1 is Done, but the completion comment is missing/);
});

test("ttt done refuses a ticket canceled at Linear, claimed here or not (TWR-F003)", async () => {
	for (const claimed of [true, false]) {
		const ws = makeLinearWorkspace(
			{ "MP-1": { state: claimed ? "s-progress" : "s-canceled" } },
			{ localIds: claimed ? ["MP-1"] : [] },
		);
		moveRemote(ws, "MP-1", "s-canceled");
		const run = await runCli(ws, "done-job.ts", [
			"MP-1",
			"-m",
			"shipped",
			...(claimed ? [] : ["--from-remote"]),
		]);
		assert.equal(run.exitCode, EXIT_CODES.refused, run.stderr);
		assert.match(run.stderr, /MP-1 is canceled at Linear/);
		assert.match(run.stderr, /ttt status MP-1 --set todo/);
		assert.deepEqual(readRemote(ws)["MP-1"], {
			status: "Canceled",
			comments: [],
		});
	}
});

test("ttt done refuses a ticket canceled on the local board", async () => {
	const ws = await makeLocalWorkspace();
	await runLocal(ws, "create.ts", ["-t", "Dropped", "--no-interactive"]);
	await runLocal(ws, "cancel.ts", ["MP-1", "--yes"]);
	const run = await runLocal(ws, "done-job.ts", ["MP-1", "--from-remote"]);
	assert.equal(run.exitCode, EXIT_CODES.refused, run.stderr);
	assert.match(run.stderr, /MP-1 is canceled at the local board/);
});

test("ttt done moves the ticket and its parent where completion_mode says", async () => {
	const qa = (team: string) => ({
		qa_pm_teams: [{ team, testing_status: "Code Review" }],
	});
	// [mode, the parent's QA team, the ticket ends in, its parent, printed]
	for (const [mode, team, ticket, parent, printed] of [
		[
			"upstream_strict",
			"dev",
			"Done",
			"Code Review",
			["MP-1 → Done", "Parent PM-9 → Code Review"],
		],
		// The parent's team is no QA team: strict falls back to testing
		[
			"upstream_strict",
			"pm",
			"In Review",
			"In Progress",
			["MP-1 → Done", "MP-1 → In Review (fallback: parent PM-9"],
		],
		["upstream_not_strict", "pm", "Done", "In Progress", ["MP-1 → Done"]],
		[
			"strict_review",
			"dev",
			"In Review",
			"Code Review",
			["MP-1 → In Review", "Parent PM-9 → Code Review"],
		],
	] as const) {
		const ws = makeLinearWorkspace(
			{
				"PM-9": { state: "s-progress" },
				"MP-1": { state: "s-progress", parent: "PM-9" },
				// Handed off to testing: it does not hold the parent back
				"MP-2": { state: "s-review", parent: "PM-9" },
			},
			{ localConfig: { completion_mode: mode, ...qa(team) }, localIds: [] },
		);
		const run = await runCli(ws, "done-job.ts", ["MP-1", "--from-remote"]);
		const label = `${mode} ${team}: ${run.stdout}${run.stderr}`;
		assert.equal(run.exitCode, 0, label);
		const remote = readRemote(ws);
		assert.deepEqual(
			[remote["MP-1"].status, remote["PM-9"].status],
			[ticket, parent],
			label,
		);
		assert.deepEqual(
			run.stdout
				.split("\n")
				.filter((line) => line.startsWith("Linear: "))
				.map((line, i) => line.slice(8, 8 + (printed[i]?.length ?? 99))),
			[...printed],
			label,
		);
		assert.match(run.stdout, new RegExp(`Synced: MP-1 → ${ticket} `), label);
	}
});

test("ttt done finds a ticket, and its parent, that full-text search has not indexed", async () => {
	const qa = [{ team: "dev", testing_status: "Code Review" }];
	// [what search misses, more arguments, completion mode, the parent ends in]
	for (const [missed, args, localConfig, parent] of [
		["MP-1", ["--from-remote"], {}, "Done"],
		// The read-back that records the completion looks it up as well
		["MP-1", [], {}, "Done"],
		["PM-9", [], {}, "Done"],
		[
			"PM-9",
			[],
			{ completion_mode: "upstream_not_strict", qa_pm_teams: qa },
			"Code Review",
		],
	] as const) {
		const ws = makeLinearWorkspace(
			{
				"PM-9": { state: "s-progress" },
				"MP-1": { state: "s-progress", parent: "PM-9" },
			},
			{ localConfig },
		);
		const cyclePath = path.join(ws.dir, "cycle.toon");
		const cached = decode(readFileSync(cyclePath, "utf8"), {
			strict: false,
		}) as { tasks: { id: string; parentIssueId?: string }[] };
		for (const t of cached.tasks) if (t.id === "MP-1") t.parentIssueId = "PM-9";
		writeFileSync(cyclePath, encode(cached));

		const run = await runCli(
			ws,
			"done-job.ts",
			["MP-1", "-m", "Shipped", ...args],
			{ MOCK_LINEAR_SEARCH_MISS: missed },
		);
		const label = `${missed} ${JSON.stringify(localConfig)} ${args}: ${run.stderr}`;
		assert.equal(run.exitCode, 0, label);
		assert.equal(readRemote(ws)["MP-1"].status, "Done", label);
		assert.equal(readRemote(ws)["PM-9"].status, parent, label);
		assert.equal(readLocalStatuses(ws)["MP-1"], "completed", label);
	}
});

test("ttt done leaves a canceled or duplicate parent, and one with such a child moves (R4-F002, R4-F003)", async () => {
	const qa = {
		completion_mode: "upstream_not_strict",
		qa_pm_teams: [{ team: "dev", testing_status: "Code Review" }],
	};
	for (const [parent, sibling, localConfig, ends] of [
		["s-canceled", "s-done", {}, "Canceled"],
		["s-duplicate", "s-done", {}, "Duplicate"],
		["s-canceled", "s-done", qa, "Canceled"],
		["s-duplicate", "s-done", qa, "Duplicate"],
		// A duplicate sub-issue is finished: it does not hold the parent back
		["s-progress", "s-duplicate", {}, "Done"],
	] as const) {
		const ws = makeLinearWorkspace(
			{
				"PM-9": { state: parent },
				"MP-1": { state: "s-progress", parent: "PM-9" },
				"MP-2": { state: sibling, parent: "PM-9" },
			},
			{ localIds: [], localConfig },
		);
		const run = await runCli(ws, "done-job.ts", ["MP-1", "--from-remote"]);
		const label = `${parent} ${sibling} ${JSON.stringify(localConfig)}`;
		assert.equal(run.exitCode, 0, run.stderr);
		assert.equal(readRemote(ws)["MP-1"].status, "Done", label);
		assert.equal(readRemote(ws)["PM-9"].status, ends, label);
	}
});

test("ttt done leaves a ticket in any completed status there, in every completion mode, and posts the message (R4-F004)", async () => {
	const key = { MOCK_LINEAR_TEAM_KEY: "MP" };
	const qa = { qa_pm_teams: [{ team: "dev", testing_status: "Code Review" }] };
	for (const [localConfig, parent] of [
		[{ completion_mode: "simple" }, "Done"],
		[{ completion_mode: "strict_review", ...qa }, "Code Review"],
		[{ completion_mode: "upstream_strict", ...qa }, "Code Review"],
		[{ completion_mode: "upstream_strict" }, "In Progress"],
		[{ completion_mode: "upstream_not_strict", ...qa }, "Code Review"],
	] as const) {
		for (const state of ["s-released", "s-done"]) {
			for (const claimed of [false, true]) {
				const ws = makeLinearWorkspace(
					{
						"PM-9": { state: "s-progress" },
						"MP-1": { state: "s-todo", assigneeId: "u1", parent: "PM-9" },
					},
					{ localIds: [], localConfig },
				);
				if (claimed) {
					await runCli(ws, "sync.ts", ["MP-1"], key);
					await runCli(ws, "claim.ts", ["MP-1"], key);
				}
				moveRemote(ws, "MP-1", state);
				const run = await runCli(
					ws,
					"done-job.ts",
					["MP-1", "-m", "Shipped", ...(claimed ? [] : ["--from-remote"])],
					key,
				);
				const label = `${JSON.stringify(localConfig)} ${state} claimed=${claimed}: ${run.stdout}${run.stderr}`;
				assert.equal(run.exitCode, 0, label);
				const remote = readRemote(ws);
				assert.equal(
					remote["MP-1"].status,
					state === "s-done" ? "Done" : "Released",
					label,
				);
				assert.equal(remote["MP-1"].comments.length, 1, label);
				if (!claimed) continue;
				// A ticket claimed here still takes its parent along, as before
				assert.equal(remote["PM-9"].status, parent, label);
				assert.equal(readLocalStatuses(ws)["MP-1"], "completed", label);
				const [record] = workStore(ws).list({ archived: true }).records;
				assert.equal(record.local.state, "done", label);
			}
		}
	}
});

test("ttt done says a parent Linear refused to move did not move", async () => {
	const qa = { qa_pm_teams: [{ team: "dev", testing_status: "Code Review" }] };
	for (const [localConfig, ends] of [
		[{}, "Done"],
		// Strict falls back to testing when the parent cannot take it
		[{ completion_mode: "upstream_strict", ...qa }, "In Review"],
	] as const) {
		const ws = makeLinearWorkspace(
			{
				"PM-9": { state: "s-progress" },
				"MP-1": { state: "s-progress", parent: "PM-9" },
			},
			{ localIds: [], localConfig },
		);
		const run = await runCli(ws, "done-job.ts", ["MP-1", "--from-remote"], {
			MOCK_LINEAR_FAIL_UPDATE: "PM-9",
		});
		assert.equal(run.exitCode, 0, run.stderr);
		assert.doesNotMatch(run.stdout, /Parent PM-9 →/);
		assert.match(run.stderr, /Failed to update parent issue: .*uuid-PM-9/);
		assert.equal(readRemote(ws)["PM-9"].status, "In Progress");
		assert.equal(readRemote(ws)["MP-1"].status, ends);
	}
});

test("ttt done keeps every comment and attachment of a ticket with more than a page", async () => {
	const many = Array.from({ length: 60 }, (_, i) => i);
	const ws = makeLinearWorkspace({
		"MP-1": {
			state: "s-progress",
			comments: many.map((i) => `Note ${i}`),
			attachments: many.map((i) => ({
				id: `a${i}`,
				title: `File ${i}`,
				url: `https://example.com/${i}`,
			})),
		},
	});
	const run = await runCli(ws, "done-job.ts", ["MP-1", "-m", "Shipped"]);
	assert.equal(run.exitCode, 0, run.stderr);
	const [cached] = (
		decode(readFileSync(path.join(ws.dir, "cycle.toon"), "utf8"), {
			strict: false,
		}) as { tasks: { comments: unknown[]; attachments: unknown[] }[] }
	).tasks;
	assert.deepEqual(
		[cached.comments.length, cached.attachments.length],
		[61, 60],
	);
});
