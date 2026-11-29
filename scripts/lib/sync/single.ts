import type { LinearClient } from "@linear/sdk";
import {
	type Attachment,
	type Comment,
	type Config,
	getLinearClient,
	getPrioritySortIndex,
	type LocalConfig,
	loadCycleData,
	preserveLocalTaskFields,
	saveCycleData,
	type Task,
} from "../../utils.js";
import { getStatusTransitions } from "../linear.js";
import { applyLocalStatus, carryLocalStatus } from "../local-status.js";
import { mapRemoteToLocalStatus } from "../status-helpers.js";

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
): Promise<Task | null> {
	const client = options.client ?? getLinearClient();

	// Search for the issue
	const searchResult = await client.searchIssues(issueId);
	const matchingIssue = searchResult.nodes.find(
		(i) => i.identifier === issueId,
	);

	if (!matchingIssue) {
		return null;
	}

	// Fetch full issue data
	const issue = await client.issue(matchingIssue.id);

	const assignee = await issue.assignee;
	const assigneeEmail = assignee?.email;

	const labels = await issue.labels();
	const labelNames = labels.nodes.map((l: { name: string }) => l.name);

	const state = await issue.state;
	const parent = await issue.parent;
	const attachmentsData = await issue.attachments();
	const commentsData = await issue.comments();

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

	return task;
}

/**
 * Sync a single issue from Linear and update local cycle data
 * Returns the updated task or null if issue not found
 */
export async function syncSingleIssue(
	issueId: string,
	options: SyncIssueOptions,
): Promise<Task | null> {
	const { config, localConfig, preserveLocalStatus = true } = options;
	const client = options.client ?? getLinearClient();

	// Fetch issue details using shared function
	let task = await fetchIssueDetail(issueId, { client });

	if (!task) {
		console.error(`Issue ${issueId} not found in Linear.`);
		return null;
	}

	// Determine local status
	const existingData = await loadCycleData();

	if (preserveLocalStatus && existingData) {
		const existingTask = existingData.tasks.find((t) => t.id === issueId);
		if (existingTask) {
			carryLocalStatus(task, existingTask);
			task = preserveLocalTaskFields(task, existingTask);
		}
	}

	// Map remote status to local status if not preserving
	if (!preserveLocalStatus) {
		const transitions = getStatusTransitions(config);
		applyLocalStatus(
			task,
			"pull",
			mapRemoteToLocalStatus(task.status, transitions, localConfig),
		);
	}

	if (existingData) {
		const existingTask = existingData.tasks.find((t) => t.id === issueId);
		task = preserveLocalTaskFields(task, existingTask);
	}

	// Update cycle data
	if (existingData) {
		const existingTasks = existingData.tasks.filter((t) => t.id !== issueId);
		const finalTasks = [...existingTasks, task];

		// Sort by priority
		finalTasks.sort((a, b) => {
			const pa = getPrioritySortIndex(a.priority, config.priority_order);
			const pb = getPrioritySortIndex(b.priority, config.priority_order);
			return pa - pb;
		});

		existingData.tasks = finalTasks;
		existingData.updatedAt = new Date().toISOString();
		await saveCycleData(existingData);
	}

	return task;
}
