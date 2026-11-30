/**
 * GitLab plain issues through the fake `glab` (test-support/bin/glab): the
 * shared forge suites (forge-source.cases.ts, forge-writes.cases.ts) with
 * GitLab's answers, and what only GitLab has: IIDs apart from ids, a
 * project in nested groups, merge requests and incidents refused, the
 * single-assignee plan (G3), cancel by a mapped label, --parent refused,
 * and a token without the api scope. Nothing here reaches a real GitLab.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { decode } from "@toon-format/toon";
import {
	type ForgeFixture,
	type ForgeRequest,
	forgeSourceCases,
} from "./forge-source.cases.js";
import { forgeWriteCases } from "./forge-writes.cases.js";
import { EXIT_CODES } from "./lib/machine/index.js";
import {
	editForge,
	readCycleText,
	readForge,
} from "./test-support/forge-workspace.js";
import {
	CANCELED,
	GITLAB_PROJECT,
	makeGitLabWorkspace,
} from "./test-support/gitlab-workspace.js";
import { runCli } from "./test-support/linear-workspace.js";
import { fixtureConfig } from "./test-support/personal-home.js";

const LABEL = "status: in progress";
const MAPPED = {
	in_progress: LABEL,
	in_review: "status: in review",
	canceled: CANCELED,
};
const ENCODED = encodeURIComponent(GITLAB_PROJECT);

const gitlab: ForgeFixture = {
	provider: "gitlab",
	name: "GitLab",
	host: "gitlab.com",
	project: GITLAB_PROJECT,
	configKey: "source.gitlab",
	cli: "glab",
	mapped: MAPPED,
	labelList: `"bug", "status: in progress", "status: in review", "${CANCELED}"`,
	nonIssue: {
		seed: { kind: "incident" },
		refusal: "SKALD-5 is an incident; ttt tickets are plain issues.",
	},
	issueUrl: (n) => `https://gitlab.com/${GITLAB_PROJECT}/-/issues/${n}`,
	workspace: makeGitLabWorkspace,
	readForge,
	editForge,
	loggedOut: { MOCK_GLAB_LOGGED_OUT: "1" },
	loggedOutMessage:
		"glab is not logged in to gitlab.com: run 'glab auth login --hostname gitlab.com'.",
	initArgs: ["--source", "gitlab", "--project", GITLAB_PROJECT],
	initSource: (labels) => ({
		type: "gitlab",
		gitlab: {
			host: "gitlab.com",
			project: GITLAB_PROJECT,
			key: "SKALD",
			labels,
			multi_assignee: false,
		},
	}),
	missingRepoMessage: "--source gitlab needs --project <group/name>",
	closedAs: (seed) => {
		if (seed.state !== "closed") return undefined;
		return (seed.labels ?? []).includes(CANCELED) ? "canceled" : "completed";
	},
	canceledSeed: { state: "closed", labels: [CANCELED] },
	notReopened:
		"SKALD-1 is closed as canceled at GitLab; ttt does not reopen it",
	describeWrite: (r) =>
		`${r.method} ${Object.keys((r.body ?? {}) as object).join(",")}`,
	claimWrites: ["PUT add_labels", "PUT assignee_ids"],
};

forgeSourceCases(gitlab);
forgeWriteCases(gitlab);

const requestsOf = (requests: unknown[]) => requests as ForgeRequest[];
const writesOf = (requests: unknown[]) =>
	requestsOf(requests).filter((r) => r.method !== "GET");

test("GitLab: merge requests, incidents, work items, and other projects or hosts are refused as tickets", async () => {
	const ws = makeGitLabWorkspace({ "1": {} }, { localIds: ["SKALD-1"] });
	const cases: [string, string][] = [
		["!5", "!5 is a merge request; ttt tickets are issues"],
		[
			`https://gitlab.com/${GITLAB_PROJECT}/-/merge_requests/5`,
			"is a merge request; ttt tickets are issues",
		],
		[
			`https://gitlab.com/${GITLAB_PROJECT}/-/work_items/5`,
			"is a work item; ttt tickets are plain issues",
		],
		[
			`https://gitlab.com/${GITLAB_PROJECT}/-/issues/incident/5`,
			"is an incident; ttt tickets are plain issues",
		],
		[
			"wayne930242/games/other#5",
			`SKALD workspaces take ${GITLAB_PROJECT} on gitlab.com only`,
		],
		[
			`https://gitlab.example.com/${GITLAB_PROJECT}/-/issues/5`,
			`SKALD workspaces take ${GITLAB_PROJECT} on gitlab.com only`,
		],
	];
	for (const [input, message] of cases) {
		const run = await runCli(ws, "show.ts", [input, "--remote"]);
		expect({ input, exitCode: run.exitCode }).toEqual({
			input,
			exitCode: EXIT_CODES.usage,
		});
		expect(run.stderr).toContain(message);
		expect({ input, requests: run.requests }).toEqual({ input, requests: [] });
	}
});

test("GitLab: tickets are IIDs, never the issue's global id, and the nested project is URL-encoded", async () => {
	const ws = makeGitLabWorkspace({ "2": { title: "Second" } });
	const show = await runCli(ws, "show.ts", ["SKALD-2", "--remote", "--export"]);
	expect(show.exitCode, show.stderr).toBe(0);
	expect(show.stdout).toContain("## SKALD-2: Second");
	const created = await runCli(ws, "create.ts", ["-t", "Third"]);
	expect(created.exitCode, created.stderr).toBe(0);
	expect(created.stdout).toContain("✅ Created SKALD-3: Third");
	const paths = requestsOf([...show.requests, ...created.requests]).map(
		(r) => r.path,
	);
	expect(paths.length).toBeGreaterThan(0);
	for (const p of paths.filter((p) => p.startsWith("projects/"))) {
		expect(p.startsWith(`projects/${ENCODED}`)).toBe(true);
	}
	// The mock's global ids are 9000 + IID: none of them is ever asked for
	expect(paths.some((p) => /\/issues\/900\d/.test(p))).toBe(false);
	expect(paths).toContain(`projects/${ENCODED}/issues/2`);
});

test("GitLab single assignee: a ticket assigned to someone else is refused before any write (G3)", async () => {
	const ws = makeGitLabWorkspace(
		{ "1": { assignees: ["octocat"] } },
		{
			labels: MAPPED,
			localIds: ["SKALD-1"],
			multiAssignee: false,
			state: { assignable: ["wayne930242", "octocat"] },
		},
	);
	const before = readCycleText(ws);
	const run = await runCli(ws, "claim.ts", ["SKALD-1"]);
	expect(run.exitCode).toBe(EXIT_CODES.refused);
	expect(run.stderr).toContain(
		"it is assigned to octocat, and this forge keeps one assignee: claiming would replace them",
	);
	expect(writesOf(run.requests)).toEqual([]);
	expect(readForge(ws).issues["1"].assignees).toEqual(["octocat"]);
	expect(readCycleText(ws)).toBe(before);
});

test("GitLab single assignee: a claimer assigned between the label and the assignee write is not replaced (G3)", async () => {
	const ws = makeGitLabWorkspace(
		{ "1": {} },
		{
			labels: MAPPED,
			localIds: ["SKALD-1"],
			multiAssignee: false,
			state: { assignable: ["wayne930242", "octocat"] },
		},
	);
	const run = await runCli(ws, "claim.ts", ["SKALD-1"], {
		MOCK_FORGE_CONTEST: "1:octocat",
	});
	expect(run.exitCode).toBe(EXIT_CODES.refused);
	expect(run.stderr).toContain("assigned to octocat");
	const issue = readForge(ws).issues["1"];
	expect(issue.assignees).toEqual(["octocat"]);
	// The label is the other claimer's now: it stays
	expect(issue.labels).toEqual([LABEL]);
	expect(
		writesOf(run.requests).some(
			(r) => "assignee_ids" in ((r.body ?? {}) as object),
		),
	).toBe(false);
});

test("GitLab configured for several assignees on a single-assignee plan: the claim is refused and taken back", async () => {
	const ws = makeGitLabWorkspace(
		{ "1": { assignees: ["octocat"] } },
		{
			labels: MAPPED,
			localIds: ["SKALD-1"],
			state: { assignable: ["wayne930242", "octocat"], multiAssignee: false },
		},
	);
	const run = await runCli(ws, "claim.ts", ["SKALD-1"]);
	expect(run.exitCode).toBe(EXIT_CODES.refused);
	expect(run.stderr).toContain(
		"GitLab kept one assignee: this GitLab keeps one per issue, so set source.gitlab.multi_assignee to false",
	);
	const issue = readForge(ws).issues["1"];
	expect(issue.assignees).toEqual(["octocat"]);
	expect(issue.labels ?? []).toEqual([]);
});

test("GitLab: cancel without labels.canceled is refused naming the key, before any request", async () => {
	const ws = makeGitLabWorkspace(
		{ "1": {} },
		{ labels: { in_progress: LABEL }, localIds: ["SKALD-1"] },
	);
	const run = await runCli(ws, "cancel.ts", ["SKALD-1", "--yes"]);
	expect(run.exitCode).toBe(EXIT_CODES.refused);
	expect(run.stderr).toContain("source.gitlab.labels.canceled");
	expect(run.stderr).toContain("ttt label bind canceled");
	expect(run.requests).toEqual([]);
	expect(readForge(ws).issues["1"].state ?? "open").toBe("open");
});

test("GitLab: --parent is refused before any write", async () => {
	const ws = makeGitLabWorkspace({ "1": {} }, { labels: MAPPED });
	const run = await runCli(ws, "create.ts", ["-t", "Child", "--parent", "1"]);
	expect(run.exitCode).toBe(EXIT_CODES.refused);
	expect(run.stderr).toContain(
		"GitLab child items need the work-items API, so ttt refuses --parent on GitLab",
	);
	expect(writesOf(run.requests)).toEqual([]);
	expect(Object.keys(readForge(ws).issues)).toEqual(["1"]);
});

test("GitLab: a token without the api scope is named in the error", async () => {
	const ws = makeGitLabWorkspace({ "1": {} }, { localIds: ["SKALD-1"] });
	const run = await runCli(ws, "comment.ts", ["1", "-m", "x"], {
		MOCK_GITLAB_SCOPE: "read_api",
	});
	expect(run.exitCode).toBe(EXIT_CODES.refused);
	expect(run.stderr).toContain("lacks the api scope");
	expect(readForge(ws).issues["1"].comments ?? []).toEqual([]);
});

test("GitLab: init maps the canceled label and detects several assignees from the plan", async () => {
	const ws = makeGitLabWorkspace(
		{ "1": {} },
		{ bare: true, state: { plan: "premium" } },
	);
	const run = await runCli(
		ws,
		"init.ts",
		[
			"--source",
			"gitlab",
			"--project",
			GITLAB_PROJECT,
			"--in-progress-label",
			LABEL,
			"--canceled-label",
			CANCELED,
			"-y",
		],
		{},
		undefined,
		ws.dir,
	);
	expect(run.exitCode, run.stdout + run.stderr).toBe(0);
	const config = decode(readFileSync(fixtureConfig(ws.dir), "utf8"), {
		strict: false,
	}) as { source: unknown; teams: unknown };
	expect(config.source).toEqual({
		type: "gitlab",
		gitlab: {
			host: "gitlab.com",
			project: GITLAB_PROJECT,
			key: "SKALD",
			labels: { in_progress: LABEL, canceled: CANCELED },
			multi_assignee: true,
		},
	});
	expect(config.teams).toEqual({ skald: { id: "4242", name: "skald" } });
});
