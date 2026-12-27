/** What the GitHub REST API answers, as far as the adapter reads it. */

export interface GhUser {
	id: number;
	login: string;
}

export interface GhLabel {
	id: number;
	name: string;
	color?: string;
}

export interface GhIssue {
	/** The issue's global id (sub-issue links take it), not its number */
	id: number;
	number: number;
	title: string;
	body?: string | null;
	state: string;
	state_reason?: string | null;
	html_url: string;
	labels: (GhLabel | string)[];
	assignees?: GhUser[] | null;
	assignee?: GhUser | null;
	pull_request?: unknown;
	/** When the issue was opened */
	created_at?: string;
}

/** One page of `GET /search/issues`. */
export interface GhSearchPage {
	total_count: number;
	/** GitHub stopped the search before it read every issue */
	incomplete_results?: boolean;
	items: GhIssue[];
}

export interface GhComment {
	id: number;
	body?: string | null;
	created_at: string;
	user?: GhUser | null;
	/** The GitHub App a comment was posted through */
	performed_via_github_app?: { slug?: string } | null;
}

export const labelName = (label: GhLabel | string) =>
	typeof label === "string" ? label : label.name;

/** The logins an issue is assigned to. */
export function assigneeLogins(issue: GhIssue): string[] {
	const assignees = issue.assignees ?? (issue.assignee ? [issue.assignee] : []);
	return assignees.map((a) => a.login);
}
