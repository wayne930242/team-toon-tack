/**
 * How a forge adapter lists issues for GetIssuesOptions: whether closed
 * issues are wanted (a closed status was asked for), which issues to keep
 * (status, labels, excluded labels, assignee logins; pull requests and
 * other kinds never), and the one login the forge can filter by itself.
 */
import type { GetIssuesOptions, SourceIssue, SourceStatus } from "../types.js";

export interface ForgeIssueFilter {
	/** A closed status is wanted: list closed issues too */
	closedWanted: boolean;
	/** The issue matches the options */
	keep(issue: SourceIssue): boolean;
	/** The one assignee login asked for, to filter at the forge */
	onlyAssignee: string | undefined;
	/** At most this many issues */
	limit: number;
}

export function forgeIssueFilter(
	options: GetIssuesOptions,
	statuses: SourceStatus[],
): ForgeIssueFilter {
	const wanted = options.statusNames?.filter(Boolean);
	const closedWanted =
		!wanted ||
		statuses.some(
			(s) =>
				wanted.includes(s.name) &&
				(s.type === "completed" || s.type === "canceled"),
		);
	const lower = (values: string[] | undefined) =>
		new Set((values ?? []).map((v) => v.toLowerCase()));
	const labelNames = lower(options.labelNames);
	const excluded = lower(options.excludeLabels);
	const assignees = lower(options.assigneeEmails);

	const keep = (issue: SourceIssue): boolean => {
		if (issue.isPullRequest) return false;
		if (wanted && !wanted.includes(issue.status)) return false;
		const names = issue.labels.map((l) => l.toLowerCase());
		if (labelNames.size > 0 && !names.some((n) => labelNames.has(n))) {
			return false;
		}
		if (names.some((n) => excluded.has(n))) return false;
		if (
			assignees.size > 0 &&
			!issue.assignees.some((a) => assignees.has(a.toLowerCase()))
		) {
			return false;
		}
		return true;
	};

	// One login is asked of the forge; several are matched here
	const [onlyAssignee] = assignees.size === 1 ? [...assignees] : [];
	return {
		closedWanted,
		keep,
		onlyAssignee,
		limit: options.limit ?? Number.POSITIVE_INFINITY,
	};
}
