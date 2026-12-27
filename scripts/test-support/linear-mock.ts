/**
 * Preloaded (`bun --preload`) into CLI subprocesses so they talk to a fake
 * Linear. Each GraphQL request is appended to MOCK_LINEAR_LOG as one JSON line
 * `{ name, variables }`, which lets tests assert on what the CLI asked for.
 *
 * Without MOCK_LINEAR_STATE the fake holds one ticket, MP-7. With it, the
 * file it names holds the tickets as JSON
 * `{ issues: { "MP-1": { state, parent?, comments? } } }`; status updates and
 * new comments are written back, so a test can run several CLI processes
 * against one fake workspace and read the result.
 *
 * Creates (issues, comments, labels, relations) take the client's `id`, as
 * Linear does, and refuse an id that exists. A missing entity is answered
 * with Linear's "Entity not found" GraphQL error. Created issues are numbered
 * ENG-<n> (team-dev's key).
 */
import {
	appendFileSync,
	existsSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";

const STATES = [
	{ id: "s-backlog", name: "Backlog", type: "backlog" },
	{ id: "s-todo", name: "Todo", type: "unstarted" },
	{ id: "s-progress", name: "In Progress", type: "started" },
	{ id: "s-review", name: "In Review", type: "started" },
	{ id: "s-code-review", name: "Code Review", type: "started" },
	{ id: "s-done", name: "Done", type: "completed" },
	{ id: "s-released", name: "Released", type: "completed" },
	{ id: "s-canceled", name: "Canceled", type: "canceled" },
	{ id: "s-duplicate", name: "Duplicate", type: "duplicate" },
];

interface MockIssue {
	/** Workflow state id, e.g. "s-review" */
	state: string;
	teamId?: string;
	/** Identifier of the parent ticket */
	parent?: string;
	comments?: string[];
	attachments?: { id: string; title: string; url: string }[];
	/** Ids of `comments`, same order, for comments created with an id */
	commentIds?: string[];
	/** UUID; default uuid-<identifier> */
	id?: string;
	title?: string;
	description?: string;
	priority?: number;
	labelIds?: string[];
	assigneeId?: string;
	estimate?: number;
	createdAt?: string;
	dueDate?: string;
	/** Ids it had in other teams; Linear still resolves them */
	previousIdentifiers?: string[];
}

interface MockState {
	issues: Record<string, MockIssue>;
	labels?: { id: string; name: string; color?: string }[];
	relations?: {
		id: string;
		issueId: string;
		relatedIssueId: string;
		type: string;
	}[];
	nextNumber?: number;
}

// MOCK_LINEAR_ESTIMATION="<type>[,extended][,zero]": the team's estimate
// scale (default fibonacci). An estimate off the scale is refused.
const [estimationType = "fibonacci", ...estimationFlags] = envList(
	"MOCK_LINEAR_ESTIMATION",
);
const TEAM = {
	id: "team-dev",
	name: "Dev",
	// MOCK_LINEAR_TEAM_KEY: the team's key (default ENG)
	key: process.env.MOCK_LINEAR_TEAM_KEY ?? "ENG",
	issueEstimationType: estimationType,
	issueEstimationExtended: estimationFlags.includes("extended"),
	issueEstimationAllowZero: estimationFlags.includes("zero"),
};
const SCALES: Record<string, number[]> = {
	exponential: [1, 2, 4, 8, 16, 32, 64],
	fibonacci: [1, 2, 3, 5, 8, 13, 21],
	linear: [1, 2, 3, 4, 5, 6, 7],
	tShirt: [1, 2, 3, 5, 8, 13, 21],
};

function checkEstimate(estimate: number | null | undefined): void {
	if (estimate === undefined || estimate === null) return;
	const scale = (SCALES[TEAM.issueEstimationType] ?? []).slice(
		0,
		TEAM.issueEstimationExtended ? 7 : 5,
	);
	if (TEAM.issueEstimationAllowZero) scale.push(0);
	if (!scale.includes(estimate)) {
		throw new InputError(
			`Argument Validation Error: estimate ${estimate} is not on the team's scale`,
		);
	}
}
const USERS = [
	{
		id: "u-alice",
		name: "Alice",
		displayName: "alice",
		email: "alice@example.com",
		active: true,
	},
	{
		id: "u-zed",
		name: "Zed",
		displayName: "zed",
		email: "zed@example.com",
		active: true,
	},
];

/** Answered as a GraphQL error, the way Linear reports bad input. */
class InputError extends Error {}
/** A missing entity, as Linear reports it. */
class NotFound extends InputError {}

const statePath = process.env.MOCK_LINEAR_STATE;

// MOCK_CRASH_BEFORE_WRITE and MOCK_CRASH_AFTER_WRITE name files (base
// names): the process dies right before, or right after, it moves a new copy
// of one into place, as a crash between two writes would
const crashBefore = envList("MOCK_CRASH_BEFORE_WRITE");
const crashAfter = envList("MOCK_CRASH_AFTER_WRITE");
if (crashBefore.length > 0 || crashAfter.length > 0) {
	const rename = fsp.rename;
	fsp.rename = (async (from, to) => {
		const name = path.basename(String(to));
		if (crashBefore.includes(name)) process.exit(137);
		await rename(from, to);
		if (crashAfter.includes(name)) process.exit(137);
	}) as typeof fsp.rename;
}

// MOCK_PAUSE_BEFORE_READ names a file (base name): the first read of it
// writes the process's pid to MOCK_PAUSE_SIGNAL, then waits until
// MOCK_PAUSE_GATE exists, as a command slow between two reads would be
const pauseOn = process.env.MOCK_PAUSE_BEFORE_READ;
if (pauseOn) {
	const readFile = fsp.readFile;
	let paused = false;
	fsp.readFile = (async (file: Parameters<typeof readFile>[0], ...rest) => {
		if (!paused && path.basename(String(file)) === pauseOn) {
			paused = true;
			writeFileSync(process.env.MOCK_PAUSE_SIGNAL as string, `${process.pid}`);
			while (!existsSync(process.env.MOCK_PAUSE_GATE as string)) {
				await new Promise((resolve) => setTimeout(resolve, 50));
			}
		}
		return readFile(file, ...(rest as [BufferEncoding]));
	}) as typeof fsp.readFile;
}

function loadState(): MockState {
	if (statePath) return JSON.parse(readFileSync(statePath, "utf8"));
	// MOCK_LINEAR_ISSUE_STATE picks the workflow state the fake MP-7 sits
	// in, MOCK_LINEAR_ISSUE_ASSIGNEE its assignee's user id.
	return {
		issues: {
			"MP-7": {
				state: process.env.MOCK_LINEAR_ISSUE_STATE ?? "s-backlog",
				assigneeId: process.env.MOCK_LINEAR_ISSUE_ASSIGNEE,
			},
		},
	};
}

function saveState(state: MockState): void {
	if (statePath) writeFileSync(statePath, JSON.stringify(state, null, 2));
}

let currentState: MockState | undefined;

const uuid = (identifier: string) =>
	currentState?.issues[identifier]?.id ??
	(identifier === "MP-7" && !statePath
		? "uuid-backlog-7"
		: `uuid-${identifier}`);

function issueNode(identifier: string, issue: MockIssue) {
	return {
		__typename: "Issue",
		id: uuid(identifier),
		identifier,
		title:
			issue.title ?? (statePath ? `Task ${identifier}` : "Backlog follow-up"),
		description: issue.description,
		priority: issue.priority ?? 3,
		estimate: issue.estimate,
		branchName: identifier.toLowerCase(),
		url: `https://linear.app/x/issue/${identifier}`,
		createdAt: issue.createdAt ?? "2026-10-01T00:00:00.000Z",
		team: { id: issue.teamId ?? "team-dev" },
		state: { id: issue.state },
		assignee: issue.assigneeId ? { id: issue.assigneeId } : undefined,
		parent: issue.parent ? { id: uuid(issue.parent) } : undefined,
		labelIds: issue.labelIds ?? [],
		previousIdentifiers: issue.previousIdentifiers ?? [],
		reactionData: [],
		reactions: [],
	};
}

function findByUuid(
	state: MockState,
	id: string | undefined,
): [string, MockIssue] | undefined {
	return Object.entries(state.issues).find(
		([key, issue]) =>
			uuid(key) === id ||
			key === id ||
			(id && issue.previousIdentifiers?.includes(id)),
	);
}

const page = (name: string, nodes: unknown[]) => ({
	[name]: {
		__typename: "Connection",
		nodes,
		pageInfo: { hasNextPage: false, endCursor: null },
	},
});

interface Variables {
	id?: string;
	term?: string;
	ids?: string[];
	first?: number;
	after?: string;
	filter?: {
		team?: { id?: { in?: string[] } };
		parent?: { id?: { eq?: string } };
		state?: { name?: { in?: string[] } };
		priority?: { in?: number[]; eq?: number };
	};
	input?: {
		id?: string;
		stateId?: string;
		issueId?: string;
		relatedIssueId?: string;
		type?: string;
		body?: string;
		title?: string;
		description?: string | null;
		priority?: number;
		labelIds?: string[];
		assigneeId?: string | null;
		parentId?: string | null;
		estimate?: number | null;
		createdAt?: string;
		name?: string;
		color?: string;
	};
}

function envList(name: string): string[] {
	return (process.env[name] ?? "").split(",").filter(Boolean);
}

function idTaken(state: MockState, id: string | undefined): boolean {
	if (!id) return false;
	return (
		Object.keys(state.issues).some((key) => uuid(key) === id) ||
		Object.values(state.issues).some((i) => i.commentIds?.includes(id)) ||
		(state.labels ?? []).some((l) => l.id === id) ||
		(state.relations ?? []).some((r) => r.id === id)
	);
}

let issueReads = 0;
function respond(
	query: string,
	variables: Variables = {},
): Record<string, unknown> {
	const state = loadState();
	currentState = state;
	const allIssues = () =>
		Object.entries(state.issues).map(([key, issue]) => issueNode(key, issue));

	if (query.includes("query workflowStates(")) {
		return page(
			"workflowStates",
			STATES.map((s) => ({ __typename: "WorkflowState", ...s })),
		);
	}
	if (query.includes("query workflowState(")) {
		return {
			workflowState: {
				__typename: "WorkflowState",
				...(STATES.find((s) => s.id === variables.id) ?? STATES[0]),
			},
		};
	}
	if (query.includes("query team(")) {
		// MOCK_LINEAR_CYCLE=<n> gives the team an active cycle, cycle-<n>
		const cycle = process.env.MOCK_LINEAR_CYCLE;
		return {
			team: {
				__typename: "Team",
				...TEAM,
				id: variables.id,
				...(cycle ? { activeCycle: { id: `cycle-${cycle}` } } : {}),
			},
		};
	}
	if (query.includes("query cycle(")) {
		const number = Number(String(variables.id).replace("cycle-", ""));
		return {
			cycle: {
				__typename: "Cycle",
				id: variables.id,
				name: `Cycle ${number}`,
				number,
				startsAt: "2026-11-23T00:00:00.000Z",
				endsAt: "2026-12-07T00:00:00.000Z",
			},
		};
	}
	if (query.includes("query teams(")) {
		return page("teams", [{ __typename: "Team", ...TEAM }]);
	}
	if (query.includes("query users(")) {
		// MOCK_LINEAR_DUPLICATE_USER=Alice adds a second user of that name
		const twin = process.env.MOCK_LINEAR_DUPLICATE_USER;
		const users = twin
			? [
					...USERS,
					{
						id: "u-twin",
						name: twin,
						displayName: `${twin.toLowerCase()}2`,
						email: `${twin.toLowerCase()}2@example.com`,
						active: true,
					},
				]
			: USERS;
		return page(
			"users",
			users.map((u) => ({ __typename: "User", ...u })),
		);
	}
	if (query.includes("query team_members(")) {
		// The team's members, for init: the workspace's own user and USERS
		const members = [
			{
				id: "u1",
				name: "Me",
				displayName: "me",
				email: "me@example.com",
				active: true,
			},
			...USERS,
		];
		return {
			team: {
				members: {
					__typename: "UserConnection",
					pageInfo: { hasNextPage: false, endCursor: null },
					nodes: members.map((u) => ({ __typename: "User", ...u })),
				},
			},
		};
	}
	if (query.includes("query user(")) {
		// The workspaces' own user is u1, me@example.com
		const known = [
			...USERS,
			{
				id: "u1",
				name: "Me",
				displayName: "me",
				email: "me@example.com",
				active: true,
			},
		].find((u) => u.id === variables.id);
		const user = known ?? {
			id: variables.id,
			name: String(variables.id),
			displayName: String(variables.id),
			email: `${variables.id}@example.com`,
			active: true,
		};
		return { user: { __typename: "User", ...user } };
	}
	if (query.includes("query issueLabel(")) {
		const label = (state.labels ?? []).find((l) => l.id === variables.id);
		if (!label) throw new NotFound("Entity not found: IssueLabel");
		return { issueLabel: { __typename: "IssueLabel", ...label } };
	}
	if (query.includes("query issueRelation(")) {
		const relation = (state.relations ?? []).find((r) => r.id === variables.id);
		if (!relation) throw new NotFound("Entity not found: IssueRelation");
		return { issueRelation: { __typename: "IssueRelation", ...relation } };
	}
	if (query.includes("query comment(")) {
		for (const issue of Object.values(state.issues)) {
			const index = issue.commentIds?.indexOf(variables.id ?? "") ?? -1;
			if (index >= 0) {
				return {
					comment: {
						__typename: "Comment",
						id: variables.id,
						body: issue.comments?.[index] ?? "",
						createdAt: "2026-11-01T00:00:00.000Z",
						reactionData: [],
						reactions: [],
					},
				};
			}
		}
		throw new NotFound("Entity not found: Comment");
	}
	if (query.includes("mutation") && query.includes("issueCreate")) {
		const input = variables.input ?? {};
		if (envList("MOCK_LINEAR_FAIL_CREATE").includes(input.title ?? "")) {
			throw new InputError(`Refused to create "${input.title}"`);
		}
		if (idTaken(state, input.id)) {
			throw new Error(`Entity already exists: ${input.id}`);
		}
		checkEstimate(input.estimate);
		const number = state.nextNumber ?? 1;
		state.nextNumber = number + 1;
		const identifier = `${TEAM.key}-${number}`;
		const parent = Object.keys(state.issues).find(
			(key) => uuid(key) === input.parentId,
		);
		state.issues[identifier] = {
			id: input.id ?? `uuid-${identifier}`,
			state: input.stateId ?? "s-todo",
			title: input.title,
			description: input.description ?? undefined,
			priority: input.priority,
			labelIds: input.labelIds,
			assigneeId: input.assigneeId ?? undefined,
			estimate: input.estimate ?? undefined,
			createdAt: input.createdAt,
			parent,
		};
		saveState(state);
		if (
			envList("MOCK_LINEAR_LOSE_CREATE_RESPONSE").includes(input.title ?? "")
		) {
			throw new TypeError("Fetch failed"); // Stored, but no mutation response reached the caller.
		}
		if (envList("MOCK_LINEAR_CRASH_AFTER_CREATE").includes(input.title ?? "")) {
			// The process dies after Linear stored the issue, before any answer
			process.exit(137);
		}
		return {
			issueCreate: {
				__typename: "IssuePayload",
				success: true,
				lastSyncId: 1,
				issue: issueNode(identifier, state.issues[identifier]),
			},
		};
	}
	if (query.includes("mutation") && query.includes("issueLabelCreate")) {
		const input = variables.input ?? {};
		if (envList("MOCK_LINEAR_FAIL_CREATE").includes(input.name ?? "")) {
			throw new InputError(`Refused to create "${input.name}"`);
		}
		if (idTaken(state, input.id)) {
			throw new Error(`Entity already exists: ${input.id}`);
		}
		const lower = (input.name ?? "").toLowerCase();
		if ((state.labels ?? []).some((l) => l.name.toLowerCase() === lower)) {
			throw new InputError(`Duplicate label name: ${input.name}`);
		}
		const label = {
			id: input.id ?? `label-${input.name}`,
			name: input.name ?? "",
			...(input.color ? { color: input.color } : {}),
		};
		state.labels = [...(state.labels ?? []), label];
		saveState(state);
		return {
			issueLabelCreate: {
				__typename: "IssueLabelPayload",
				success: true,
				lastSyncId: 1,
				issueLabel: { __typename: "IssueLabel", ...label },
			},
		};
	}
	if (query.includes("mutation") && query.includes("issueRelationCreate")) {
		const input = variables.input ?? {};
		if (idTaken(state, input.id)) {
			throw new Error(`Entity already exists: ${input.id}`);
		}
		for (const end of [input.issueId, input.relatedIssueId]) {
			if (!findByUuid(state, end)) {
				throw new NotFound(`Entity not found: Issue - ${end}`);
			}
		}
		const relation = {
			id: input.id ?? `relation-${(state.relations ?? []).length}`,
			issueId: input.issueId ?? "",
			relatedIssueId: input.relatedIssueId ?? "",
			type: input.type ?? "related",
		};
		state.relations = [...(state.relations ?? []), relation];
		saveState(state);
		return {
			issueRelationCreate: {
				__typename: "IssueRelationPayload",
				success: true,
				lastSyncId: 1,
				issueRelation: { __typename: "IssueRelation", ...relation },
			},
		};
	}
	const textSearch = query.includes("query searchIssueText(");
	const list =
		query.includes("query issues(") && query.includes("inverseRelations");
	const overflow = query.includes("query listRelations(");
	if (list || textSearch || overflow || query.includes("query syncDetails(")) {
		const needles = (variables.term ?? "").toLowerCase();
		const ids =
			list || textSearch
				? allIssues()
						.filter((node) => {
							const filter = variables.filter;
							if (
								filter?.priority?.in &&
								!filter.priority.in.includes(node.priority)
							)
								return false;
							if (
								filter?.priority?.eq !== undefined &&
								filter.priority.eq !== node.priority
							)
								return false;
							if (
								filter?.state?.name?.in &&
								!filter.state.name.in.includes(
									STATES.find((s) => s.id === node.state.id)?.name ?? "",
								)
							)
								return false;
							const matches = `${node.title}\n${node.description ?? ""}`
								.toLowerCase()
								.includes(needles);
							const teams = variables.filter?.team?.id?.in;
							return (
								(!teams || teams.includes(node.team.id)) &&
								(matches ||
									(!query.includes("includeComments: false") &&
										state.issues[node.identifier].comments?.some((c) =>
											c.toLowerCase().includes(needles),
										)))
							);
						})
						.map((n) => n.id)
				: (variables.ids ?? []);
		const start = Number(variables.after ?? 0);
		const end = start + (variables.first ?? 50);
		const related = (identifier: string) => ({
			identifier,
			state: STATES.find((s) => s.id === state.issues[identifier].state),
		});
		const nested = <T>(items: T[], limit: number) => ({
			nodes: items.slice(0, limit),
			pageInfo: { hasNextPage: items.length > limit },
		});
		const nodes = (list || textSearch ? ids.slice(start, end) : ids).flatMap(
			(id) => {
				const found = findByUuid(state, id);
				if (!found) return [];
				const [key, issue] = found;
				return [
					{
						...issueNode(key, issue),
						dueDate: issue.dueDate,
						children: nested(
							Object.keys(state.issues)
								.filter((k) => state.issues[k].parent === key)
								.map(related),
							overflow ? 250 : 10,
						),
						inverseRelations: nested(
							(state.relations ?? [])
								.filter((r) => r.relatedIssueId === id)
								.flatMap((r) => {
									const source = findByUuid(state, r.issueId);
									return source
										? [{ type: r.type, issue: related(source[0]) }]
										: [];
								}),
							overflow ? 250 : 10,
						),
						state: STATES.find((s) => s.id === issue.state),
						parent: issue.parent ? { identifier: issue.parent } : null,
						assignee:
							issue.assigneeId === "u1"
								? { id: "u1", email: "me@example.com" }
								: USERS.find((u) => u.id === issue.assigneeId),
						labels: nested(
							(state.labels ?? []).filter((l) =>
								issue.labelIds?.includes(l.id),
							),
							overflow ? 250 : list || textSearch ? 20 : 50,
						),
						attachments: { nodes: [] },
						comments: {
							nodes: (issue.comments ?? []).slice(0, 50).map((body, i) => ({
								id: `comment-${i}`,
								body,
								createdAt: "2026-11-01T00:00:00.000Z",
								user: null,
							})),
						},
					},
				];
			},
		);
		if (list || textSearch) {
			return {
				[list ? "issues" : "searchIssues"]: {
					nodes,
					pageInfo: { hasNextPage: end < ids.length, endCursor: String(end) },
				},
			};
		}
		return page("issues", nodes.reverse());
	}
	if (query.includes("query issues(")) {
		const parentId = variables.filter?.parent?.id?.eq;
		return page(
			"issues",
			parentId
				? Object.entries(state.issues)
						.filter(
							([, issue]) => issue.parent && uuid(issue.parent) === parentId,
						)
						.map(([key, issue]) => issueNode(key, issue))
				: allIssues().filter((node) => {
						// Honour the state filter sync sends, as Linear does
						const names = variables.filter?.state?.name?.in;
						const id = (node as { state: { id: string } }).state.id;
						return (
							!names ||
							names.includes(STATES.find((x) => x.id === id)?.name ?? "")
						);
					}),
		);
	}
	if (query.includes("query searchIssues(")) {
		// MOCK_LINEAR_SEARCH_MISS hides tickets from full-text search, as an
		// index that has not caught up does
		const hidden = (process.env.MOCK_LINEAR_SEARCH_MISS ?? "").split(",");
		const nodes = allIssues().filter(
			(node) => !hidden.includes((node as { identifier: string }).identifier),
		);
		return {
			searchIssues: {
				__typename: "IssueSearchPayload",
				totalCount: nodes.length,
				archivePayload: { __typename: "ArchiveResponse", archive: null },
				pageInfo: { hasNextPage: false, endCursor: null },
				nodes,
			},
		};
	}
	if (query.includes("query claimState(")) {
		const found = findByUuid(state, variables.id);
		if (!found) return { issue: null };
		const [key, issue] = found;
		if (envList("MOCK_LINEAR_ASSIGN_BEFORE_WRITE").includes(key))
			issue.assigneeId = "u-alice";
		if (envList("MOCK_LINEAR_MOVE_BEFORE_WRITE").includes(key))
			issue.state = "s-review";
		saveState(state);
		return {
			issue: {
				state: { id: issue.state },
				assignee: issue.assigneeId ? { id: issue.assigneeId } : null,
			},
		};
	}
	if (query.includes("query issue(")) {
		const found = findByUuid(state, variables.id);
		if (found && ++issueReads === 2) {
			if (envList("MOCK_LINEAR_UNASSIGN_SECOND_READ").includes(found[0])) {
				delete found[1].assigneeId;
				saveState(state);
			} else if (envList("MOCK_LINEAR_ASSIGN_SECOND_READ").includes(found[0])) {
				found[1].assigneeId = "u-alice";
				saveState(state);
			}
		}
		if (!found) {
			throw new NotFound(
				`Entity not found: Issue - Unknown mock issue: ${variables.id}`,
			);
		}
		return { issue: issueNode(...found) };
	}
	if (query.includes("query issue_comments(")) {
		// Paged like Linear: 50 by default, `first`/`after` pick the window
		const comments = findByUuid(state, variables.id)?.[1].comments ?? [];
		const start = variables.after ? Number(variables.after) : 0;
		const end = Math.min(comments.length, start + (variables.first ?? 50));
		return {
			issue: {
				comments: {
					__typename: "CommentConnection",
					pageInfo: {
						hasNextPage: end < comments.length,
						endCursor: String(end),
					},
					nodes: comments.slice(start, end).map((body, offset) => ({
						__typename: "Comment",
						id: `comment-${start + offset}`,
						body,
						createdAt: "2026-11-01T00:00:00.000Z",
						reactionData: [],
						reactions: [],
					})),
				},
			},
		};
	}
	if (query.includes("query issueLabels(")) {
		return page(
			"issueLabels",
			(state.labels ?? []).map((l) => ({ __typename: "IssueLabel", ...l })),
		);
	}
	if (query.includes("mutation") && query.includes("issueUpdate")) {
		const found = findByUuid(state, variables.id);
		if (!found) throw new Error(`Unknown mock issue: ${variables.id}`);
		const [identifier, issue] = found;
		// MOCK_LINEAR_FAIL_UPDATE names tickets whose status update is refused.
		const refused = (process.env.MOCK_LINEAR_FAIL_UPDATE ?? "")
			.split(",")
			.includes(identifier);
		// MOCK_LINEAR_LOSE_UPDATE names tickets whose status update answers
		// success while the state stays (an automation moved it straight back)
		const lost = (process.env.MOCK_LINEAR_LOSE_UPDATE ?? "")
			.split(",")
			.includes(identifier);
		const input = variables.input ?? {};
		checkEstimate(input.estimate);
		if (!refused) {
			if (input.stateId && !lost) issue.state = input.stateId;
			if (input.parentId !== undefined) {
				issue.parent =
					input.parentId === null
						? undefined
						: Object.keys(state.issues).find(
								(key) => uuid(key) === input.parentId,
							);
			}
			// Any other field the update names, null clearing it
			for (const field of [
				"title",
				"description",
				"priority",
				"labelIds",
				"assigneeId",
				"estimate",
			] as const) {
				if (
					field === "assigneeId" &&
					envList("MOCK_LINEAR_LOSE_ASSIGNEE").includes(identifier)
				)
					continue;
				if (field in input) {
					(issue as unknown as Record<string, unknown>)[field] =
						input[field] ?? undefined;
				}
			}
			if (envList("MOCK_LINEAR_ASSIGN_AFTER_WRITE").includes(identifier))
				issue.assigneeId = "u-alice";
			saveState(state);
		}
		return {
			issueUpdate: {
				__typename: "IssuePayload",
				success: !refused,
				issue: issueNode(identifier, issue),
			},
		};
	}
	if (query.includes("mutation") && query.includes("commentCreate")) {
		const found = findByUuid(state, variables.input?.issueId);
		if (!found) {
			throw new Error(`Unknown mock issue: ${variables.input?.issueId}`);
		}
		if (idTaken(state, variables.input?.id)) {
			throw new Error(`Entity already exists: ${variables.input?.id}`);
		}
		// MOCK_LINEAR_REFUSE_COMMENT names tickets whose comment create
		// answers success=false and stores nothing
		if (envList("MOCK_LINEAR_REFUSE_COMMENT").includes(found[0])) {
			return {
				commentCreate: {
					__typename: "CommentPayload",
					success: false,
					lastSyncId: 1,
					comment: null,
				},
			};
		}
		found[1].comments = [
			...(found[1].comments ?? []),
			variables.input?.body ?? "",
		];
		const commentId =
			variables.input?.id ?? `comment-${found[1].comments.length - 1}`;
		if (variables.input?.id || found[1].commentIds) {
			// Pad ids of comments seeded without one
			const ids = found[1].commentIds ?? [];
			while (ids.length < found[1].comments.length - 1) {
				ids.push(`comment-${ids.length}`);
			}
			ids.push(commentId);
			found[1].commentIds = ids;
		}
		saveState(state);
		return {
			commentCreate: {
				__typename: "CommentPayload",
				success: true,
				lastSyncId: 1,
				comment: { id: commentId },
			},
		};
	}
	if (query.includes("query issue_labels(")) {
		// The labels the issue carries, by labelIds
		const ids = findByUuid(state, variables.id)?.[1].labelIds ?? [];
		return {
			issue: page(
				"labels",
				(state.labels ?? [])
					.filter((l) => ids.includes(l.id))
					.map((l) => ({ __typename: "IssueLabel", ...l })),
			),
		};
	}
	if (query.includes("query issue_attachments(")) {
		const all = findByUuid(state, variables.id)?.[1].attachments ?? [];
		const start = Number(variables.after ?? 0),
			end = Math.min(start + (variables.first ?? 50), all.length);
		return {
			issue: {
				attachments: {
					__typename: "AttachmentConnection",
					pageInfo: { hasNextPage: end < all.length, endCursor: String(end) },
					nodes: all
						.slice(start, end)
						.map((a) => ({ __typename: "Attachment", ...a })),
				},
			},
		};
	}
	// Other empty relation connections, e.g. `issue_children(`.
	const relation = /query issue_(\w+)\(/.exec(query)?.[1];
	if (relation) return { issue: page(relation, []) };
	throw new Error(`Unmocked Linear query: ${query.slice(0, 80)}`);
}

/** MOCK_LINEAR_DELAY="teams=1500,...": hold these operations that many ms. */
function delayFor(name: string | undefined): number {
	for (const item of envList("MOCK_LINEAR_DELAY")) {
		const [op, ms] = item.split("=");
		if (op === name) return Number(ms);
	}
	return 0;
}

/**
 * MOCK_LINEAR_HOLD="<operation>=<file>": the first request of that operation
 * writes <file>.held and waits until <file> exists. A test pauses a run at a
 * known step this way, without guessing how long the run takes to get there.
 */
const held = new Set<string>();
async function holdFor(name: string | undefined): Promise<void> {
	for (const item of envList("MOCK_LINEAR_HOLD")) {
		const [op, file] = item.split("=");
		if (op !== name || !file || held.has(op)) continue;
		held.add(op);
		writeFileSync(`${file}.held`, "");
		while (!existsSync(file)) {
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
	}
}

let down = false;

globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
	const body = JSON.parse(String(init?.body));
	const name = /(?:query|mutation)\s+(\w+)/.exec(body.query)?.[1];
	if (down)
		throw Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
	await holdFor(name);
	const delay = delayFor(name);
	if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
	if (process.env.MOCK_LINEAR_LOG) {
		appendFileSync(
			process.env.MOCK_LINEAR_LOG,
			`${JSON.stringify({ name, variables: body.variables })}\n`,
		);
	}
	// MOCK_LINEAR_HTTP_FAIL="<operation>[@<identifier>]:<status>,...": answer
	// that operation (for that ticket only, with @) with an HTTP failure
	for (const item of envList("MOCK_LINEAR_HTTP_FAIL")) {
		const [target, status] = item.split(":");
		const [op, ticket] = (target ?? "").split("@");
		if (op !== name) continue;
		const ids = [body.variables?.id, body.variables?.input?.issueId];
		if (ticket && !ids.includes(uuid(ticket))) continue;
		return new Response(
			JSON.stringify({ errors: [{ message: "Mock HTTP failure" }] }),
			{
				status: Number(status),
				headers: { "Content-Type": "application/json" },
			},
		);
	}
	let payload: unknown;
	try {
		// MOCK_LINEAR_FAIL_QUERY names operations answered with an error
		if (envList("MOCK_LINEAR_FAIL_QUERY").includes(name ?? "")) {
			throw new InputError(`Refused by the fake: ${name}`);
		}
		payload = { data: respond(String(body.query), body.variables) };
	} catch (error) {
		if (!(error instanceof InputError)) throw error;
		payload = {
			data: null,
			errors: [
				{
					message: error.message,
					extensions: { type: "invalid input", code: "INPUT_ERROR" },
				},
			],
		};
	}
	// MOCK_LINEAR_DOWN_AFTER="<operation>": Linear takes it, then is gone
	if (name && name === process.env.MOCK_LINEAR_DOWN_AFTER) down = true;
	return new Response(JSON.stringify(payload), {
		status: 200,
		headers: { "Content-Type": "application/json" },
	});
}) as typeof fetch;
