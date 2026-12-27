import type { LinearClient } from "@linear/sdk";
import {
	type Attachment,
	type Comment,
	type Config,
	getLinearClient,
	type LocalConfig,
	type Task,
} from "../../utils.js";
import { findLinearIssue } from "../adapters/linear-adapter.js";
import { fieldsOf, type TicketWrite, writeTickets } from "../cycle-cache.js";
import { applyLocalStatus } from "../local-status.js";
import { getStatusTransitions, localStatusOf } from "../ticket-state.js";
import { sortByPriority } from "./merge.js";

export interface FetchIssueOptions {
	client?: LinearClient;
}

export interface SyncIssueOptions {
	config: Config;
	localConfig: LocalConfig;
	client?: LinearClient;
	preserveLocalStatus?: boolean;
}

/**
 * Fetch issue details from Linear without saving to local data
 * Returns Task object or null if issue not found
 */
export async function fetchIssueDetail(
	issueId: string,
	options: FetchIssueOptions = {},
): Promise<{ task: Task; type?: string } | null> {
	const client = options.client ?? getLinearClient();

	const found = await findLinearIssue(client, issueId);
	if (!found) return null;

	// Fetch full issue data
	const issue = await client.issue(found.id);

	const assignee = await issue.assignee;
	const assigneeEmail = assignee?.email;

	const labels = await issue.labels();
	const labelNames = labels.nodes.map((l: { name: string }) => l.name);

	const state = await issue.state;
	const parent = await issue.parent;
	const attachmentsData = await issue.attachments({ first: 100 });
	while (attachmentsData.pageInfo.hasNextPage) {
		await attachmentsData.fetchNext();
	}
	const commentsData = await issue.comments({ first: 100 });
	while (commentsData.pageInfo.hasNextPage) await commentsData.fetchNext();

	// Build attachments list
	const attachments: Attachment[] = attachmentsData.nodes.map(
		(a: {
			id: string;
			title: string;
			url: string;
			sourceType?: string | null;
		}) => ({
			id: a.id,
			title: a.title,
			url: a.url,
			sourceType: a.sourceType ?? undefined,
		}),
	);

	// Build comments list
	const comments: Comment[] = await Promise.all(
		commentsData.nodes.map(async (c) => {
			const user = await c.user;
			return {
				id: c.id,
				body: c.body,
				createdAt: c.createdAt.toISOString(),
				user: user?.displayName ?? user?.email,
				authorId: user?.id,
			};
		}),
	);

	const task: Task = {
		id: issue.identifier,
		linearId: issue.id,
		title: issue.title,
		status: state ? state.name : "Unknown",
		localStatus: "pending", // Default, will be overridden by sync if needed
		assignee: assigneeEmail,
		priority: issue.priority,
		labels: labelNames,
		description: issue.description ?? undefined,
		parentIssueId: parent ? parent.identifier : undefined,
		url: issue.url,
		attachments: attachments.length > 0 ? attachments : undefined,
		comments: comments.length > 0 ? comments : undefined,
	};

	return { task, type: state?.type };
}

/**
 * Sync a single issue from Linear and update local cycle data
 * Returns the updated task or null if issue not found
 *
 * The read sets the source's fields on the cached copy, and with
 * `preserveLocalStatus: false` (done's read-back) the local status the
 * source's status stands for; every other field stays as cycle.toon holds
 * it at the write.
 */
export async function syncSingleIssue(
	issueId: string,
	options: SyncIssueOptions,
): Promise<Task | null> {
	const { config, localConfig, preserveLocalStatus = true } = options;
	const client = options.client ?? getLinearClient();

	// Fetch issue details using shared function
	const detail = await fetchIssueDetail(issueId, { client });

	if (!detail) {
		console.error(`Issue ${issueId} not found in Linear.`);
		return null;
	}

	const read = detail.task;
	if (!preserveLocalStatus) {
		const transitions = getStatusTransitions(config);
		applyLocalStatus(
			read,
			"pull",
			localStatusOf(read.status, detail.type, transitions, localConfig),
		);
	}
	const fields: TicketWrite<"done">["fields"] = preserveLocalStatus
		? fieldsOf(read, ["source"])
		: { ...fieldsOf(read, ["source"]), localStatus: read.localStatus };

	const written = await writeTickets("done", (current) => {
		if (!current) return null;
		// cycle.toon is re-sorted by priority with the read ticket after the
		// others of its priority, as before the sync-merge design: done's
		// read-back moves it to the end of its priority, unlike done's direct
		// write, which leaves it in place
		const others = current.tasks.filter((t) => t.id !== issueId);
		const placed = sortByPriority([...others, read], config.priority_order);
		return {
			tickets: [{ id: issueId, fields, add: read }],
			sortedIds: placed.map((t) => t.id),
		};
	});

	return written?.tasks.find((t) => t.id === issueId) ?? read;
}
