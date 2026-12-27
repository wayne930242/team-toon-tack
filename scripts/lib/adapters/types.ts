/**
 * Adapter types for multi-source task management
 * Supports Linear, Trello, and future integrations
 */

import type { ErrorCode } from "../machine/index.js";
import type { ForgeClaimIssue } from "./forge/claim.js";

export type TaskSourceType =
	| "linear"
	| "trello"
	| "local"
	| "github"
	| "gitlab";

// ============================================
// Source-agnostic data types
// ============================================

/**
 * Unified team/board concept
 * Linear: Team, Trello: Board
 */
export interface SourceTeam {
	id: string;
	name: string;
	icon?: string;
}

/**
 * Unified user/member concept
 */
export interface SourceUser {
	id: string;
	email?: string;
	/** A forge login */
	login?: string;
	displayName: string;
	avatarUrl?: string;
}

/**
 * Unified status concept
 * Linear: Workflow State, Trello: List
 */
export interface SourceStatus {
	id: string;
	name: string;
	type?: string; // Linear has type (unstarted/started/completed), Trello doesn't
	position?: number; // For ordering
}

/**
 * Unified label concept
 */
export interface SourceLabel {
	id: string;
	name: string;
	color?: string;
}

/**
 * Unified cycle/sprint concept
 * Linear: Cycle, Trello: (optional, can use due date range)
 */
export interface SourceCycle {
	id: string;
	name: string;
	startDate?: string;
	endDate?: string;
}

/**
 * Unified attachment concept
 */
export interface SourceAttachment {
	id: string;
	title: string;
	url: string;
	sourceType?: string;
}

/**
 * Unified comment concept
 */
export interface SourceComment {
	id: string;
	body: string;
	createdAt: string;
	user?: string;
	/**
	 * The source's id of the author, where `user` is a display name: a
	 * configured user with this id is the author (Linear, Trello, the local
	 * board). Forges leave it out: their `user` is the login itself
	 */
	authorId?: string;
	/** Posted through the GitHub App whose installation token ttt runs as */
	viaApp?: boolean;
}

/**
 * A link between two issues. `blocked_by` is the other side of `blocks`.
 */
export type SourceRelationType = "blocks" | "blocked_by" | "related";

export interface SourceRelation {
	type: SourceRelationType;
	/** Display ID of the other issue */
	issueId: string;
}

/**
 * Where a forge ticket lives: GitHub or GitLab, the host, the repo or
 * project path, and the issue's number there (GitLab: its IID).
 */
export interface TicketRef {
	provider: "github" | "gitlab";
	host: string;
	project: string;
	number: number;
}

/** Scheduling fields a source can supply with a ticket list. */
export interface ListFields {
	createdAt?: string;
	dueDate?: string;
	children?: { id: string; status: string; statusType: string }[];
	/** Display ids of open tickets blocking this one. */
	blockers?: string[];
}

/**
 * Unified issue/card concept
 */
export interface SourceIssue extends ListFields {
	id: string; // External display ID (e.g., MP-123, card shortLink)
	sourceId: string; // Internal UUID
	title: string;
	description?: string;
	status: string; // Status name
	statusId: string; // Status ID (for updates)
	/**
	 * The status's kind where the source has one (Linear's state type, a
	 * forge's derived status): backlog, unstarted, started, completed,
	 * canceled
	 */
	statusType?: string;
	/** Its team's id, where a workspace can reach tickets of several (Linear) */
	teamId?: string;
	/** A Trello card's board id */
	boardId?: string;
	assigneeId?: string;
	assigneeEmail?: string;
	/** Trello does not expose member emails; the store compares these ids. */
	trelloMemberIds?: string[];
	/**
	 * Everyone the source assigns the ticket to, by owner identity (the
	 * registry's `ownerIdentity`: an email, or a forge login)
	 */
	assignees: string[];
	/** A forge ticket's place at its host */
	ref?: TicketRef;
	/** The number names a pull or merge request, not an issue */
	isPullRequest?: boolean;
	priority: number; // Normalized to 0-4 (0=none, 1=urgent, 2=high, 3=medium, 4=low)
	labels: string[];
	url?: string;
	parentIssueId?: string;
	branchName?: string;
	attachments?: SourceAttachment[];
	comments?: SourceComment[];
	/** Estimate points, where the source has them */
	estimate?: number;
	/** Filled by sources that return relations with the issue */
	relations?: SourceRelation[];
	/**
	 * The link token sb and the work store name it by: `item:<uid>` for a
	 * local-board record, `ticket:<id>` for a remote ticket
	 */
	link?: string;
}

/**
 * What a source's own claim write (`claimIssue`) did. `claimed`: the
 * re-read shows the claim and no other new claimer; `reclaimed`: it was
 * already this user's, nothing was written; `contested`: another claimer
 * appeared, this user's part was taken back; `refused`: nothing is
 * claimed, for `reason`.
 */
/** A pull or merge request: open, its head branch, and whether that branch is in this repo (not a fork). */
export interface PullRequestState {
	open: boolean;
	branch: string;
	sameRepo: boolean;
}

/**
 * A write's result: `errorCode` says what a failure means in the exit-code
 * table (a missing one is a refusal).
 */
export type SourceWrite = {
	success: boolean;
	error?: string;
	errorCode?: ErrorCode;
	/** The status the write left the ticket in, where the source says (a cancel) */
	status?: string;
};

/** `created` marks an acknowledged issue whose follow-up step failed. */
export type CreateIssueResult = SourceWrite & {
	issue?: SourceIssue;
	created?: true;
};

export type ClaimOutcome =
	| { kind: "claimed"; assignees: string[] }
	| { kind: "reclaimed"; assignees: string[] }
	| { kind: "contested"; by: string }
	| { kind: "refused"; reason: string; errorCode?: ErrorCode };

/** Why a source with its own claim write (claimIssue) cannot claim without a user. */
export const NO_CLAIMER =
	"no current user to claim it for: set current_user in local.toon";

/**
 * What a user typed as a ticket, read by the source: the ticket id ttt
 * keeps it under, or why the input names no ticket of this workspace.
 */
export type TicketInput =
	| { ok: true; id: string }
	| { ok: false; reason: string };

// ============================================
// Adapter interface
// ============================================

/**
 * Who created an issue. `emails` matches exactly (OR logic); `match` is a
 * case-insensitive substring over the creator's name, display name and email.
 */
export interface CreatorFilter {
	emails?: string[];
	match?: string;
}

export type AssigneeScope =
	| { kind: "user"; emails: string[] }
	| { kind: "unassigned" }
	| { kind: "match"; needle: string }
	| { kind: "any" };

interface ListOptions {
	priorities?: number[];
	creator?: CreatorFilter;
	limit?: number; // Max number of issues to return
	/** A limit cut the list, or a source limit its nested fields, short. */
	onTruncated?: (reason: string) => void;
}

export interface IssueTextSearch extends ListOptions {
	term: string;
	teamIds: string[];
	assignee: AssigneeScope;
	/** Parts of label names; a ticket needs all of them */
	labels?: string[];
	statuses?: string[];
}

/**
 * Options for fetching issues
 */
export interface GetIssuesOptions extends ListOptions {
	teamId: string;
	cycleId?: string; // Omit to search outside any cycle scope
	statusNames?: string[]; // Filter by status names
	labelNames?: string[]; // Filter by labels (OR logic)
	/**
	 * Labels a ticket needs one of from every group. Only the sources that
	 * take `limit` (textSearch) read it; the others answer their whole board
	 */
	labelGroups?: string[][];
	assigneeEmails?: string[]; // Filter by assignee (OR logic)
	assignee?: AssigneeScope; // Includes substring and unassigned searches
	excludeLabels?: string[]; // Exclude issues with these labels
	/** Text in the title or description; only forges read it (textSearch) */
	text?: string;
}

/**
 * Options for creating a new issue
 */
export interface CreateIssueOptions {
	teamId: string;
	title: string;
	description?: string;
	assigneeId?: string;
	priority?: number; // 0-4
	labelIds?: string[];
	statusId?: string;
	parentIssueId?: string; // Linear UUID of parent
	cycleId?: string;
	estimate?: number; // Estimate points; not every source has them
}

/**
 * Fields that can be updated on an existing issue
 */
export interface UpdateIssueFields {
	title?: string;
	description?: string;
	assigneeId?: string;
	priority?: number;
	labelIds?: string[];
	statusId?: string;
	parentIssueId?: string | null; // null to unlink
	estimate?: number; // Estimate points; not every source has them
}

/**
 * Result of initialization data fetch
 */
export interface InitData {
	teams: SourceTeam[];
	users: SourceUser[];
	statuses: SourceStatus[];
	labels: SourceLabel[];
	currentCycle?: SourceCycle;
}

/**
 * Main adapter interface for task sources
 */
export interface TaskSourceAdapter {
	readonly type: TaskSourceType;

	/**
	 * Prove the connection and credentials work: resolves, or throws the
	 * error that refused them (its status says why: 401, 403, 5xx, ...).
	 */
	validateConnection(): Promise<void>;

	/**
	 * Get all teams/boards accessible to the user
	 */
	getTeams(): Promise<SourceTeam[]>;

	/**
	 * Get users/members for a specific team/board
	 */
	getUsers(teamId: string): Promise<SourceUser[]>;

	/**
	 * Get workflow states/lists for a specific team/board
	 */
	getStatuses(teamId: string): Promise<SourceStatus[]>;

	/**
	 * Get labels for a specific team/board
	 */
	getLabels(teamId: string): Promise<SourceLabel[]>;

	/**
	 * Get the current active cycle (if applicable)
	 * Returns null for sources without cycle concept
	 */
	getCurrentCycle(teamId: string): Promise<SourceCycle | null>;

	/**
	 * Get issues/cards based on filter options
	 */
	getIssues(options: GetIssuesOptions): Promise<SourceIssue[]>;

	/**
	 * Get a single issue/card by ID
	 */
	getIssue(issueId: string): Promise<SourceIssue | null>;

	/**
	 * Search for an issue by identifier (e.g., MP-123, card shortLink)
	 */
	searchIssue(identifier: string): Promise<SourceIssue | null>;

	/**
	 * Update issue status (move to different workflow state/list)
	 */
	updateIssueStatus(sourceId: string, statusId: string): Promise<SourceWrite>;

	/** Read just the fields a combined move can overwrite, in one request. */
	readClaimState?(
		sourceId: string,
	): Promise<{ statusId: string; assigneeIds: string[] }>;

	/** Set status and the complete assignee list together, including an empty list on release. */
	moveWithAssignees?(
		sourceId: string,
		statusId: string,
		assigneeIds: string[],
	): Promise<SourceWrite>;

	/**
	 * Why the source keeps this ticket from being completed: someone
	 * canceled it. Undefined when it may complete. Absent where the status
	 * write itself refuses (the forges) or nothing is canceled (Trello).
	 */
	refuseCompletion?(sourceId: string): Promise<string | undefined>;

	/**
	 * Why the source would not post `body` as it is written (GitLab runs a
	 * quick action). For a caller that writes something else first; the
	 * writes refuse it themselves. Absent where every text is only text.
	 */
	refuseText?(body: string): string | undefined;

	/**
	 * Add a comment to an issue
	 */
	addComment(sourceId: string, body: string): Promise<SourceWrite>;

	/**
	 * Create a new issue/card
	 */
	createIssue(options: CreateIssueOptions): Promise<CreateIssueResult>;

	/**
	 * Update issue fields (title, description, assignee, priority, labels, etc.)
	 */
	updateIssue(
		sourceId: string,
		fields: UpdateIssueFields,
	): Promise<SourceWrite>;

	/**
	 * Cancel/archive an issue
	 */
	cancelIssue(sourceId: string): Promise<SourceWrite>;

	/**
	 * Get all initialization data in a single call (optimization)
	 */
	getInitData(teamId?: string): Promise<InitData>;

	/**
	 * Link two issues (`sourceId` blocks / is blocked by / relates to
	 * `relatedSourceId`). Absent on sources without relations.
	 */
	addRelation?(
		sourceId: string,
		type: SourceRelationType,
		relatedSourceId: string,
	): Promise<SourceWrite>;

	/**
	 * Claim the ticket for `me` (an owner identity) where a status write
	 * alone cannot prove the claim: a forge adds the in-progress label and
	 * the assignee, then re-reads (forge/claim.ts). Sources without it move
	 * the ticket with updateIssueStatus.
	 */
	claimIssue?(
		issue: Pick<SourceIssue, "id" | "sourceId">,
		me: string,
	): Promise<ClaimOutcome>;

	/**
	 * The label and assignee reads and writes of one issue, as the claim
	 * protocol makes them, with the in-progress label as the repo spells it:
	 * what `ttt handoff --release` takes back. Absent where claims are not
	 * label and assignee writes.
	 */
	claimTargetOf?(
		sourceId: string,
		me: string,
	): Promise<{ issue: ForgeClaimIssue; label: string }>;

	/**
	 * A pull or merge request by number: open, and its head branch. Null
	 * when there is none. Absent on sources without them.
	 */
	pullRequestOf?(number: number): Promise<PullRequestState | null>;

	/**
	 * The description of a pull or merge request, where `ttt order export
	 * --to-pr` keeps a work order; null when there is none. Absent on
	 * sources without them.
	 */
	readPullBody?(number: number): Promise<string | null>;

	/** Replace a pull or merge request's description with `body`. */
	writePullBody?(number: number, body: string): Promise<void>;

	/** False when the source has no estimate field (create/edit --estimate). */
	readonly supportsEstimate: boolean;
}

// ============================================
// Priority mapping helpers
// ============================================

/**
 * Standard priority values (matching Linear's convention)
 * 0 = none, 1 = urgent, 2 = high, 3 = medium, 4 = low
 */
export const STANDARD_PRIORITIES = {
	none: 0,
	urgent: 1,
	high: 2,
	medium: 3,
	low: 4,
} as const;

/**
 * Priority label patterns for Trello
 * Used to detect priority from card labels
 */
export const PRIORITY_LABEL_PATTERNS = {
	urgent: /^(urgent|critical|p0|p1)$/i,
	high: /^(high|important|p2)$/i,
	medium: /^(medium|normal|p3)$/i,
	low: /^(low|minor|p4)$/i,
} as const;

/**
 * Detect priority from label names
 */
export function detectPriorityFromLabels(labels: string[]): number {
	for (const label of labels) {
		if (PRIORITY_LABEL_PATTERNS.urgent.test(label))
			return STANDARD_PRIORITIES.urgent;
		if (PRIORITY_LABEL_PATTERNS.high.test(label))
			return STANDARD_PRIORITIES.high;
		if (PRIORITY_LABEL_PATTERNS.medium.test(label))
			return STANDARD_PRIORITIES.medium;
		if (PRIORITY_LABEL_PATTERNS.low.test(label)) return STANDARD_PRIORITIES.low;
	}
	return STANDARD_PRIORITIES.none;
}
