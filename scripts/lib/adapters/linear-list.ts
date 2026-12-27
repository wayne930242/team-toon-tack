import type { LinearClient } from "@linear/sdk";
import { ISSUE_PAGE_SIZE, MAX_FETCHED_ISSUES } from "../linear-paging.js";
import { withRetry } from "../retry.js";
import { closedAs } from "../ticket-state.js";
import type {
	GetIssuesOptions,
	IssueTextSearch,
	SourceIssue,
} from "./types.js";

type Filter = NonNullable<
	NonNullable<Parameters<LinearClient["searchIssues"]>[1]>["filter"]
>;

function commonFilters(options: GetIssuesOptions | IssueTextSearch): Filter {
	const { assignee, creator, priorities } = options;
	const contains = creator?.match
		? { containsIgnoreCase: creator.match }
		: undefined;
	return {
		creator: creator?.emails?.length
			? { email: { in: creator.emails } }
			: contains
				? {
						or: [
							{ name: contains },
							{ displayName: contains },
							{ email: contains },
						],
					}
				: undefined,
		assignee:
			assignee?.kind === "user"
				? { email: { in: assignee.emails } }
				: assignee?.kind === "match"
					? { email: { containsIgnoreCase: assignee.needle } }
					: assignee?.kind === "unassigned"
						? { null: true }
						: undefined,
		priority:
			priorities?.length === 1
				? { eq: priorities[0] }
				: priorities?.length
					? { in: priorities }
					: undefined,
	};
}

/** Every one of `names` on the ticket, each on any of its labels. */
function needLabels(
	filter: Filter,
	names: ({ containsIgnoreCase: string } | { in: string[] })[],
): void {
	if (names.length === 1) filter.labels = { name: names[0] };
	else if (names.length > 1) {
		filter.and = names.map((name) => ({ labels: { name } }));
	}
}

interface Connection<T> {
	nodes: T[];
	pageInfo: { hasNextPage: boolean; endCursor?: string | null };
}
interface Related {
	identifier: string;
	state: { name: string; type: string };
}
interface Match extends Related {
	id: string;
	title: string;
	description: string | null;
	priority: number;
	url: string;
	branchName: string;
	createdAt: string;
	dueDate: string | null;
	state: Related["state"] & { id: string };
	labels: Connection<{ name: string }>;
	assignee: { id: string; email: string } | null;
	parent: { identifier: string } | null;
	children: Connection<Related>;
	inverseRelations: Connection<{
		type: string;
		issue: { identifier: string; state: { type: string } };
	}>;
}

// Both Issue and IssueSearchResult expose these fields. Ask for the page
// boundary of each nested connection too: a hidden child can change who
// should pick a ticket up.
const nested = (labels: number, links: number) => `
	labels(first: ${labels}) { pageInfo { hasNextPage } nodes { name } }
	children(first: ${links}) { pageInfo { hasNextPage } nodes { identifier state { name type } } }
	inverseRelations(first: ${links}) { pageInfo { hasNextPage } nodes { type issue { identifier state { type } } } }`;
const FIELDS = `pageInfo { hasNextPage endCursor }
	nodes {
		id identifier title description priority url branchName createdAt dueDate
		state { id name type } assignee { id email } parent { identifier }
		${nested(20, 10)}
	}`;
const LIST = `query issues($filter: IssueFilter!, $after: String, $first: Int!) {
	issues(filter: $filter, after: $after, first: $first) { ${FIELDS} }
}`;
const SEARCH = `query searchIssueText($term: String!, $filter: IssueFilter!, $after: String, $first: Int!) {
	searchIssues(term: $term, filter: $filter, after: $after, first: $first, includeComments: false) { ${FIELDS} }
}`;

type Relations = Pick<Match, "id" | "labels" | "children" | "inverseRelations">;
const partial = (issue: Relations) =>
	[issue.labels, issue.children, issue.inverseRelations].some(
		(c) => c.pageInfo.hasNextPage,
	);

// Linear caps a query at 10,000 complexity points. Only tickets that
// overflowed a nested connection need the larger window, five at a time.
const RELATIONS = `query listRelations($ids: [ID!]!, $first: Int!) {
	issues(filter: { id: { in: $ids } }, first: $first) { nodes { id ${nested(250, 250)} } }
}`;
async function fillRelations(client: LinearClient, page: Match[]) {
	const wide = page.filter(partial);
	for (let i = 0; i < wide.length; i += 5) {
		const batch = wide.slice(i, i + 5);
		const variables = {
			ids: batch.map((issue) => issue.id),
			first: batch.length,
		};
		const { data } = await withRetry(
			() =>
				client.client.rawRequest<
					{ issues: { nodes: Relations[] } },
					typeof variables
				>(RELATIONS, variables),
			{ label: "fetch remaining issue relations" },
		);
		const byId = new Map(data?.issues.nodes.map((row) => [row.id, row]));
		for (const issue of batch) {
			const row = byId.get(issue.id);
			if (!row)
				throw new Error(
					`Linear returned no relations for ${issue.identifier}.`,
				);
			issue.children = row.children;
			issue.labels = row.labels;
			issue.inverseRelations = row.inverseRelations;
		}
	}
}

function toIssue(issue: Match): SourceIssue {
	return {
		id: issue.identifier,
		sourceId: issue.id,
		title: issue.title,
		description: issue.description ?? undefined,
		priority: issue.priority,
		url: issue.url,
		branchName: issue.branchName,
		createdAt: issue.createdAt,
		dueDate: issue.dueDate ?? undefined,
		status: issue.state.name,
		statusId: issue.state.id,
		statusType: issue.state.type,
		labels: issue.labels.nodes.map((l) => l.name),
		assigneeId: issue.assignee?.id,
		assigneeEmail: issue.assignee?.email,
		assignees: issue.assignee ? [issue.assignee.email] : [],
		parentIssueId: issue.parent?.identifier,
		children: issue.children.nodes.map((child) => ({
			id: child.identifier,
			status: child.state.name,
			statusType: child.state.type,
		})),
		blockers: issue.inverseRelations.nodes
			.filter(
				(r) => r.type === "blocks" && closedAs(r.issue.state.type) === null,
			)
			.map((r) => r.issue.identifier),
	};
}

export async function listLinearIssues(
	client: LinearClient,
	options: GetIssuesOptions | IssueTextSearch,
): Promise<SourceIssue[]> {
	const filter = commonFilters(options);
	const search = "term" in options;
	if (search) {
		if (!options.teamIds.length) return [];
		filter.team = { id: { in: options.teamIds } };
		needLabels(
			filter,
			(options.labels ?? []).map((name) => ({ containsIgnoreCase: name })),
		);
		const states = options.statuses?.map((name) => ({
			name: { containsIgnoreCase: name },
		}));
		if (states?.length)
			filter.state = states.length === 1 ? states[0] : { or: states };
	} else {
		filter.team = { id: { eq: options.teamId } };
		if (options.cycleId) filter.cycle = { id: { eq: options.cycleId } };
		if (options.statusNames?.length)
			filter.state = { name: { in: options.statusNames } };
		const groups = [options.labelNames ?? [], ...(options.labelGroups ?? [])];
		needLabels(
			filter,
			groups.filter((g) => g.length > 0).map((names) => ({ in: names })),
		);
		if (options.assigneeEmails?.length)
			filter.assignee = { email: { in: options.assigneeEmails } };
	}
	const cap = options.limit ?? MAX_FETCHED_ISSUES;
	const excluded = new Set(search ? [] : options.excludeLabels);
	const matches: SourceIssue[] = [];
	let after: string | undefined;
	let read = 0;
	let incomplete = false;
	while (read < cap) {
		const variables = {
			filter,
			after,
			first: Math.min(search ? 50 : ISSUE_PAGE_SIZE, cap - read),
			...(search ? { term: options.term } : {}),
		};
		const { data } = await withRetry(
			() =>
				client.client.rawRequest<
					Record<"issues" | "searchIssues", Connection<Match>>,
					typeof variables
				>(search ? SEARCH : LIST, variables),
			{ label: search ? "search issue text" : "fetch issues" },
		);
		const page = data?.[search ? "searchIssues" : "issues"];
		if (!page) throw new Error("Linear returned no issue page.");
		await fillRelations(client, page.nodes);
		for (const issue of page.nodes) {
			incomplete ||= partial(issue);
			const match = toIssue(issue);
			if (!match.labels.some((l) => excluded.has(l))) matches.push(match);
		}
		read += page.nodes.length;
		if (!page.pageInfo.hasNextPage) break;
		if (read >= cap) {
			options.onTruncated?.(
				`Linear stopped at ${cap} issues; narrow the search.`,
			);
			break;
		}
		const cursor = page.pageInfo.endCursor;
		if (!page.nodes.length || !cursor || cursor === after)
			throw new Error("Linear issue pagination did not advance.");
		after = cursor;
	}
	if (incomplete)
		options.onTruncated?.(
			"A Linear ticket has more than 250 labels, children or relations.",
		);
	return matches;
}
