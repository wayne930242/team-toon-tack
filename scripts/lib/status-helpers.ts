/**
 * Helper functions for status transitions
 * Handles the case where `todo` can be string | string[]
 */

import type { Config, LocalConfig, StatusTransitions } from "../utils.js";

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

/**
 * Map remote status to local status using transitions
 */
export function mapRemoteToLocalStatus(
	remoteStatus: string,
	transitions: StatusTransitions,
	localConfig?: LocalConfig,
): "pending" | "in-progress" | "completed" | "in-review" | "blocked" {
	if (remoteStatus === transitions.done) {
		return "completed";
	}
	if (remoteStatus === transitions.in_progress) {
		return "in-progress";
	}
	if (getReviewStatuses(transitions, localConfig).includes(remoteStatus)) {
		return "in-review";
	}
	if (transitions.blocked && remoteStatus === transitions.blocked) {
		return "blocked";
	}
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
 * The local status a source status stands for. A team may name several
 * states of type completed ("Done", "Released"); each is completed, though
 * the transitions name one.
 */
export function localStatusOf(
	status: string,
	type: string | undefined,
	transitions: StatusTransitions,
	localConfig?: LocalConfig,
): ReturnType<typeof mapRemoteToLocalStatus> {
	return type === "completed"
		? "completed"
		: mapRemoteToLocalStatus(status, transitions, localConfig);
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
