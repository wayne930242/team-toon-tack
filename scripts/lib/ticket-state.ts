/**
 * What a ticket's state means, for every command and source: whether it is
 * closed, the local status and the kind a source status stands for, whether
 * it is the user's, whether this workspace writes the source at once, and
 * the status names used when the config has none. Pure: no source, no file.
 * source-routing.test.ts keeps these rules out of other modules.
 */

import type { Config, LocalConfig, StatusTransitions, Task } from "../utils.js";

/**
 * Normalize todo status value to array
 * Only `todo` supports multiple values for sync filtering
 */
export function normalizeTodoStatuses(
	todo: string | string[] | undefined,
): string[] {
	if (!todo) return [];
	return Array.isArray(todo) ? todo : [todo];
}

/**
 * Get all statuses to sync (flattens todo array + in_progress)
 */
export function getSyncStatuses(transitions: StatusTransitions): string[] {
	return [...normalizeTodoStatuses(transitions.todo), transitions.in_progress];
}

/**
 * Collect all statuses that should be treated as "in review"
 * This includes the generic testing transition plus any team-specific testing
 * statuses chosen during init/config.
 */
export function getReviewStatuses(
	transitions: StatusTransitions,
	localConfig?: LocalConfig,
): string[] {
	const statuses = new Set<string>();

	if (transitions.testing) {
		statuses.add(transitions.testing);
	}

	if (localConfig?.dev_testing_status) {
		statuses.add(localConfig.dev_testing_status);
	}

	for (const team of localConfig?.qa_pm_teams ?? []) {
		if (team.testing_status) {
			statuses.add(team.testing_status);
		}
	}

	return [...statuses];
}

/** The local status the transitions give a status name. */
function localStatusOfName(
	status: string,
	transitions: StatusTransitions,
	localConfig?: LocalConfig,
): Task["localStatus"] {
	if (status === transitions.done) return "completed";
	if (status === transitions.in_progress) return "in-progress";
	if (getReviewStatuses(transitions, localConfig).includes(status)) {
		return "in-review";
	}
	if (transitions.blocked && status === transitions.blocked) return "blocked";
	return "pending";
}

/**
 * How a ticket in a status of this type ended: done, or dropped (canceled,
 * or Linear's duplicate). Null while it is open or the type is unknown.
 */
export function closedAs(type: string | undefined): "done" | "dropped" | null {
	if (type === "completed") return "done";
	if (type === "canceled" || type === "duplicate") return "dropped";
	return null;
}

/**
 * True when the source has finished with a ticket in this status: its type
 * says so, or, where the source types none (Trello's lists), its name is
 * the done status.
 */
export function isClosedStatus(
	status: string,
	type: string | undefined,
	done: string,
): boolean {
	return type ? closedAs(type) !== null : status === done;
}

/**
 * True when the work is done: the status is the configured done one, whatever
 * its type, or another of type completed. A canceled ticket is closed, not
 * done.
 */
export function isDoneStatus(
	status: string,
	type: string | undefined,
	done: string | undefined,
): boolean {
	return status === done || closedAs(type) === "done";
}

/**
 * The local status a source status stands for. A team may name several
 * states of type completed ("Done", "Released"); each is completed, though
 * the transitions name one. Without a type the name alone decides.
 */
export function localStatusOf(
	status: string,
	type: string | undefined,
	transitions: StatusTransitions,
	localConfig?: LocalConfig,
): Task["localStatus"] {
	return closedAs(type) === "done"
		? "completed"
		: localStatusOfName(status, transitions, localConfig);
}

/**
 * The local status a claim reads from a source status: anything but
 * "pending" is taken. Stricter than localStatusOf, since a team names its
 * started and canceled states freely: one the transitions do not name is
 * still in progress or finished here, though a sync keeps it as pending.
 */
export function claimStatusOf(
	status: string,
	type: string | undefined,
	transitions: StatusTransitions,
	localConfig?: LocalConfig,
): Task["localStatus"] {
	const named = localStatusOfName(status, transitions, localConfig);
	if (named !== "pending") return named;
	if (closedAs(type)) return "completed";
	return type === "started" ? "in-progress" : "pending";
}

/**
 * The kind of a status, by Linear's state types: the source's own word when
 * it gave one, else the configured statuses (Trello's lists), else the
 * transitions (done is completed, in progress and the review statuses are
 * started, the todo statuses unstarted). Undefined when none knows it.
 */
export function kindOf(
	status: string,
	config: Config,
	localConfig: LocalConfig,
	given?: string,
): string | undefined {
	if (given) return given;
	const configured = Object.values(config.statuses ?? {}).find(
		(s) => s.name === status,
	)?.type;
	if (configured) return configured;
	const t = getStatusTransitions(config);
	if (status === t.done) return "completed";
	if (
		status === t.in_progress ||
		getReviewStatuses(t, localConfig).includes(status)
	) {
		return "started";
	}
	return normalizeTodoStatuses(t.todo).includes(status)
		? "unstarted"
		: undefined;
}

/** The current user as the source assigns tickets to them. */
export interface Me {
	/** Owner identities (getUserIdentities): emails, or forge logins */
	identities: string[];
	/**
	 * Source user ids (memberIdsOf): a ticket that carries Trello's member
	 * ids is matched by them. Left out, only the identities count
	 */
	memberIds?: string[];
}

/** The source user ids config.toon holds for these user keys. */
export function memberIdsOf(config: Config, userKeys: string[]): string[] {
	return userKeys
		.map((key) => config.users[key]?.id)
		.filter((id): id is string => !!id);
}

/** Every assignee of a cached ticket, by owner identity. */
export function assigneesOf(
	task: Pick<Task, "assignee" | "assignees">,
): string[] {
	if (task.assignees && task.assignees.length > 0) return task.assignees;
	return task.assignee ? [task.assignee] : [];
}

/** True when the source assigns the ticket to the current user. */
export function isMine(
	ticket: Pick<Task, "assignee" | "assignees" | "trelloMemberIds">,
	me: Me,
): boolean {
	const { memberIds } = me;
	if (memberIds && ticket.trelloMemberIds) {
		return ticket.trelloMemberIds.some((id) => memberIds.includes(id));
	}
	const mine = new Set(me.identities.map((i) => i.toLowerCase()));
	return assigneesOf(ticket).some((a) => mine.has(a.toLowerCase()));
}

/** True when commands change the source at once; false keeps them local-only. */
export function writesSource(
	localConfig: Pick<LocalConfig, "status_source">,
): boolean {
	return (localConfig.status_source || "remote") === "remote";
}

/**
 * Format todo status for display (handles string | string[])
 */
export function formatTodoStatus(todo: string | string[]): string {
	return Array.isArray(todo) ? todo.join(", ") : todo;
}

/**
 * Get first todo status (for defaults and pushing to remote)
 */
export function getFirstTodoStatus(
	todo: string | string[] | undefined,
): string | undefined {
	if (!todo) return undefined;
	return Array.isArray(todo) ? todo[0] : todo;
}

/**
 * The configured status transitions; a config without them takes the
 * names ttt used before they were configurable.
 */
export function getStatusTransitions(config: Config): StatusTransitions {
	return (
		config.status_transitions || {
			todo: "Todo",
			in_progress: "In Progress",
			done: "Done",
			testing: "Testing",
		}
	);
}

/** The transitions a sync works by. */
export interface SyncTransitions extends StatusTransitions {
	/** Where a push sends a review, before `testing` */
	reviewTarget?: string;
}

/**
 * The transitions, with the default testing name kept in its place: a push
 * sends a review to the user's `dev_testing_status` first, and to the
 * default only where the source has it. With neither, a review stays local.
 */
export function syncTransitions(
	config: Config,
	localConfig: LocalConfig,
	statusNames: string[],
): SyncTransitions {
	const transitions = getStatusTransitions(config);
	if (config.status_transitions) return transitions;
	const { testing, ...rest } = transitions;
	const reviewTarget = localConfig.dev_testing_status;
	if (reviewTarget) return { ...transitions, reviewTarget };
	return testing && statusNames.includes(testing) ? transitions : rest;
}

/** The source status a local status moves a ticket to, by the transitions. */
export function targetStatusOf(
	localStatus:
		| "pending"
		| "in-progress"
		| "in-review"
		| "completed"
		| "blocked",
	config: Config,
): string | undefined {
	const transitions = getStatusTransitions(config);
	switch (localStatus) {
		case "pending":
			return getFirstTodoStatus(transitions.todo);
		case "in-progress":
			return transitions.in_progress;
		case "in-review":
			return transitions.testing;
		case "completed":
			return transitions.done;
		case "blocked":
			return transitions.blocked;
		default:
			return undefined;
	}
}
