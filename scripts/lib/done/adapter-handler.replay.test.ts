/**
 * Replay of TicketStatus DoneExitMeansEvidence on the adapter path (Trello,
 * local board): the done status lands, the commit comment fails.
 * Red on main d313895; skipped until the fix named above it lands.
 */
import { mock, test } from "bun:test";
import assert from "node:assert/strict";

let commentResult = { success: false, error: "board busy" };
mock.module("../adapters/index.js", () => ({
	createAdapter: () => ({
		getStatuses: async () => [
			{ id: "s-done", name: "Done", type: "completed" },
		],
		updateIssueStatus: async () => ({ success: true }),
		addComment: async () => commentResult,
		// The comment check (B6) reads the card's comments first
		searchIssue: async () => ({ id: "MP-1", sourceId: "card-1", comments: [] }),
	}),
}));
const { handleAdapterCompletion } = await import("./adapter-handler.js");

const context = () => ({
	task: {
		id: "MP-1",
		linearId: "card-1",
		sourceId: "card-1",
		title: "Task",
		status: "In Progress",
		localStatus: "in-progress" as const,
		priority: 3,
		labels: [],
	},
	config: {
		source: { type: "trello" as const },
		teams: { dev: { id: "board-1", name: "Dev" } },
		users: {},
		status_transitions: {
			todo: "Todo",
			in_progress: "In Progress",
			done: "Done",
		},
	},
	localConfig: { current_user: "me", team: "dev" },
	commit: {
		shortHash: "abc1234",
		fullHash: "abc1234".padEnd(40, "0"),
		message: "fix",
		diffStat: "",
		commitUrl: null,
	},
	promptMessage: "fixed the bug",
});

test("control: done status and comment land, done succeeds", async () => {
	commentResult = { success: true, error: "" };
	const result = await handleAdapterCompletion(context());
	assert.equal(result.success, true);
});

test("TicketStatus#2 DoneExitMeansEvidence: a failed commit comment does not report a clean success", async () => {
	commentResult = { success: false, error: "board busy" };
	const result = await handleAdapterCompletion(context());
	// Rule (proposed): when ttt done -m succeeds, the source holds the completion comment
	assert.equal(result.success, false, `returned ${JSON.stringify(result)}`);
});
