/**
 * Which tickets a claim names: the pending ones it may pick, and each
 * requested id resolved locally or at the source.
 */
import {
	createAdapter,
	sourceCapabilities,
	sourceOf,
} from "../lib/adapters/index.js";
import type { SourceIssue, SourceStatus } from "../lib/adapters/types.js";
import { applyLocalStatus } from "../lib/local-status.js";
import { classify, fail } from "../lib/machine/index.js";
import { sourceIssueToTask } from "../lib/remote-task.js";
import {
	getStatusTransitions,
	mapRemoteToLocalStatus,
} from "../lib/status-helpers.js";
import {
	appActorUserEmails,
	assigneesOf,
	type Config,
	type CycleData,
	findTaskByIssueId,
	getPrioritySortIndex,
	getSourceType,
	getUserIdentities,
	type LocalConfig,
	type Task,
} from "../utils.js";

/** What `claim` decided to do with one requested ticket. */
export interface ClaimOutcome {
	task: Task;
	action: "claim" | "already-in-progress" | "skip";
}

export function pickTasks(
	outcomes: ClaimOutcome[],
	match: (action: ClaimOutcome["action"]) => boolean,
): Task[] {
	return outcomes.filter((o) => match(o.action)).map((o) => o.task);
}

/**
 * Pending tasks assigned to the current user, highest priority first. On a
 * local board, where no one hands tickets out, a user with none assigned
 * gets the unassigned ones in a Todo status instead.
 */
export function getPendingTasks(
	data: CycleData,
	config: Config,
	localConfig: LocalConfig,
): Task[] {
	const userKeys = Array.isArray(localConfig.current_user)
		? localConfig.current_user
		: localConfig.current_user
			? [localConfig.current_user]
			: [];
	const currentUserEmails =
		userKeys.length === 0
			? appActorUserEmails(config).map((e) => e.toLowerCase())
			: userKeys
					.map((key) => {
						const user = config.users[key];
						return user && sourceOf(config).ownerIdentity(user)?.toLowerCase();
					})
					.filter((email): email is string => !!email);

	const byPriority = (tasks: Task[]) =>
		tasks.sort((a, b) => {
			const pa = getPrioritySortIndex(a.priority, config.priority_order);
			const pb = getPrioritySortIndex(b.priority, config.priority_order);
			return pa - pb;
		});
	const pending = data.tasks.filter((t) => t.localStatus === "pending");
	if (currentUserEmails.length === 0) return byPriority(pending); // No filter = all users
	const mine = pending.filter((t) =>
		assigneesOf(t).some((a) => currentUserEmails.includes(a.toLowerCase())),
	);
	if (mine.length > 0 || !sourceCapabilities(config).handsOutUnassigned) {
		return byPriority(mine);
	}
	const todo = getStatusTransitions(config).todo;
	const todoNames = Array.isArray(todo) ? todo : [todo];
	return byPriority(
		pending.filter(
			(t) => assigneesOf(t).length === 0 && todoNames.includes(t.status),
		),
	);
}

/**
 * The local status a source status of `type` stands for, where its name
 * alone says `named`. Closed states are named per team ("Canceled",
 * "Duplicate", ...), and so are started ones, so the configured names alone
 * miss them; the state type does not.
 */
export function localStatusOfType(
	type: string | undefined,
	named: Task["localStatus"],
): Task["localStatus"] {
	if (named !== "pending") return named;
	if (type === "completed" || type === "canceled") return "completed";
	if (type === "started") return "in-progress";
	return named;
}

export function observedLocalStatus(
	issue: SourceIssue,
	statuses: SourceStatus[],
	config: Config,
	localConfig: LocalConfig,
): Task["localStatus"] {
	if (issue.statusType === "completed" || issue.statusType === "canceled")
		return "completed";
	const type =
		issue.statusType ??
		statuses.find((state) => state.name === issue.status)?.type;
	return localStatusOfType(
		type,
		mapRemoteToLocalStatus(
			issue.status,
			getStatusTransitions(config),
			localConfig,
		),
	);
}

/**
 * Fetch a ticket that local data does not hold. Returns null when the source
 * is unreachable or has no such ticket; the caller aborts the batch.
 */
export async function fetchRemoteTask(
	issueId: string,
	config: Config,
	localConfig: LocalConfig,
): Promise<Task | null> {
	const adapter = createAdapter(config);
	try {
		const issue = await adapter.searchIssue(issueId);
		if (!issue) return null;
		const task = sourceIssueToTask(
			issue,
			getSourceType(config),
			getUserIdentities(config, localConfig),
		);
		const teamId = config.teams[localConfig.team]?.id;
		let localStatus = observedLocalStatus(issue, [], config, localConfig);
		if (localStatus === "pending" && issue.statusType === undefined && teamId) {
			localStatus = observedLocalStatus(
				issue,
				await adapter.getStatuses(teamId),
				config,
				localConfig,
			);
		}
		applyLocalStatus(task, "pull", localStatus);
		return task;
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		if (sourceOf(config).validateConfig)
			fail(
				classify(error).code,
				`Could not look up ${issueId} remotely: ${message}`,
			);
		console.error(`Could not look up ${issueId} remotely: ${message}`);
		return null;
	}
}

/**
 * Resolve the requested tickets, exiting if any ID is unknown both locally
 * and at the source. `fetched` holds the tickets that came from the source so
 * the caller can store them once it knows they will be claimed.
 */
export async function resolveTasks(
	data: CycleData,
	issueIds: string[],
	config: Config,
	localConfig: LocalConfig,
): Promise<{ tasks: Task[]; fetched: Set<Task> }> {
	const tasks: Task[] = [];
	const fetched = new Set<Task>();
	const missing: string[] = [];

	// Two spellings of one ticket (123 and MP-123) name it once
	const add = (task: Task) => {
		if (!tasks.some((t) => t.id === task.id)) tasks.push(task);
	};
	for (const issueId of issueIds) {
		const local = findTaskByIssueId(data.tasks, issueId);
		if (local) {
			add(local);
			continue;
		}
		const remote = await fetchRemoteTask(issueId, config, localConfig);
		if (remote) {
			if (!tasks.some((t) => t.id === remote.id)) fetched.add(remote);
			add(remote);
		} else {
			missing.push(issueId);
		}
	}

	if (missing.length > 0) {
		fail(
			"not_found",
			`Issue ${missing.join(", ")} not found in local data or at the source (use the full ID, e.g. MP-123). No ticket claimed.`,
			{ missing },
		);
	}
	return { tasks, fetched };
}

export function decide(task: Task): ClaimOutcome {
	switch (task.localStatus) {
		case "pending":
			return { task, action: "claim" };
		case "in-progress":
			console.log(`⚠️ 此任務 ${task.id} 已在進行中`);
			return { task, action: "already-in-progress" };
		case "completed":
			console.log(`⚠️ 此任務 ${task.id} 已完成`);
			return { task, action: "skip" };
		case "in-review":
			console.log(`⚠️ 此任務 ${task.id} 正在審核中`);
			return { task, action: "skip" };
		case "blocked":
			console.log(`⚠️ 此任務 ${task.id} 已被阻擋`);
			return { task, action: "skip" };
	}
}
