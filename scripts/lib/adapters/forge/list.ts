/**
 * How a forge adapter lists issues for GetIssuesOptions: what to ask the
 * forge itself (open or closed, one assignee or none, one label) and which
 * of its answers to keep (status, labels, excluded labels, assignees,
 * priorities; pull requests and other kinds never).
 */
import type { GetIssuesOptions, SourceIssue, SourceStatus } from "../types.js";

export interface ForgeIssueFilter {
	/** The issue states the wanted statuses live in */
	state: "open" | "closed" | "all";
	/** The issue matches the options */
	keep(issue: SourceIssue): boolean;
	/** The one assignee login asked for, to filter at the forge */
	onlyAssignee: string | undefined;
	/** Only issues without an assignee, to filter at the forge */
	unassigned: boolean;
	/** The one label asked for, to filter at the forge */
	onlyLabel: string | undefined;
	/** The kept issues are enough: no further page is read */
	enough(kept: number): boolean;
	/** The kept issues, at most `limit`; a cut is reported */
	take(kept: SourceIssue[]): SourceIssue[];
}

const isClosed = (status: SourceStatus) =>
	status.type === "completed" || status.type === "canceled";

export function forgeIssueFilter(
	options: GetIssuesOptions,
	statuses: SourceStatus[],
): ForgeIssueFilter {
	const wanted = options.statusNames?.filter(Boolean);
	const inWanted = statuses.filter((s) => !wanted || wanted.includes(s.name));
	const state = !inWanted.some(isClosed)
		? "open"
		: inWanted.every(isClosed)
			? "closed"
			: "all";
	const lower = (values: string[] | undefined) =>
		new Set((values ?? []).map((v) => v.toLowerCase()));
	const labelNames = lower(options.labelNames);
	const excluded = lower(options.excludeLabels);
	const { assignee: scope, priorities } = options;
	const assignees = lower(
		options.assigneeEmails ??
			(scope?.kind === "user" ? scope.emails : undefined),
	);
	const unassigned = scope?.kind === "unassigned";

	const keep = (issue: SourceIssue): boolean => {
		if (issue.isPullRequest) return false;
		if (wanted && !wanted.includes(issue.status)) return false;
		const names = issue.labels.map((l) => l.toLowerCase());
		if (labelNames.size > 0 && !names.some((n) => labelNames.has(n))) {
			return false;
		}
		if (names.some((n) => excluded.has(n))) return false;
		const holders = issue.assignees.map((a) => a.toLowerCase());
		if (assignees.size > 0 && !holders.some((a) => assignees.has(a))) {
			return false;
		}
		if (unassigned && holders.length > 0) return false;
		if (
			scope?.kind === "match" &&
			!holders.some((a) => a.includes(scope.needle.toLowerCase()))
		) {
			return false;
		}
		return !priorities?.length || priorities.includes(issue.priority);
	};

	// One login or label is asked of the forge; several are matched here. A
	// comma would read as two labels
	const [onlyAssignee] = assignees.size === 1 ? [...assignees] : [];
	const label =
		options.labelNames?.length === 1 ? options.labelNames[0] : undefined;
	const limit = options.limit ?? Number.POSITIVE_INFINITY;
	const { onTruncated } = options;
	return {
		state,
		keep,
		onlyAssignee,
		unassigned,
		onlyLabel: label && !/[",]/.test(label) ? label : undefined,
		// One more than the limit is looked for only when a cut is to be told
		enough: (kept) => (onTruncated ? kept > limit : kept >= limit),
		take: (kept) => {
			if (kept.length > limit) {
				onTruncated?.(`More than ${limit} issues match; raise --limit.`);
			}
			return kept.slice(0, limit);
		},
	};
}
