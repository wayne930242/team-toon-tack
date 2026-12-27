/**
 * `ttt done --list <file|->`: several tickets closed in one run, each with
 * its own commit, repository and message, whether or not anyone claimed it.
 */
import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { EXIT_CODES } from "./lib/machine/index.js";
import {
	makeGitHubWorkspace,
	readForge,
} from "./test-support/github-workspace.js";
import {
	type LinearWorkspace,
	makeLinearWorkspace,
	readRemote,
	runCli,
} from "./test-support/linear-workspace.js";

/** A repository with one commit, its subject `subject`. */
function repo(subject: string): { dir: string; sha: string } {
	const dir = mkdtempSync(path.join(tmpdir(), "ttt-done-list-"));
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
	git("init", "-q");
	git("config", "user.email", "test@example.com");
	git("config", "user.name", "Test");
	writeFileSync(path.join(dir, "f.txt"), subject);
	git("add", "f.txt");
	git("commit", "-q", "-m", subject);
	return { dir, sha: git("rev-parse", "HEAD") };
}

async function doneList(
	ws: LinearWorkspace,
	entries: unknown,
	args: string[] = [],
	env: Record<string, string> = {},
) {
	const run = await runCli(
		ws,
		"../bin/cli.ts",
		["done", "--list", "-", ...args, "--json"],
		env,
		JSON.stringify(entries),
	);
	const out = JSON.parse(run.stdout);
	return { ...run, out, data: out.ok ? out.data : out.error.details?.result };
}

test("each ticket gets its own commit and message, claimed or not", async () => {
	const a = repo("fix a");
	const b = repo("fix b");
	const ws = makeLinearWorkspace(
		{
			"MP-1": { state: "s-todo" },
			"MP-2": { state: "s-review" },
			"MP-3": { state: "s-progress" },
		},
		{ localIds: [] },
	);
	const run = await doneList(ws, [
		{ id: "mp-1", commit: a.sha, repo: a.dir, message: "Note one" },
		{ id: "MP-2", commit: b.sha, repo: b.dir, message: "Note two" },
		{ id: "MP-3" },
	]);
	expect(run.exitCode, run.stderr).toBe(0);
	const remote = readRemote(ws);
	expect(Object.values(remote).map((t) => t.status)).toEqual([
		"Done",
		"Done",
		"Done",
	]);
	expect(remote["MP-1"].comments.length).toBe(1);
	expect(remote["MP-1"].comments[0]).toContain("Note one");
	expect(remote["MP-1"].comments[0]).toContain(a.sha.slice(0, 7));
	expect(remote["MP-2"].comments[0]).toContain("Note two");
	expect(remote["MP-2"].comments[0]).toContain(b.sha.slice(0, 7));
	expect(remote["MP-3"].comments).toEqual([]);
	expect(
		run.data.tickets.map((t: Record<string, unknown>) => [
			t.id,
			t.outcome,
			t.commit,
		]),
	).toEqual([
		["MP-1", "done", a.sha],
		["MP-2", "done", b.sha],
		["MP-3", "done", undefined],
	]);
});

test("one failure stops only its ticket, and the exit code says so", async () => {
	const a = repo("fix a");
	const ws = makeLinearWorkspace(
		{
			"MP-1": { state: "s-progress" },
			"MP-2": { state: "s-progress" },
			"MP-3": { state: "s-progress" },
			"MP-4": { state: "s-done" },
		},
		{ localIds: [] },
	);
	const entries = [
		{ id: "MP-1", commit: "nosuchcommit", repo: a.dir, message: "m" },
		{ id: "MP-99", message: "m" },
		{ id: "MP-2", message: "m" },
		{ id: "MP-3", message: "m" },
		{ id: "MP-4" },
	];
	const run = await doneList(ws, entries, [], {
		MOCK_LINEAR_FAIL_UPDATE: "MP-2",
	});
	expect(run.exitCode).toBe(EXIT_CODES.not_found);
	expect(
		run.data.tickets.map((t: Record<string, unknown>) => [
			t.id,
			t.outcome,
			t.code,
		]),
	).toEqual([
		["MP-1", "failed", "not_found"],
		["MP-99", "failed", "not_found"],
		["MP-2", "failed", "refused"],
		["MP-3", "done", undefined],
		["MP-4", "already-done", undefined],
	]);
	const remote = readRemote(ws);
	expect(remote["MP-1"].status).toBe("In Progress");
	expect(remote["MP-3"].status).toBe("Done");
});

test("a malformed list changes nothing and exits 2", async () => {
	const ws = makeLinearWorkspace({ "MP-1": { state: "s-progress" } });
	const run = await doneList(ws, [
		{ id: "MP-1", message: "m" },
		{ id: "mp-1", message: "n" },
	]);
	expect(run.exitCode).toBe(EXIT_CODES.usage);
	expect(run.out.error.message).toContain("MP-1 is listed twice");
	expect(run.requests).toEqual([]);
	expect(readRemote(ws)["MP-1"].status).toBe("In Progress");
});

test("--list takes no ticket ids and none of the options its entries carry", async () => {
	const ws = makeLinearWorkspace({ "MP-1": { state: "s-progress" } });
	for (const args of [["MP-1"], ["-m", "x"], ["--commit", "abc"]]) {
		const run = await doneList(ws, [{ id: "MP-1" }], args);
		expect(run.exitCode).toBe(EXIT_CODES.usage);
		expect(run.out.error.message).toContain("--list names the tickets itself");
		expect(run.requests).toEqual([]);
	}
});

test("a ticket a work order holds is refused alone, and closes with --force", async () => {
	const ws = makeLinearWorkspace({
		"MP-1": { state: "s-todo" },
		"MP-2": { state: "s-progress" },
	});
	const claim = await runCli(ws, "claim.ts", [
		"MP-1",
		"--order",
		"auto",
		"--project",
		"app",
	]);
	expect(claim.exitCode, claim.stderr).toBe(0);
	const entries = [
		{ id: "MP-1", message: "a" },
		{ id: "MP-2", message: "b" },
	];
	const run = await doneList(ws, entries);
	expect(run.exitCode).toBe(EXIT_CODES.refused);
	expect(run.data.tickets[0].outcome).toBe("failed");
	expect(run.data.tickets[0].reason).toContain("work order app/");
	expect(run.data.tickets[1].outcome).toBe("done");
	expect(readRemote(ws)["MP-1"].status).toBe("In Progress");
	const forced = await doneList(ws, entries, ["--force"]);
	expect(forced.exitCode, forced.stderr).toBe(0);
	expect(readRemote(ws)["MP-1"].status).toBe("Done");
});

test("the parent that closes with its last child is named on that child", async () => {
	const ws = makeLinearWorkspace(
		{
			"MP-1": { state: "s-progress" },
			"MP-2": { state: "s-progress", parent: "MP-1" },
			"MP-3": { state: "s-progress", parent: "MP-1" },
		},
		{ localIds: [] },
	);
	const run = await doneList(ws, [{ id: "MP-2" }, { id: "MP-3" }]);
	expect(run.exitCode, run.stderr).toBe(0);
	expect(
		run.data.tickets.map((t: Record<string, unknown>) => t.parent),
	).toEqual([undefined, { id: "MP-1", status: "Done" }]);
	expect(readRemote(ws)["MP-1"].status).toBe("Done");
});

test("GitHub: issues nobody claimed close from a file, each with its note", async () => {
	const ws = makeGitHubWorkspace({
		"1": { title: "Mine" },
		"2": { title: "Theirs", assignees: ["octocat"] },
	});
	const file = path.join(ws.dir, "close.json");
	writeFileSync(
		file,
		JSON.stringify([
			{ id: "1", message: "In 1.2.0" },
			{ id: "#2", message: "Also in 1.2.0" },
			{ id: "other/repo#3", message: "x" },
		]),
	);
	const run = await runCli(ws, "done-job.ts", ["--list", file]);
	expect(run.exitCode).toBe(EXIT_CODES.usage);
	const { issues } = readForge(ws);
	expect([issues["1"].state, issues["2"].state]).toEqual(["closed", "closed"]);
	expect(String(issues["2"].comments)).toContain("Also in 1.2.0");
	expect(run.stdout).toContain("❌ other/repo#3 failed");
	expect(run.stdout).toContain("Done: 2, already done: 0, failed: 1");
});

test("a canceled Linear ticket is refused with the way out, and the others still close (TWR-F003)", async () => {
	const ws = makeLinearWorkspace(
		{ "MP-1": { state: "s-canceled" }, "MP-2": { state: "s-progress" } },
		{ localIds: [] },
	);
	const run = await doneList(ws, [
		{ id: "MP-1", message: "shipped" },
		{ id: "MP-2", message: "shipped" },
	]);
	expect(run.exitCode).toBe(EXIT_CODES.refused);
	const [canceled, closed] = run.data.tickets;
	expect([canceled.outcome, canceled.code]).toEqual(["failed", "refused"]);
	expect(canceled.reason).toContain("MP-1 is canceled at Linear");
	expect(canceled.reason).toContain("ttt status MP-1 --set todo");
	expect(closed.outcome).toBe("done");
	const remote = readRemote(ws);
	expect(remote["MP-1"]).toEqual({ status: "Canceled", comments: [] });
	expect(remote["MP-2"].status).toBe("Done");
});

test("each result says whether a comment was posted, and names the title (TWR-F006)", async () => {
	const ws = makeLinearWorkspace(
		{
			"MP-1": { state: "s-done", comments: ["old closing note"] },
			"MP-2": { state: "s-progress" },
			"MP-3": { state: "s-progress" },
		},
		{ localIds: [] },
	);
	const entries = [
		{ id: "MP-1", message: "shipped" },
		{ id: "MP-2", message: "shipped" },
		{ id: "MP-3" },
	];
	const facts = (run: Awaited<ReturnType<typeof doneList>>) =>
		run.data.tickets.map((t: Record<string, unknown>) => [
			t.outcome,
			t.commented,
			t.title,
		]);
	expect(facts(await doneList(ws, entries))).toEqual([
		["already-done", true, "Task MP-1"],
		["done", true, "Task MP-2"],
		["done", undefined, "Task MP-3"],
	]);
	expect(readRemote(ws)["MP-1"].comments.length).toBe(2);
	expect(facts(await doneList(ws, entries))).toEqual([
		["already-done", undefined, "Task MP-1"],
		["already-done", undefined, "Task MP-2"],
		["already-done", undefined, "Task MP-3"],
	]);
});

test("status_source local: the result says only this machine recorded it (TWR-F010)", async () => {
	const ws = makeLinearWorkspace(
		{ "MP-1": { state: "s-progress" } },
		{ localConfig: { status_source: "local" } },
	);
	const run = await doneList(ws, [{ id: "MP-1", message: "shipped" }]);
	expect(run.exitCode, run.stderr).toBe(0);
	const [ticket] = run.data.tickets;
	expect([ticket.outcome, ticket.localOnly, ticket.commented]).toEqual([
		"done",
		true,
		undefined,
	]);
	expect(readRemote(ws)["MP-1"]).toEqual({
		status: "In Progress",
		comments: [],
	});
});

test("a parent that moved is named even when the ticket's own comment failed (TWR-F004)", async () => {
	const ws = makeLinearWorkspace(
		{
			"MP-1": { state: "s-progress", parent: "MP-9" },
			"MP-9": { state: "s-progress" },
		},
		{ localIds: [] },
	);
	const run = await doneList(ws, [{ id: "MP-1", message: "shipped" }], [], {
		MOCK_LINEAR_REFUSE_COMMENT: "MP-1",
	});
	expect(run.exitCode).toBe(EXIT_CODES.refused);
	expect(run.data.tickets[0].outcome).toBe("failed");
	expect(run.data.tickets[0].parent).toEqual({ id: "MP-9", status: "Done" });
});

test("a Linear ticket marked a duplicate is refused like a canceled one", async () => {
	const ws = makeLinearWorkspace(
		{ "MP-1": { state: "s-duplicate" } },
		{ localIds: [] },
	);
	const run = await doneList(ws, [{ id: "MP-1", message: "shipped" }]);
	expect(run.exitCode).toBe(EXIT_CODES.refused);
	expect(run.data.tickets[0].reason).toContain(
		"is canceled at Linear (Duplicate)",
	);
	expect(readRemote(ws)["MP-1"]).toEqual({ status: "Duplicate", comments: [] });
});

for (const route of ["--list", "several ids"] as const) {
	test(`${route}: a ticket that closed before Linear went away is reported as Done (R2-F002)`, async () => {
		const ws = makeLinearWorkspace({
			"MP-1": { state: "s-progress", parent: "MP-9" },
			"MP-2": { state: "s-progress" },
			"MP-9": { state: "s-progress" },
		});
		const env = { MOCK_LINEAR_DOWN_AFTER: "createComment" };
		const list = route === "--list";
		const run = await runCli(
			ws,
			"../bin/cli.ts",
			list
				? ["done", "--list", "-", "--json"]
				: ["done", "MP-1", "MP-2", "--from-remote", "-m", "shipped", "--json"],
			env,
			list
				? JSON.stringify([
						{ id: "MP-1", message: "shipped" },
						{ id: "MP-2", message: "shipped" },
					])
				: undefined,
		);
		expect(run.exitCode).not.toBe(0);
		const [closed, untouched] = JSON.parse(run.stdout).error.details.result
			.tickets;
		expect(closed).toMatchObject({
			id: "MP-1",
			outcome: "failed",
			code: "network",
			title: "Task MP-1",
			commented: true,
			parent: { id: "MP-9", status: "Done" },
		});
		expect(closed.reason).toMatch(
			/^MP-1 is Done and its completion comment is posted; reading it back failed \(.*hang up/i,
		);
		expect(untouched.outcome).toBe("failed");
		expect(untouched.reason).not.toContain("is Done");
		const remote = readRemote(ws);
		expect(remote["MP-1"].status).toBe("Done");
		expect(remote["MP-1"].comments.length).toBe(1);
		expect(remote["MP-2"]).toEqual({ status: "In Progress", comments: [] });
	});
}
