/**
 * The forge claim protocol through the GitHub adapter and the forge mock,
 * in process: every outcome, and what each one leaves on the issue.
 */
import { afterEach, expect, test } from "bun:test";
import {
	answer,
	type ForgeIssueSeed,
	type ForgeState,
} from "../../../test-support/forge-mock.js";
import { GitHubAdapter } from "../github-adapter.js";
import { type ClaimRead, claimOnForge, type ForgeClaimIssue } from "./claim.js";
import type { ForgeTransport } from "./transport.js";

const LABEL = "status: in progress";
const REVIEW = "status: in review";
const REPO = {
	provider: "github" as const,
	host: "github.com",
	project: "wayne930242/skald",
	key: "SKALD",
};

afterEach(() => {
	delete process.env.MOCK_FORGE_CONTEST;
	delete process.env.MOCK_FORGE_FAIL_WRITE;
	delete process.env.MOCK_FORGE_UNLABEL;
});

function github(seed: ForgeIssueSeed, extra: Partial<ForgeState> = {}) {
	const state: ForgeState = {
		repo: REPO.project,
		login: "wayne930242",
		labels: ["bug", LABEL, REVIEW],
		assignable: ["wayne930242", "octocat"],
		...extra,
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
	const adapter = new GitHubAdapter(
		REPO,
		{ in_progress: LABEL, in_review: REVIEW },
		transport,
	);
	const claim = () =>
		adapter.claimIssue({ id: "SKALD-1", sourceId: "1" }, "wayne930242");
	return { claim, issue: () => state.issues["1"], writes };
}

test("claimed: the label and the claimer are added, and the other assignees stay", async () => {
	const gh = github({ assignees: ["octocat"] });
	expect(await gh.claim()).toEqual({
		kind: "claimed",
		assignees: ["octocat", "wayne930242"],
	});
	expect(gh.issue()).toMatchObject({
		labels: [LABEL],
		assignees: ["octocat", "wayne930242"],
	});
	expect(gh.writes).toEqual([
		"POST repos/wayne930242/skald/issues/1/labels",
		"POST repos/wayne930242/skald/issues/1/assignees",
	]);
});

test("reclaimed: already in progress and mine, nothing is written", async () => {
	const gh = github({ labels: [LABEL], assignees: ["WAYNE930242"] });
	expect(await gh.claim()).toEqual({
		kind: "reclaimed",
		assignees: ["WAYNE930242"],
	});
	expect(gh.writes).toEqual([]);
});

test("refused before any write: in progress for someone else, in review, closed", async () => {
	const cases: [ForgeIssueSeed, string][] = [
		[{ labels: [LABEL], assignees: ["octocat"] }, "assigned to octocat"],
		[{ labels: [LABEL] }, "unassigned"],
		[{ labels: [REVIEW], assignees: ["wayne930242"] }, `already ${REVIEW}`],
		[{ state: "closed" }, "closed"],
	];
	for (const [seed, reason] of cases) {
		const gh = github(seed);
		const outcome = await gh.claim();
		expect(outcome.kind).toBe("refused");
		expect(outcome.kind === "refused" && outcome.reason).toContain(reason);
		expect(gh.writes).toEqual([]);
	}
});

test("refused before any write: the mapped label is not a label of the repo", async () => {
	const gh = github({}, { labels: ["bug"] });
	const outcome = await gh.claim();
	expect(outcome.kind === "refused" && outcome.reason).toContain(
		`source.github.labels.in_progress "${LABEL}" is not a label of wayne930242/skald`,
	);
	expect(gh.writes).toEqual([]);
});

test("contested: another claimer appeared between the write and the re-read; only my assignment is taken back", async () => {
	process.env.MOCK_FORGE_CONTEST = "1:octocat";
	const gh = github({});
	expect(await gh.claim()).toEqual({ kind: "contested", by: "octocat" });
	expect(gh.issue()).toMatchObject({ labels: [LABEL], assignees: ["octocat"] });
	expect(gh.writes.at(-1)).toBe(
		"DELETE repos/wayne930242/skald/issues/1/assignees",
	);
});

test("an assignee who was there before is no second claimer", async () => {
	process.env.MOCK_FORGE_CONTEST = "1:octocat";
	const gh = github({ assignees: ["octocat"] });
	expect((await gh.claim()).kind).toBe("claimed");
});

test("refused: GitHub dropped the assignee silently; the label added is taken back (G2)", async () => {
	const gh = github({ labels: ["bug"] }, { assignable: ["octocat"] });
	const outcome = await gh.claim();
	expect(outcome.kind).toBe("refused");
	expect(outcome.kind === "refused" && outcome.reason).toContain(
		"GitHub did not keep wayne930242 as an assignee",
	);
	expect(gh.issue().labels).toEqual(["bug"]);
});

test("refused: the assignee write failed after the label landed; the label is taken back (G2)", async () => {
	process.env.MOCK_FORGE_FAIL_WRITE = "assignees:500";
	const gh = github({});
	const outcome = await gh.claim();
	expect(outcome.kind).toBe("refused");
	expect(outcome.kind === "refused" && outcome.reason).toContain("500");
	expect(gh.issue().labels ?? []).toEqual([]);
});

test("refused: the label write failed; nothing is left behind (G2)", async () => {
	process.env.MOCK_FORGE_FAIL_WRITE = "labels:502";
	const gh = github({});
	expect((await gh.claim()).kind).toBe("refused");
	expect(gh.issue().labels ?? []).toEqual([]);
	expect(gh.issue().assignees ?? []).toEqual([]);
});

test("refused: someone took the label off before the re-read; my assignment is taken back (G2)", async () => {
	process.env.MOCK_FORGE_UNLABEL = "1";
	const gh = github({});
	const outcome = await gh.claim();
	expect(outcome.kind).toBe("refused");
	expect(outcome.kind === "refused" && outcome.reason).toContain(
		`the "${LABEL}" label is gone`,
	);
	expect(gh.issue().assignees ?? []).toEqual([]);
});

test("a refused claim leaves the label when another claimer was assigned meanwhile (G2's undo)", async () => {
	// The re-read shows the label without me (dropped); by the undo another
	// claimer is assigned: the label is theirs now
	const reads: ClaimRead[] = [
		{ open: true, labels: [], assignees: [] },
		{ open: true, labels: [LABEL], assignees: [] },
		{ open: true, labels: [LABEL], assignees: ["octocat"] },
	];
	const calls: string[] = [];
	const issue: ForgeClaimIssue = {
		read: async () => reads.shift() ?? null,
		addLabel: async () => {
			calls.push("addLabel");
		},
		removeLabel: async () => {
			calls.push("removeLabel");
		},
		addAssignee: async () => {
			calls.push("addAssignee");
		},
		removeAssignee: async () => {
			calls.push("removeAssignee");
		},
	};
	const outcome = await claimOnForge(issue, {
		forge: "GitHub",
		label: LABEL,
		me: "wayne930242",
		pastLabels: [],
	});
	expect(outcome.kind).toBe("refused");
	expect(calls).toEqual(["addLabel", "addAssignee"]);
});
