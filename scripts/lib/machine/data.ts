/**
 * How a ticket appears in a `--json` document's `data`.
 */
import type { Task } from "../../utils.js";

/**
 * The link token sb and the work store name a ticket by: the record's
 * `item:<uid>` on the local board, `ticket:<id>` for a remote ticket. A
 * local-board ticket cached before ttt 4 has none until a command reads it.
 */
export function linkOf(task: Task): string | undefined {
	if (task.link) return task.link;
	return task.sourceType === "local" ? undefined : `ticket:${task.id}`;
}

/** A ticket's identity, place, and state: what most commands report. */
export function ticketData(task: Task) {
	return {
		id: task.id,
		sourceId: task.sourceId ?? task.linearId,
		link: linkOf(task),
		title: task.title,
		status: task.status,
		localStatus: task.localStatus,
		assignee: task.assignee,
		assignees: task.assignees,
		priority: task.priority,
		labels: task.labels,
		url: task.url,
		branch: task.branch,
		estimate: task.estimate,
		parentIssueId: task.parentIssueId,
	};
}

/** The whole ticket as `ttt show` reads it, comments and attachments included. */
export function fullTicketData(task: Task) {
	return {
		...ticketData(task),
		sourceType: task.sourceType,
		ref: task.ref,
		description: task.description,
		points: task.points,
		relations: task.relations,
		attachments: task.attachments,
		comments: task.comments,
		subIssues: task.subIssues?.map(ticketData),
	};
}
