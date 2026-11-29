import { expect, test } from "bun:test";
import { assigneesOf } from "../utils.js";
import type { SourceIssue } from "./adapters/types.js";
import { sourceIssueToTask } from "./remote-task.js";

function issue(assignees: string[]): SourceIssue {
	return {
		id: "SKALD-3",
		sourceId: "3",
		title: "Three",
		status: "Open",
		statusId: "open",
		assignees,
		priority: 0,
		labels: [],
	};
}

test("a ticket with several assignees is the current user's when they are among them", () => {
	const task = sourceIssueToTask(issue(["octo", "Me", "cat"]), "linear", [
		"me",
	]);
	expect(task.assignee).toBe("Me");
	expect(task.assignees).toEqual(["octo", "Me", "cat"]);
	expect(assigneesOf(task)).toEqual(["octo", "Me", "cat"]);
});

test("without the current user among them, the first assignee stands for the ticket", () => {
	const task = sourceIssueToTask(issue(["octo", "cat"]), "linear", ["me"]);
	expect(task.assignee).toBe("octo");
});

test("one assignee keeps cycle.toon's shape: no assignees key", () => {
	const task = sourceIssueToTask(issue(["me@example.com"]), "linear");
	expect(task.assignee).toBe("me@example.com");
	expect("assignees" in task).toBe(false);
	expect(assigneesOf(task)).toEqual(["me@example.com"]);
	const none = sourceIssueToTask(issue([]), "linear");
	expect(none.assignee).toBeUndefined();
	expect(assigneesOf(none)).toEqual([]);
});
