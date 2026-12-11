import { matchesCreator, type PlaneAdapter } from "../plane-adapter.js";
import type { IssueTextSearch, SourceIssue } from "../types.js";
import { htmlToText } from "./html.js";
import { priorities } from "./map.js";
import type { Query } from "./transport.js";
import type { PlaneWorkItem } from "./types.js";

const MAX_SCANNED = 2_000;
const MAX_RESULTS = 500;
const includes = (text: string, term: string) =>
	text.toLowerCase().includes(term.toLowerCase());

export async function searchPlaneText(
	options: IssueTextSearch,
	adapter: PlaneAdapter,
): Promise<SourceIssue[]> {
	if (!options.teamIds.length) return [];
	const users = await adapter.getUsers(options.teamIds[0]);
	const roster = new Map(users.map((user) => [user.id, user]));
	const query: Query = {
		project_id__in: options.teamIds.join(","),
		fields:
			"id,identifier,sequence_id,name,description_html,project_id,state_id,assignee_ids,label_ids,created_by_id,priority,archived_at,is_draft",
		expand: "state,assignees,labels",
		order_by: "-updated_at",
		priority:
			options.priority === undefined ? undefined : priorities[options.priority],
	};
	if (options.assignee.kind === "user") {
		const emails = new Set(
			options.assignee.emails.map((email) => email.toLowerCase()),
		);
		const ids = users
			.filter(({ email }) => email && emails.has(email.toLowerCase()))
			.map(({ id }) => id);
		if (!ids.length) return [];
		query.assignee_id__in = ids.join(",");
	} else if (options.assignee.kind === "unassigned")
		query.assignee_id__isnull = true;
	let scanned = 0;
	const matches: SourceIssue[] = [];
	for await (const rows of adapter.transport.scanOffset<PlaneWorkItem>(
		`${adapter.root}work-items/`,
		query,
		{ max: MAX_SCANNED },
	)) {
		scanned += rows.length;
		for (const row of rows) {
			if (
				row.archived_at ||
				row.is_draft ||
				!matchesCreator(row, roster, options.creator)
			)
				continue;
			if (options.assignee.kind === "match") {
				const needle = options.assignee.needle;
				if (
					!(row.assignee_ids ?? row.assignees?.map(({ id }) => id))?.some(
						(id) => {
							const user = roster.get(id);
							return (
								(user?.email && includes(user.email, needle)) ||
								(user?.displayName && includes(user.displayName, needle)) ||
								(user?.fullName && includes(user.fullName, needle))
							);
						},
					)
				)
					continue;
			}
			const issue = adapter.mapRow(row);
			if (options.status && !includes(issue.status, options.status)) continue;
			const label = options.label;
			if (label && !issue.labels.some((value) => includes(value, label)))
				continue;
			if (
				!includes(row.name, options.term) &&
				!includes(
					htmlToText(
						row.description_html ?? "",
						adapter.workspace,
						adapter.policy,
					),
					options.term,
				)
			)
				continue;
			if (matches.length < MAX_RESULTS) matches.push(issue);
		}
	}
	if (scanned >= MAX_SCANNED)
		console.warn(
			"Searched the 2000 most recently updated work items; narrow with --status, --label, --user or --priority.",
		);
	return matches;
}
