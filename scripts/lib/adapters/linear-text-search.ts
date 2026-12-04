import type { LinearClient } from "@linear/sdk";
import { createLinearClient } from "../linear-auth.js";
import { MAX_FETCHED_ISSUES } from "../linear-paging.js";
import { withRetry } from "../retry.js";
import type { CreatorFilter, IssueTextSearch, SourceIssue } from "./types.js";

type Filter = NonNullable<
	NonNullable<Parameters<LinearClient["searchIssues"]>[1]>["filter"]
>;

export function creatorCondition(creator?: CreatorFilter): Filter["creator"] {
	if (creator?.emails?.length) return { email: { in: creator.emails } };
	if (!creator?.match) return undefined;
	const contains = { containsIgnoreCase: creator.match };
	return {
		or: [{ name: contains }, { displayName: contains }, { email: contains }],
	};
}

interface Match {
	id: string;
	identifier: string;
	title: string;
	description: string | null;
	priority: number;
	url: string;
	state: { id: string; name: string };
	labels: { nodes: { name: string }[] };
	assignee: { id: string; email: string } | null;
	parent: { identifier: string } | null;
}
interface SearchPage {
	searchIssues: {
		nodes: Match[];
		pageInfo: { hasNextPage: boolean; endCursor: string | null };
	};
}

const SEARCH = `query searchIssueText($term: String!, $filter: IssueFilter!, $after: String, $first: Int!) {
	searchIssues(term: $term, filter: $filter, after: $after, first: $first, includeComments: false) {
		pageInfo { hasNextPage endCursor }
		nodes { id identifier title description priority url state { id name } labels(first: 50) { nodes { name } } assignee { id email } parent { identifier } }
	}
}`;

export async function searchLinearText(
	options: IssueTextSearch,
): Promise<SourceIssue[]> {
	if (options.teamIds.length === 0) return [];
	const client = createLinearClient();
	const { assignee, creator, priority, label, status, term } = options;
	const filter: Filter = {
		team: { id: { in: options.teamIds } },
		creator: creatorCondition(creator),
		assignee:
			assignee.kind === "user"
				? { email: { in: assignee.emails } }
				: assignee.kind === "match"
					? { email: { containsIgnoreCase: assignee.needle } }
					: assignee.kind === "unassigned"
						? { null: true }
						: undefined,
		priority: priority === undefined ? undefined : { eq: priority },
		labels: label ? { name: { containsIgnoreCase: label } } : undefined,
		state: status ? { name: { containsIgnoreCase: status } } : undefined,
	};
	const matches: SourceIssue[] = [];
	let after: string | undefined;
	for (;;) {
		const variables = {
			term,
			filter,
			after,
			first: Math.min(50, MAX_FETCHED_ISSUES - matches.length),
		};
		const { data } = await withRetry(
			() =>
				client.client.rawRequest<SearchPage, typeof variables>(
					SEARCH,
					variables,
				),
			{ label: "search issue text" },
		);
		if (!data) throw new Error("Linear returned no data for the search.");
		const { nodes, pageInfo } = data.searchIssues;
		for (const issue of nodes)
			matches.push({
				id: issue.identifier,
				sourceId: issue.id,
				title: issue.title,
				description: issue.description ?? undefined,
				priority: issue.priority,
				url: issue.url,
				status: issue.state.name,
				statusId: issue.state.id,
				labels: issue.labels.nodes.map((l) => l.name),
				assigneeId: issue.assignee?.id,
				assigneeEmail: issue.assignee?.email,
				assignees: issue.assignee ? [issue.assignee.email] : [],
				parentIssueId: issue.parent?.identifier,
			});
		if (!pageInfo.hasNextPage) break;
		if (matches.length >= MAX_FETCHED_ISSUES) {
			console.warn(
				`Search stopped at ${MAX_FETCHED_ISSUES} issues; narrow the query to see more.`,
			);
			break;
		}
		if (!nodes.length || !pageInfo.endCursor || pageInfo.endCursor === after)
			throw new Error("Linear search pagination did not advance.");
		after = pageInfo.endCursor;
	}
	return matches;
}
