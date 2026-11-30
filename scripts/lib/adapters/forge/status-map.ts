/**
 * A forge issue has no workflow status, only open or closed and its labels.
 * The adapter derives a status from both, so every command keeps working
 * through `status_transitions`: Open, the mapped in-progress and in-review
 * labels (in review wins), Closed, and Not planned.
 */
import type { SourceStatus } from "../types.js";

/** Existing labels the user mapped to statuses; ttt never creates one. */
export interface ForgeLabels {
	in_progress?: string;
	in_review?: string;
	canceled?: string;
}

export type LabelRole = keyof ForgeLabels;

/** A label is the evidence of one workflow state, never two. */
export function requireDistinctRoleLabels(
	mapping: Partial<Record<LabelRole, string | null>>,
) {
	const used = new Map<string, LabelRole>();
	for (const role of ["in_progress", "in_review", "canceled"] as const) {
		const name = mapping[role];
		if (!name) continue;
		const key = name.toLowerCase();
		const previous = used.get(key);
		if (previous)
			throw new Error(
				`Label ${JSON.stringify(name)} cannot represent both ${previous.replace("_", "-")} and ${role.replace("_", "-")}. Choose a distinct label for each status.`,
			);
		used.set(key, role);
	}
}

export const OPEN = "Open";
export const CLOSED = "Closed";
export const NOT_PLANNED = "Not planned";

/** The statuses a repo with `labels` mapped has, in workflow order. */
export function forgeStatuses(labels: ForgeLabels = {}): SourceStatus[] {
	const statuses: SourceStatus[] = [
		{ id: "open", name: OPEN, type: "unstarted" },
	];
	if (labels.in_progress) {
		statuses.push({
			id: "in_progress",
			name: labels.in_progress,
			type: "started",
		});
	}
	if (labels.in_review) {
		statuses.push({ id: "in_review", name: labels.in_review, type: "started" });
	}
	statuses.push(
		{ id: "closed", name: CLOSED, type: "completed" },
		{ id: "not_planned", name: NOT_PLANNED, type: "canceled" },
	);
	return statuses.map((status, position) => ({ ...status, position }));
}

/** What the status of an issue is read from. */
export interface ForgeIssueState {
	state: string;
	/** GitHub: completed, not_planned, duplicate, reopened, or null */
	stateReason?: string | null;
	labels: string[];
}

const has = (labels: string[], name: string | undefined) =>
	!!name && labels.some((label) => label.toLowerCase() === name.toLowerCase());

/** The status `issue` stands for, with `labels` mapped. */
export function forgeStatusOf(
	issue: ForgeIssueState,
	labels: ForgeLabels = {},
): SourceStatus {
	const statuses = forgeStatuses(labels);
	const byId = (id: string) =>
		statuses.find((status) => status.id === id) as SourceStatus;
	if (issue.state === "closed") {
		const canceled =
			issue.stateReason === "not_planned" ||
			issue.stateReason === "duplicate" ||
			has(issue.labels, labels.canceled);
		return byId(canceled ? "not_planned" : "closed");
	}
	if (has(issue.labels, labels.in_review)) return byId("in_review");
	if (has(issue.labels, labels.in_progress)) return byId("in_progress");
	return byId("open");
}
