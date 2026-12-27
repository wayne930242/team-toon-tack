/**
 * How a ticket appears in a `--json` document's `data`.
 */
import type { Task } from "../../utils.js";
import type { ListFields } from "../adapters/types.js";

/** These list fields are read live, never written to cycle.toon. */
export interface ListedTask extends Task, ListFields {}

/**
 * The link token sb and the work store name a ticket by: the record's
 * `item:<uid>` on the local board (the local adapter and `ttt migrate
 * --to-store` record it), `ticket:<id>` for a remote ticket.
 */
export function linkOf(task: Task): string {
	return task.link ?? `ticket:${task.id}`;
}

/** A ticket's identity, place, and state: what most commands report. */
export function ticketData(task: ListedTask) {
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
		createdAt: task.createdAt,
		dueDate: task.dueDate,
		children: task.children,
		blockers: task.blockers,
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
