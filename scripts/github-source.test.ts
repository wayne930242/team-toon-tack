/**
 * GitHub through the fake `gh` (test-support/bin/gh): init, sync, show,
 * show --remote, single-ticket sync, the read-only refusals, and what each
 * failure says. Nothing here reaches a real GitHub.
 */
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { decode } from "@toon-format/toon";
import {
	editForge,
	makeGitHubWorkspace,
	readCycleText,
} from "./test-support/github-workspace.js";
import {
	type LinearWorkspace,
	runCli,
} from "./test-support/linear-workspace.js";

const MAPPED = {
	in_progress: "status: in progress",
	in_review: "status: in review",
};

const ISSUES = {
	"1": { title: "Open one", assignees: ["wayne930242"] },
	"2": {
		title: "Shared",
		assignees: ["octocat", "wayne930242"],
		labels: ["status: in progress"],
		comments: ["first", "second"],
	},
	"3": { title: "Someone else's", assignees: ["octocat"] },
	"4": { title: "Done", state: "closed" as const, assignees: ["wayne930242"] },
	"5": { title: "A pull request", pull: true, assignees: ["wayne930242"] },
};

interface CachedTask {
	id: string;
	status: string;
	localStatus: string;
	assignee?: string;
	assignees?: string[];
	ref?: { provider: string; project: string; number: number };
	comments?: { body: string }[];
}

function cycle(ws: LinearWorkspace): { cycleId: string; tasks: CachedTask[] } {
	return decode(readCycleText(ws), { strict: false }) as unknown as {
		cycleId: string;
		tasks: CachedTask[];
	};
}

function config(ws: LinearWorkspace): Record<string, unknown> {
	return decode(readFileSync(path.join(ws.dir, "config.toon"), "utf8"), {
		strict: false,
	}) as Record<string, unknown>;
}

test("ttt sync takes the open issues assigned to the login, without pull requests", async () => {
	const ws = makeGitHubWorkspace(ISSUES, { labels: MAPPED });
	const run = await runCli(ws, "sync.ts", []);
	expect(run.exitCode, run.stderr).toBe(0);
	expect(run.stdout).toContain("✅ Synced 2 issues from wayne930242/skald.");
	const data = cycle(ws);
	expect(data.cycleId).toBe("wayne930242/skald");
	expect(data.tasks.map((t) => [t.id, t.status, t.localStatus])).toEqual([
		["SKALD-2", "status: in progress", "in-progress"],
		["SKALD-1", "Open", "pending"],
	]);
	const shared = data.tasks.find((t) => t.id === "SKALD-2");
	expect(shared?.assignee).toBe("wayne930242");
	expect(shared?.assignees).toEqual(["octocat", "wayne930242"]);
	expect(shared?.ref).toEqual({
		provider: "github",
		host: "github.com",
		project: "wayne930242/skald",
		number: 2,
	});
	expect(shared?.comments?.map((c) => c.body)).toEqual(["first", "second"]);
	// Reads only: every request is a GET
	expect(
		run.requests.every((r) => (r as { method?: string }).method === "GET"),
	).toBe(true);
});

test("ttt show lists and shows the synced issues; a bare number and '#n' resolve", async () => {
	const ws = makeGitHubWorkspace(ISSUES);
	expect((await runCli(ws, "sync.ts", [])).exitCode).toBe(0);
	const list = await runCli(ws, "show.ts", []);
	expect(list.stdout).toContain("SKALD-1: Open one");
	for (const id of ["SKALD-1", "1", "#1", "skald-1"]) {
		const one = await runCli(ws, "show.ts", [id]);
		expect({ id, exitCode: one.exitCode }).toEqual({ id, exitCode: 0 });
		expect(one.stdout).toContain("SKALD-1: Open one");
	}
});

test("ttt show <n> --remote reads the issue and its comments from GitHub", async () => {
	const ws = makeGitHubWorkspace(ISSUES);
	for (const id of [
		"2",
		"#2",
		"wayne930242/skald#2",
		"https://github.com/wayne930242/skald/issues/2",
	]) {
		const run = await runCli(ws, "show.ts", [id, "--remote", "--export"]);
		expect({ id, exitCode: run.exitCode }).toEqual({ id, exitCode: 0 });
		expect(run.stdout).toContain("## SKALD-2: Shared");
		expect(run.stdout).toContain("second");
	}
	const missing = await runCli(ws, "show.ts", ["404", "--remote"]);
	expect(missing.exitCode).toBe(1);
	expect(missing.stderr).toContain("Issue SKALD-404 not found in GitHub.");
});

test("ttt show --remote lists the repo's open issues for the login", async () => {
	const ws = makeGitHubWorkspace(ISSUES);
	const run = await runCli(ws, "show.ts", ["--remote"]);
	expect(run.exitCode, run.stderr).toBe(0);
	expect(run.stdout).toContain("SKALD-1: Open one");
	expect(run.stdout).toContain("SKALD-2: Shared");
	expect(run.stdout).not.toContain("SKALD-3");
	expect(run.stdout).not.toContain("SKALD-5");
});

test("ttt sync SKALD-3 syncs that issue and keeps the others", async () => {
	const ws = makeGitHubWorkspace(ISSUES, { localIds: ["SKALD-1"] });
	const run = await runCli(ws, "sync.ts", ["SKALD-3"]);
	expect(run.exitCode, run.stderr).toBe(0);
	expect(run.stdout).toContain("✅ Synced issue SKALD-3.");
	expect(
		cycle(ws)
			.tasks.map((t) => t.id)
			.sort(),
	).toEqual(["SKALD-1", "SKALD-3"]);
});

test("a failed single lookup leaves cycle.toon as it was (C4)", async () => {
	const ws = makeGitHubWorkspace(ISSUES, { localIds: ["SKALD-1", "SKALD-3"] });
	const before = readCycleText(ws);
	for (const status of ["500", "403", "429"]) {
		const run = await runCli(ws, "sync.ts", ["SKALD-3"], {
			MOCK_FORGE_FAIL_ISSUE: `3:${status}`,
		});
		expect(run.exitCode).toBe(1);
		expect(run.stderr).toContain(`GitHub API error (${status})`);
		expect(readCycleText(ws)).toBe(before);
	}
	const absent = await runCli(ws, "sync.ts", ["SKALD-9"]);
	expect(absent.exitCode).toBe(1);
	expect(absent.stderr).toContain("Issue SKALD-9 not found.");
	expect(readCycleText(ws)).toBe(before);
});

test("ttt sync <pr number> is refused and changes nothing", async () => {
	const ws = makeGitHubWorkspace(ISSUES, { localIds: ["SKALD-1"] });
	const before = readCycleText(ws);
	const run = await runCli(ws, "sync.ts", ["5"]);
	expect(run.exitCode).toBe(1);
	expect(run.stderr).toContain(
		"SKALD-5 is a pull request; ttt tickets are issues.",
	);
	expect(readCycleText(ws)).toBe(before);
});

test("every write command refuses on GitHub before any request", async () => {
	const ws = makeGitHubWorkspace(ISSUES, {
		labels: MAPPED,
		localIds: ["SKALD-1"],
	});
	const runs: [string, string[]][] = [
		["claim.ts", ["SKALD-1"]],
		["done-job.ts", ["SKALD-1", "-m", "x"]],
		["comment.ts", ["SKALD-1", "-m", "x"]],
		["create.ts", ["-t", "New"]],
		["assign.ts", ["SKALD-1", "wayne930242"]],
		["edit.ts", ["SKALD-1", "--title", "x"]],
		["cancel.ts", ["SKALD-1", "--yes"]],
		["status.ts", ["SKALD-1", "--set", "in-progress"]],
		["sync.ts", ["--update"]],
		["order.ts", ["review", "skald/2026-11-30-a", "SKALD-1"]],
	];
	const before = readCycleText(ws);
	for (const [script, args] of runs) {
		const run = await runCli(ws, script, args);
		expect({ script, exitCode: run.exitCode }).toEqual({ script, exitCode: 1 });
		expect({ script, stderr: run.stderr }).toEqual({
			script,
			stderr: expect.stringContaining(
				"GitHub writes arrive in the next release",
			),
		});
		expect({ script, requests: run.requests }).toEqual({
			script,
			requests: [],
		});
	}
	expect(readCycleText(ws)).toBe(before);
});

test("ttt status without --set reads on GitHub", async () => {
	const ws = makeGitHubWorkspace(ISSUES, { localIds: ["SKALD-1"] });
	const run = await runCli(ws, "status.ts", ["SKALD-1"]);
	expect(run.exitCode, run.stderr).toBe(0);
});

test("gh not logged in names 'gh auth login --hostname <host>'", async () => {
	const ws = makeGitHubWorkspace(ISSUES);
	const run = await runCli(ws, "sync.ts", [], { MOCK_GH_LOGGED_OUT: "1" });
	expect(run.exitCode).toBe(1);
	expect(run.stderr).toContain(
		"gh is not logged in to github.com: run 'gh auth login --hostname github.com'.",
	);
});

test("gh missing says how to install and log in", async () => {
	const ws = makeGitHubWorkspace(ISSUES);
	const bin = mkdtempSync(path.join(tmpdir(), "ttt-nogh-"));
	symlinkSync(process.execPath, path.join(bin, "bun"));
	try {
		const run = await runCli(ws, "sync.ts", [], { PATH: bin });
		expect(run.exitCode).toBe(1);
		expect(run.stderr).toContain("GitHub CLI (gh) is not installed");
		expect(run.stderr).toContain("gh auth login --hostname github.com");
	} finally {
		rmSync(bin, { recursive: true, force: true });
	}
});

test("a repo the login cannot read fails the sync, never as 'not found'", async () => {
	const ws = makeGitHubWorkspace(ISSUES);
	const run = await runCli(ws, "sync.ts", [], { MOCK_FORGE_FAIL_REPO: "404" });
	expect(run.exitCode).toBe(1);
	expect(run.stderr).toContain(
		"GitHub API error (404) reading wayne930242/skald on github.com",
	);
});

test("ttt config teams refuses on GitHub", async () => {
	const ws = makeGitHubWorkspace(ISSUES);
	const run = await runCli(ws, "config.ts", ["teams"]);
	expect(run.exitCode).toBe(1);
	expect(run.stderr).toContain("GitHub has none");
});

test("ttt init --source github writes the repo, logins, and mapped labels, and creates no label", async () => {
	const ws = makeGitHubWorkspace(ISSUES, {
		bare: true,
		state: { assignable: ["wayne930242", "octocat"] },
	});
	const run = await runCli(
		ws,
		"init.ts",
		[
			"--source",
			"github",
			"--repo",
			"wayne930242/skald",
			"--in-progress-label",
			"Status: In Progress",
			"-y",
		],
		{},
		undefined,
		ws.dir,
	);
	expect(run.exitCode, run.stdout + run.stderr).toBe(0);
	expect(
		run.requests.every((r) => (r as { method?: string }).method === "GET"),
	).toBe(true);
	const written = config(ws);
	expect(written.source).toEqual({
		type: "github",
		github: {
			host: "github.com",
			repo: "wayne930242/skald",
			key: "SKALD",
			labels: { in_progress: "status: in progress" },
		},
	});
	expect(written.users).toEqual({
		wayne930242: {
			id: expect.any(String),
			login: "wayne930242",
			email: "",
			displayName: "wayne930242",
		},
		octocat: {
			id: expect.any(String),
			login: "octocat",
			email: "",
			displayName: "octocat",
		},
	});
	expect(written.status_transitions).toEqual({
		todo: "Open",
		in_progress: "status: in progress",
		done: "Closed",
	});
	// The written workspace syncs
	const sync = await runCli(ws, "sync.ts", []);
	expect(sync.exitCode, sync.stderr).toBe(0);
	expect(sync.stdout).toContain("✅ Synced 2 issues from wayne930242/skald.");
});

test("ttt init --source github refuses a label the repo lacks, listing its labels", async () => {
	const ws = makeGitHubWorkspace(ISSUES, { bare: true });
	const run = await runCli(
		ws,
		"init.ts",
		[
			"--source",
			"github",
			"--repo",
			"wayne930242/skald",
			"--in-review-label",
			"nope",
			"-y",
		],
		{},
		undefined,
		ws.dir,
	);
	expect(run.exitCode).toBe(1);
	expect(run.stderr).toContain(
		'--in-review-label "nope" is not a label of this repo, and ttt never creates labels.',
	);
	expect(run.stderr).toContain('"status: in review"');
});

test("ttt init --source github -y without --repo fails naming the flag", async () => {
	const ws = makeGitHubWorkspace(ISSUES, { bare: true });
	const run = await runCli(
		ws,
		"init.ts",
		["--source", "github", "-y"],
		{},
		undefined,
		ws.dir,
	);
	expect(run.exitCode).toBe(1);
	expect(run.stderr).toContain("--source github needs --repo <owner/name>");
	expect(run.requests).toEqual([]);
});

test("a login is matched case-insensitively among several assignees", async () => {
	const ws = makeGitHubWorkspace(ISSUES);
	editForge(ws, (state) => {
		state.issues["3"].assignees = ["octocat", "WAYNE930242"];
	});
	const run = await runCli(ws, "sync.ts", []);
	expect(run.exitCode, run.stderr).toBe(0);
	const three = cycle(ws).tasks.find((t) => t.id === "SKALD-3");
	expect(three?.assignee).toBe("WAYNE930242");
});
