/** How `ttt show` prints tickets: as text, or as markdown (--export). */
import { getStatusIcon, PRIORITY_LABELS } from "../lib/display.js";
import type { Task } from "../utils.js";

export function taskToMarkdown(task: Task, includeLocal = true): string {
	const lines: string[] = [];
	const priority = PRIORITY_LABELS[task.priority] || "None";

	lines.push(`## ${task.id}: ${task.title}`);
	lines.push("");
	lines.push(
		`- **Status**: ${task.status}${includeLocal ? ` (Local: ${task.localStatus})` : ""}`,
	);
	lines.push(`- **Priority**: ${priority}`);
	lines.push(
		`- **Labels**: ${task.labels.length > 0 ? task.labels.join(", ") : "-"}`,
	);
	lines.push(`- **Assignee**: ${task.assignee || "Unassigned"}`);
	if (task.estimate) {
		const note = task.estimate.note ? ` (${task.estimate.note})` : "";
		lines.push(`- **Estimate**: ${task.estimate.hours}h${note}`);
	}
	if (task.url) lines.push(`- **URL**: ${task.url}`);
	if (task.parentIssueId) lines.push(`- **Parent**: ${task.parentIssueId}`);

	if (task.description) {
		lines.push("");
		lines.push("### Description");
		lines.push("");
		lines.push(task.description);
	}

	if (task.attachments && task.attachments.length > 0) {
		lines.push("");
		lines.push("### Attachments");
		lines.push("");
		for (const att of task.attachments) {
			const path = att.localPath || att.url;
			lines.push(`- ${att.title}: ${path}`);
		}
	}

	if (task.comments && task.comments.length > 0) {
		lines.push("");
		lines.push("### Comments");
		for (const comment of task.comments) {
			const date = new Date(comment.createdAt).toLocaleDateString();
			lines.push("");
			lines.push(`**${comment.user || "Unknown"}** - ${date}`);
			lines.push("");
			lines.push(comment.body);
		}
	}

	return lines.join("\n");
}

export function tasksToMarkdownList(tasks: Task[]): string {
	if (tasks.length === 0) {
		return "No issues found.";
	}

	const lines: string[] = [];
	lines.push(`# Issues (${tasks.length})`);
	lines.push("");

	for (const task of tasks) {
		const icon = getStatusIcon(task.localStatus);
		const priority = PRIORITY_LABELS[task.priority] || "None";
		const assignee = task.assignee ? task.assignee.split("@")[0] : "unassigned";

		lines.push(`## ${icon} ${task.id}: ${task.title}`);
		lines.push("");
		lines.push(`| Field | Value |`);
		lines.push(`|-------|-------|`);
		lines.push(`| Status | ${task.status} |`);
		lines.push(`| Priority | ${priority} |`);
		lines.push(`| Assignee | ${assignee} |`);
		if (task.estimate) {
			const note = task.estimate.note ? ` (${task.estimate.note})` : "";
			lines.push(`| Estimate | ${task.estimate.hours}h${note} |`);
		}
		lines.push(
			`| Labels | ${task.labels.length > 0 ? task.labels.join(", ") : "-"} |`,
		);
		if (task.url) lines.push(`| URL | ${task.url} |`);
		lines.push("");
	}

	return lines.join("\n");
}

export function displayTaskList(tasks: Task[]): void {
	if (tasks.length === 0) {
		console.log("No issues found.");
		return;
	}

	console.log(`\nFound ${tasks.length} issue(s):\n`);
	console.log("─".repeat(80));

	for (const task of tasks) {
		const icon = getStatusIcon(task.localStatus);
		const priority = PRIORITY_LABELS[task.priority] || "⚪ None";
		const assignee = task.assignee ? task.assignee.split("@")[0] : "unassigned";
		const labels = task.labels.length > 0 ? task.labels.join(", ") : "-";
		const estimate = task.estimate
			? ` | Estimate: ${task.estimate.hours}h`
			: "";

		console.log(`${icon} ${task.id}: ${task.title}`);
		console.log(
			`   Status: ${task.status} | Priority: ${priority} | Assignee: ${assignee}${estimate}`,
		);
		console.log(`   Labels: ${labels}`);
		console.log("─".repeat(80));
	}
}
