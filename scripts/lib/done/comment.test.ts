import { expect, test } from "bun:test";
import { PlaneAdapter } from "../adapters/plane-adapter.js";
import { buildCompletionComment } from "../git.js";
import { hasMarker, postCompletionComment } from "./comment.js";

test("completion and order markers ignore comments with an unproven author", async () => {
	const adapter = new PlaneAdapter("test", { teams: {}, users: {} });
	const task = { id: "ENG-1", linearId: "opaque" };
	const comments = [
		{
			id: "1",
			body: `  ${buildCompletionComment(null, "fixed")}   `,
			createdAt: "2026-12-10",
			authorUnproven: true,
		},
	];
	adapter.searchIssue = async () => ({
		...task,
		sourceId: "opaque",
		title: "Task",
		status: "Done",
		statusId: "done",
		assignees: [],
		priority: 0,
		labels: [],
		comments,
	});
	let posted = 0;
	adapter.addComment = async () => {
		posted++;
		return { success: true };
	};
	expect(hasMarker(comments, "fixed")).toBe(false);
	await expect(
		postCompletionComment(adapter, task, null, "fixed"),
	).resolves.toEqual({ ok: true, posted: true });
	comments[0].authorUnproven = false;
	expect(hasMarker(comments, "fixed")).toBe(true);
	await expect(
		postCompletionComment(adapter, task, null, "fixed"),
	).resolves.toEqual({ ok: true, posted: false });
	expect(posted).toBe(1);
});
