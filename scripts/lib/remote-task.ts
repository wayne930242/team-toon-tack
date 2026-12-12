import type { Task } from "../utils.js";
import type { SourceIssue, TaskSourceType } from "./adapters/index.js";

/**
 * Who stands for a ticket in cycle.toon: `assignee` is the current user
 * when they are among the source's assignees (`me`, owner identities),
 * else the first; `assignees` is kept only when there are several, so a
 * one-assignee source's cycle.toon keeps its shape.
 */
export function assigneeFields(
	issue: Pick<SourceIssue, "assignees" | "assigneeEmail" | "trelloMemberIds">,
	me: string[] = [],
): Pick<Task, "assignee" | "assignees" | "trelloMemberIds"> {
	const all = issue.assignees ?? [];
	const mine = new Set(me.map((m) => m.toLowerCase()));
	const assignee =
		all.find((a) => mine.has(a.toLowerCase())) ?? all[0] ?? issue.assigneeEmail;
	return {
		assignee,
		...(all.length > 1 ? { assignees: [...all] } : {}),
		...(issue.trelloMemberIds
			? { trelloMemberIds: issue.trelloMemberIds }
			: {}),
	};
}

/**
 * Build a local Task from an issue fetched live from the source; `me` are
 * the current user's owner identities.
 */
export function sourceIssueToTask(
	issue: SourceIssue,
	sourceType: TaskSourceType,
	me: string[] = [],
): Task {
	return {
		id: issue.id,
		linearId: issue.sourceId,
		sourceId: issue.sourceId,
		sourceType,
		title: issue.title,
		status: issue.status,
		localStatus: "pending",
		...assigneeFields(issue, me),
		priority: issue.priority,
		labels: issue.labels,
		description: issue.description,
		parentIssueId: issue.parentIssueId,
		url: issue.url,
		attachments: issue.attachments?.map((a) => ({
			id: a.id,
			title: a.title,
			url: a.url,
			sourceType: a.sourceType,
		})),
		comments: issue.comments?.map((c) => ({ ...c })),
		// Only sources that have them add these keys, so cycle.toon for
		// other sources stays as it was
		...(issue.estimate !== undefined ? { points: issue.estimate } : {}),
		...(issue.ref ? { ref: { ...issue.ref } } : {}),
		...(issue.link ? { link: issue.link } : {}),
		...(issue.relations
			? { relations: issue.relations.map((r) => ({ ...r })) }
			: {}),
	};
}
