/**
 * The GitHub adapter against the forge mock, in process: synthetic
 * statuses, pull requests filtered and refused, every page read, absent
 * (404) apart from failed (401, 403, 429), and logins matched among
 * several assignees.
 */
import { afterEach, expect, test } from "bun:test";
import {
	answer,
	type ForgeIssueSeed,
	type ForgeState,
} from "../../test-support/forge-mock.js";
import { sourceIssueToTask } from "../remote-task.js";
import type { ForgeLabels } from "./forge/status-map.js";
import { TokenTransport } from "./forge/token-transport.js";
import type { ForgeTransport } from "./forge/transport.js";
import { GitHubAdapter } from "./github-adapter.js";

const REPO = {
	provider: "github" as const,
	host: "github.com",
	project: "wayne930242/skald",
	key: "SKALD",
};
const MAPPED: ForgeLabels = {
	in_progress: "status: in progress",
	in_review: "status: in review",
};

afterEach(() => {
	delete process.env.MOCK_FORGE_FAIL_ISSUE;
	delete process.env.MOCK_FORGE_FAIL_REPO;
});

function github(
	issues: Record<string, ForgeIssueSeed>,
	labels: ForgeLabels = {},
	extra: Partial<ForgeState> = {},
): { adapter: GitHubAdapter; requests: string[] } {
	const state: ForgeState = {
		repo: REPO.project,
		login: "wayne930242",
		...extra,
		issues,
	};
	const requests: string[] = [];
	const transport: ForgeTransport = {
		forge: "GitHub",
		host: "github.com",
		request: async (method, path) => {
			requests.push(`${method} ${path}`);
			return answer(state, method, path);
		},
	};
	return { adapter: new GitHubAdapter(REPO, labels, transport), requests };
}

test("without mapped labels the statuses are Open, Closed, and Not planned", async () => {
	const { adapter } = github({});
	expect((await adapter.getStatuses("x")).map((s) => [s.name, s.type])).toEqual(
		[
			["Open", "unstarted"],
			["Closed", "completed"],
			["Not planned", "canceled"],
		],
	);
});

test("mapped labels add In Progress and In Review, and in review wins", async () => {
	const { adapter } = github(
		{
			"1": {},
			"2": { labels: ["status: in progress"] },
			"3": { labels: ["Status: In Progress", "status: in review"] },
			"4": { state: "closed", state_reason: "completed" },
			"5": { state: "closed", state_reason: "not_planned" },
			"6": { state: "closed", state_reason: "duplicate" },
		},
		MAPPED,
	);
	const statuses = await adapter.getStatuses("x");
	expect(statuses.map((s) => s.name)).toEqual([
		"Open",
		"status: in progress",
		"status: in review",
		"Closed",
		"Not planned",
	]);
	const issues = await adapter.getIssues({ teamId: "x" });
	expect(Object.fromEntries(issues.map((i) => [i.id, i.status]))).toEqual({
		"SKALD-1": "Open",
		"SKALD-2": "status: in progress",
		"SKALD-3": "status: in review",
		"SKALD-4": "Closed",
		"SKALD-5": "Not planned",
		"SKALD-6": "Not planned",
	});
});

test("an unmapped status label is only a label: the issue is Open", async () => {
	const { adapter } = github({ "2": { labels: ["status: in progress"] } });
	const [issue] = await adapter.getIssues({ teamId: "x" });
	expect(issue.status).toBe("Open");
	expect(issue.labels).toEqual(["status: in progress"]);
});

test("pull requests are filtered out of lists and refused as tickets", async () => {
	const { adapter } = github({ "1": {}, "2": { pull: true } });
	const issues = await adapter.getIssues({ teamId: "x" });
	expect(issues.map((i) => i.id)).toEqual(["SKALD-1"]);
	await expect(adapter.getIssue("2")).rejects.toThrow(
		"SKALD-2 is a pull request; ttt tickets are issues.",
	);
	await expect(adapter.searchIssue("SKALD-2")).rejects.toThrow(
		"is a pull request",
	);
});

test("every page of issues and of comments is read", async () => {
	const issues: Record<string, ForgeIssueSeed> = {};
	for (let n = 1; n <= 230; n++) issues[n] = n === 7 ? { comments: 150 } : {};
	const { adapter, requests } = github(issues);
	const all = await adapter.getIssues({ teamId: "x" });
	expect(all.length).toBe(230);
	expect(requests.filter((r) => r.includes("/issues?")).length).toBe(3);
	const seven = await adapter.getIssue("SKALD-7");
	expect(seven?.comments?.length).toBe(150);
	expect(seven?.comments?.at(-1)?.body).toBe("comment 150");
});

test("a limit stops the paging once enough issues are found", async () => {
	const issues: Record<string, ForgeIssueSeed> = {};
	for (let n = 1; n <= 230; n++) issues[n] = {};
	const { adapter, requests } = github(issues);
	expect((await adapter.getIssues({ teamId: "x", limit: 120 })).length).toBe(
		120,
	);
	expect(requests.filter((r) => r.includes("/issues?")).length).toBe(2);
});

test("a status filter of open statuses asks only for open issues", async () => {
	const { adapter, requests } = github(
		{ "1": {}, "2": { state: "closed" } },
		MAPPED,
	);
	const open = await adapter.getIssues({
		teamId: "x",
		statusNames: ["Open", "status: in progress"],
	});
	expect(open.map((i) => i.id)).toEqual(["SKALD-1"]);
	expect(requests.some((r) => r.includes("state=open"))).toBe(true);
});

test("absent is not failed: 404 is null, 401, 403, and 429 throw", async () => {
	const { adapter } = github({ "1": {} });
	expect(await adapter.getIssue("SKALD-404")).toBeNull();
	for (const status of [401, 403, 429, 500]) {
		process.env.MOCK_FORGE_FAIL_ISSUE = `1:${status}`;
		await expect(adapter.getIssue("SKALD-1")).rejects.toThrow(
			`GitHub API error (${status})`,
		);
	}
});

test("a repo the login cannot read throws at validateConnection, naming it", async () => {
	const { adapter } = github({});
	expect(await adapter.validateConnection()).toBe(true);
	process.env.MOCK_FORGE_FAIL_REPO = "404";
	await expect(adapter.validateConnection()).rejects.toThrow(
		"GitHub API error (404) reading wayne930242/skald on github.com",
	);
});

test("another repo's id is refused by the adapter too", async () => {
	const { adapter, requests } = github({ "1": {} });
	await expect(adapter.searchIssue("other/repo#1")).rejects.toThrow(
		"SKALD workspaces take wayne930242/skald on github.com only",
	);
	expect(requests).toEqual([]);
});

test("assignees are logins; the current user is matched among several", async () => {
	const { adapter } = github({
		"1": { assignees: ["octocat", "Wayne930242"] },
		"2": { assignees: ["octocat"] },
		"3": {},
	});
	const mine = await adapter.getIssues({
		teamId: "x",
		assigneeEmails: ["wayne930242"],
	});
	expect(mine.map((i) => i.id)).toEqual(["SKALD-1"]);
	expect(mine[0].assignees).toEqual(["octocat", "Wayne930242"]);
	expect(mine[0].assigneeEmail).toBeUndefined();
	const task = sourceIssueToTask(mine[0], "github", ["wayne930242"]);
	expect(task.assignee).toBe("Wayne930242");
	expect(task.assignees).toEqual(["octocat", "Wayne930242"]);
	expect(task.ref).toEqual({
		provider: "github",
		host: "github.com",
		project: "wayne930242/skald",
		number: 1,
	});
});

test("users are the repo's assignable logins", async () => {
	const { adapter } = github(
		{},
		{},
		{ assignable: ["wayne930242", "octocat"] },
	);
	expect((await adapter.getUsers("x")).map((u) => u.login)).toEqual([
		"wayne930242",
		"octocat",
	]);
});

test("one assignee is asked of GitHub (assignee=<login>); several are matched here (rv1-F005)", async () => {
	const issues: Record<string, ForgeIssueSeed> = {
		"1": { assignees: ["wayne930242"] },
		"2": { assignees: ["octocat"] },
		"3": { assignees: ["hubot"] },
	};
	const one = github(issues);
	const mine = await one.adapter.getIssues({
		teamId: "x",
		assigneeEmails: ["wayne930242"],
	});
	expect(mine.map((i) => i.id)).toEqual(["SKALD-1"]);
	expect(one.requests.filter((r) => r.includes("/issues?"))).toEqual([
		"GET repos/wayne930242/skald/issues?state=all&assignee=wayne930242&per_page=100&page=1",
	]);
	const two = github(issues);
	const ours = await two.adapter.getIssues({
		teamId: "x",
		assigneeEmails: ["wayne930242", "octocat"],
	});
	expect(ours.map((i) => i.id)).toEqual(["SKALD-2", "SKALD-1"]);
	expect(two.requests.some((r) => r.includes("assignee="))).toBe(false);
});

test("a comment counts as ttt's GitHub App only through a token, as the configured app's <slug>[bot]", async () => {
	const seed = {
		"3": {
			comments: ["app", "plain", "impostor", "other app"],
			commentAuthors: [
				"ttt-team[bot]",
				"ttt-team[bot]",
				"mallory",
				"other-app[bot]",
			],
			commentApps: ["ttt-team", null, "ttt-team", "other-app"],
		},
	};
	const state: ForgeState = { repo: REPO.project, login: "x", issues: seed };
	class Token extends TokenTransport {
		override async request(method: string, path: string) {
			return answer(state, method, path);
		}
	}
	const token = new Token("github", "github.com", "GH_TOKEN", () => "t");
	const flagsOf = async (adapter: GitHubAdapter) =>
		(await adapter.getIssue("SKALD-3"))?.comments?.map(
			(c) => c.viaApp ?? false,
		);
	const named = new GitHubAdapter(REPO, {}, token, {}, "ttt-team");
	expect(await flagsOf(named)).toEqual([true, false, false, false]);
	const unnamed = new GitHubAdapter(REPO, {}, token);
	expect(await flagsOf(unnamed)).toEqual([false, false, false, false]);

	const { adapter: viaCli } = github(seed);
	const cli = await viaCli.getIssue("SKALD-3");
	expect(cli?.comments?.some((c) => c.viaApp)).toBe(false);
});
