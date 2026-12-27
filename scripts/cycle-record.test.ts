/**
 * What cycle.toon holds for one ticket, whole, after a sync, a claim, a
 * single-ticket sync and a completion, once per source, with what the two
 * syncs print. Other tools read the file directly (pi-team-work's status
 * line), so a key that appears, goes or changes its shape is a change to
 * them too.
 */
import { test } from "bun:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { decode } from "@toon-format/toon";
import { makeGitHubWorkspace } from "./test-support/github-workspace.js";
import { makeGitLabWorkspace } from "./test-support/gitlab-workspace.js";
import {
	type LinearWorkspace,
	makeLinearWorkspace,
	runCli,
} from "./test-support/linear-workspace.js";
import { makeTrelloWorkspace } from "./test-support/trello-workspace.js";

type Fields = Record<string, unknown>;

interface Source {
	name: string;
	workspace: () => LinearWorkspace;
	id: string;
	cycle: { cycleId: string; cycleName: string };
	/** The record after a full sync into an empty cache */
	synced: Fields;
	/** What each later command changes in it; undefined takes a key out */
	claimed: Fields;
	resynced?: Fields;
	done: Fields;
	/** stdout and stderr of `ttt sync` and of `ttt sync <id>` */
	full: [string, string];
	single: [string, string];
}

const NOTE_AT = "2026-11-01T00:00:00.000Z";
const LABEL = "status: in progress";
const linearComment = (n: number, body: string) => ({
	id: `comment-${n}`,
	body,
	createdAt: NOTE_AT,
	user: null,
	authorId: null,
});
const spec = { id: "a1", title: "Spec", url: "https://example.com/spec" };

/** GitHub and GitLab give the same record but for their names and URLs. */
function forge(
	provider: "github" | "gitlab",
	name: string,
	project: string,
	url: string,
	commentId: string,
	workspace: typeof makeGitHubWorkspace,
): Source {
	const seed = {
		title: "Slice",
		body: "Why",
		labels: ["bug"],
		comments: ["A note"],
		assignees: ["octocat", "wayne930242"],
	};
	const filter =
		"Fetching issues (Open/status: in progress status) assigned to wayne930242...\nFound 1 issues. Processing...\n\r  Processing 1/1...\n";
	return {
		name,
		workspace: () =>
			workspace({ "1": seed }, { labels: { in_progress: LABEL } }),
		id: "SKALD-1",
		cycle: { cycleId: project, cycleName: project },
		synced: {
			id: "SKALD-1",
			linearId: "1",
			sourceId: "1",
			sourceType: provider,
			title: "Slice",
			status: "Open",
			localStatus: "pending",
			assignee: "wayne930242",
			assignees: ["octocat", "wayne930242"],
			ref: { provider, host: `${provider}.com`, project, number: 1 },
			priority: 0,
			labels: ["bug"],
			description: "Why",
			url,
			comments: [
				{
					id: commentId,
					body: "A note",
					createdAt: "2026-11-30T00:00:00Z",
					user: "wayne930242",
				},
			],
		},
		claimed: { status: LABEL, localStatus: "in-progress" },
		resynced: { labels: ["bug", LABEL] },
		// The completion is recorded here; the source is not read back
		done: { localStatus: "completed" },
		full: [`${filter}✅ Synced 1 issues from ${project}.\n`, ""],
		single: [
			`Fetching issue SKALD-1...\n${filter}✅ Synced issue SKALD-1.\n`,
			"",
		],
	};
}

const SOURCES: Source[] = [
	{
		name: "Linear",
		workspace: () =>
			makeLinearWorkspace(
				{
					"PM-9": { state: "s-backlog" },
					"MP-1": {
						state: "s-todo",
						parent: "PM-9",
						comments: ["A note"],
						attachments: [spec],
					},
				},
				{ localIds: [] },
			),
		id: "MP-1",
		cycle: { cycleId: "team:team-dev", cycleName: "No Cycle" },
		// No sourceId and no sourceType, unlike the other sources
		synced: {
			id: "MP-1",
			linearId: "uuid-MP-1",
			title: "Task MP-1",
			status: "Todo",
			localStatus: "pending",
			priority: 3,
			labels: [],
			parentIssueId: "PM-9",
			url: "https://linear.app/x/issue/MP-1",
			comments: [linearComment(0, "A note")],
		},
		claimed: {
			status: "In Progress",
			localStatus: "in-progress",
			assignee: "me@example.com",
			claimAssignment: {
				source: "linear",
				sourceId: "uuid-MP-1",
				userId: "u1",
			},
		},
		// The one source read back whole. The fake's sync query has no
		// attachments, so they first show here
		done: {
			status: "Done",
			localStatus: "completed",
			claimAssignment: undefined,
			attachments: [{ ...spec, sourceType: null }],
			comments: [
				linearComment(0, "A note"),
				linearComment(1, "## ✅ 任務完成\n\nShipped"),
			],
		},
		full: [
			"No active cycle on this team — syncing without cycle filter.\nFound 1 issues. Processing...\n\n✅ Synced 1 tasks for No Cycle.\n",
			"Fetching latest cycle...\nFetching issues (Todo/In Progress status) assigned to me@example.com...\nFetching issue details 1–1/1...\n",
		],
		single: [
			"No active cycle on this team — syncing without cycle filter.\nFetching issue MP-1...\nFound 1 issues. Processing...\n\n✅ Synced issue MP-1.\n",
			"Fetching latest cycle...\nFetching issue details 1–1/1...\n",
		],
	},
	{
		name: "Trello",
		workspace: () =>
			makeTrelloWorkspace(
				{
					CardAaaa: {
						list: "list-todo",
						comments: ["A note"],
						attachments: [{ id: spec.id, name: spec.title, url: spec.url }],
					},
				},
				{ localIds: [] },
			),
		id: "CardAaaa",
		cycle: { cycleId: "board-1", cycleName: "Dev" },
		synced: {
			id: "CardAaaa",
			linearId: "card-CardAaaa",
			sourceId: "card-CardAaaa",
			sourceType: "trello",
			title: "Card CardAaaa",
			status: "Todo",
			localStatus: "pending",
			trelloMemberIds: [],
			priority: 0,
			labels: [],
			url: "https://trello.com/c/CardAaaa",
			attachments: [{ ...spec, sourceType: null }],
			comments: [
				{
					id: "action-0",
					body: "A note",
					createdAt: NOTE_AT,
					user: "Me",
					authorId: "me",
				},
			],
		},
		claimed: {
			status: "In Progress",
			localStatus: "in-progress",
			trelloMemberIds: ["m1"],
			claimAssignment: {
				source: "trello",
				sourceId: "card-CardAaaa",
				userId: "m1",
			},
		},
		done: { localStatus: "completed", claimAssignment: undefined },
		// The fake serves no files
		full: [
			"Fetching cards (Todo/In Progress status)...\nFound 1 cards. Processing...\n\r  Processing 1/1...\n✅ Synced 1 cards from Dev.\n",
			"Failed to download file: 400\n",
		],
		single: [
			"Fetching card CardAaaa...\nFetching cards (Todo/In Progress status)...\nFound 1 cards. Processing...\n\r  Processing 1/1...\n✅ Synced card CardAaaa.\n",
			"Failed to download file: 400\n",
		],
	},
	forge(
		"github",
		"GitHub",
		"wayne930242/skald",
		"https://github.com/wayne930242/skald/issues/1",
		"1",
		makeGitHubWorkspace,
	),
	forge(
		"gitlab",
		"GitLab",
		"wayne930242/games/skald",
		"https://gitlab.com/wayne930242/games/skald/-/issues/1",
		"2",
		makeGitLabWorkspace,
	),
];

for (const source of SOURCES) {
	test(`${source.name}: one ticket's whole record after sync, claim, sync <id> and done`, async () => {
		const ws = source.workspace();
		let expected: Fields = source.synced;
		const step = async (
			script: string,
			args: string[],
			changes: Fields = {},
		) => {
			const run = await runCli(ws, script, args);
			const label = [source.name, script, ...args].join(" ");
			assert.equal(run.exitCode, 0, `${label}: ${run.stderr}`);
			const { updatedAt, tasks, ...cycle } = decode(
				readFileSync(path.join(ws.dir, "cycle.toon"), "utf8"),
				{ strict: false },
			) as { updatedAt: string; tasks: Fields[] };
			assert.ok(!Number.isNaN(Date.parse(updatedAt)), label);
			assert.deepEqual(cycle, source.cycle, label);
			expected = Object.fromEntries(
				Object.entries({ ...expected, ...changes }).filter(
					([, value]) => value !== undefined,
				),
			);
			assert.deepEqual(tasks, [expected], label);
			return [run.stdout, run.stderr];
		};
		assert.deepEqual(await step("sync.ts", []), source.full);
		await step("claim.ts", [source.id], source.claimed);
		assert.deepEqual(
			await step("sync.ts", [source.id], source.resynced),
			source.single,
		);
		await step("done-job.ts", [source.id, "-m", "Shipped"], source.done);
	});
}
