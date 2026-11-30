/**
 * GitHub through the fake `gh` (test-support/bin/gh): the shared forge
 * suites (forge-source.cases.ts, forge-writes.cases.ts) with GitHub's
 * answers, and what only GitHub has: sub-issues. Nothing here reaches a
 * real GitHub.
 */
import { expect, test } from "bun:test";
import { type ForgeFixture, forgeSourceCases } from "./forge-source.cases.js";
import { forgeWriteCases } from "./forge-writes.cases.js";
import { EXIT_CODES } from "./lib/machine/index.js";
import {
	editForge,
	GITHUB_REPO,
	makeGitHubWorkspace,
	readForge,
} from "./test-support/github-workspace.js";
import { runCli } from "./test-support/linear-workspace.js";

const MAPPED = {
	in_progress: "status: in progress",
	in_review: "status: in review",
};

const github: ForgeFixture = {
	provider: "github",
	name: "GitHub",
	host: "github.com",
	project: GITHUB_REPO,
	configKey: "source.github",
	cli: "gh",
	mapped: MAPPED,
	labelList: '"bug", "status: in progress", "status: in review"',
	nonIssue: {
		seed: { pull: true },
		refusal: "SKALD-5 is a pull request; ttt tickets are issues.",
	},
	issueUrl: (n) => `https://github.com/${GITHUB_REPO}/issues/${n}`,
	workspace: makeGitHubWorkspace,
	readForge,
	editForge,
	loggedOut: { MOCK_GH_LOGGED_OUT: "1" },
	loggedOutMessage:
		"gh is not logged in to github.com: run 'gh auth login --hostname github.com'.",
	initArgs: ["--source", "github", "--repo", GITHUB_REPO],
	initSource: (labels) => ({
		type: "github",
		github: { host: "github.com", repo: GITHUB_REPO, key: "SKALD", labels },
	}),
	missingRepoMessage: "--source github needs --repo <owner/name>",
	closedAs: (seed) => {
		if (seed.state !== "closed") return undefined;
		return seed.state_reason === "not_planned" ||
			seed.state_reason === "duplicate"
			? "canceled"
			: "completed";
	},
	canceledSeed: { state: "closed", state_reason: "not_planned" },
	notReopened:
		"SKALD-1 is closed as not planned at GitHub; ttt does not reopen it",
	describeWrite: (r) => `${r.method} ${r.path.split("/").pop()}`,
	claimWrites: ["POST labels", "POST assignees"],
};

forgeSourceCases(github);
forgeWriteCases(github);

type Request = { method: string };
const writesOf = (requests: unknown[]) =>
	(requests as Request[]).filter((r) => r.method !== "GET");

test("GitHub: ttt create --parent makes a sub-issue, and is refused where sub-issues are unavailable", async () => {
	const ws = makeGitHubWorkspace(
		{ "1": { title: "Parent" } },
		{ labels: MAPPED },
	);
	const run = await runCli(ws, "create.ts", ["-t", "Child", "--parent", "1"]);
	expect(run.exitCode, run.stderr).toBe(0);
	expect(readForge(ws).issues["2"].parent).toBe(1);

	const none = await runCli(
		ws,
		"create.ts",
		["-t", "Orphan", "--parent", "1"],
		{ MOCK_FORGE_NO_SUB_ISSUES: "1" },
	);
	expect(none.exitCode).toBe(EXIT_CODES.refused);
	expect(none.stderr).toContain("GitHub sub-issues are not available");
	expect(writesOf(none.requests)).toEqual([]);
	expect(Object.keys(readForge(ws).issues)).toEqual(["1", "2"]);
});
