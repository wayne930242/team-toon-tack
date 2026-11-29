/** GitHub writes in process against the forge mock: what a refusal leaves. */
import { expect, test } from "bun:test";
import {
	answer,
	type ForgeIssueSeed,
	type ForgeState,
} from "../../test-support/forge-mock.js";
import type { ForgeTransport } from "./forge/transport.js";
import { GitHubAdapter } from "./github-adapter.js";

const REPO = {
	provider: "github" as const,
	host: "github.com",
	project: "wayne930242/skald",
	key: "SKALD",
};

function github(seed: ForgeIssueSeed, labels = {}) {
	const state: ForgeState = {
		repo: REPO.project,
		login: "wayne930242",
		labels: ["bug", "status: in progress"],
		issues: { "1": seed },
	};
	const writes: string[] = [];
	const transport: ForgeTransport = {
		forge: "GitHub",
		host: "github.com",
		request: async (method, path, body) => {
			if (method !== "GET") writes.push(`${method} ${path}`);
			return answer(state, method, path, body);
		},
	};
	const adapter = new GitHubAdapter(REPO, labels, transport);
	return { adapter, issue: () => state.issues["1"], writes };
}

test("updateIssue refuses a status it cannot reach before it writes any field (rv2-F005)", async () => {
	const cases: [ForgeIssueSeed, Record<string, string>, string, string][] = [
		[
			{ title: "Old", state: "closed", state_reason: "not_planned" },
			{},
			"closed",
			"ttt does not reopen it",
		],
		[{ title: "Old" }, {}, "in_progress", "source.github.labels.in_progress"],
		[
			{ title: "Old" },
			{ in_progress: "status: wip" },
			"in_progress",
			'"status: wip" is not a label',
		],
		[{ title: "Old" }, {}, "bogus", 'unknown GitHub status "bogus"'],
	];
	for (const [seed, labels, statusId, error] of cases) {
		const gh = github(seed, labels);
		const result = await gh.adapter.updateIssue("1", {
			title: "New",
			statusId,
		});
		expect({ statusId, success: result.success }).toEqual({
			statusId,
			success: false,
		});
		expect(result.error).toContain(error);
		expect(gh.writes).toEqual([]);
		expect(gh.issue().title).toBe("Old");
	}
});

test("updateIssue with a reachable status writes the fields, then the status", async () => {
	const gh = github({ title: "Old" }, { in_progress: "status: in progress" });
	const result = await gh.adapter.updateIssue("1", {
		title: "New",
		statusId: "in_progress",
	});
	expect(result).toEqual({ success: true });
	expect(gh.issue()).toMatchObject({
		title: "New",
		labels: ["status: in progress"],
	});
});
