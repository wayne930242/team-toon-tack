/** What the GitLab REST API (v4) answers, as far as the adapter reads it. */
import {
	expectOk,
	ForgeHttpError,
	type ForgeResponse,
} from "./forge/transport.js";

export interface GlUser {
	id: number;
	username: string;
	name?: string;
}

export interface GlIssue {
	/** The issue's global id; tickets and paths use the IID */
	id: number;
	iid: number;
	title: string;
	description?: string | null;
	/** opened or closed */
	state: string;
	labels: string[];
	assignees?: GlUser[] | null;
	assignee?: GlUser | null;
	web_url: string;
	/** issue, incident, test_case, task */
	issue_type?: string;
	/** When the issue was opened */
	created_at?: string;
	due_date?: string | null;
}

export interface GlNote {
	id: number;
	body?: string | null;
	created_at: string;
	author?: GlUser | null;
	/** GitLab's own notes ("added ~label"): not comments */
	system?: boolean;
}

export interface GlProject {
	id: number;
	path_with_namespace: string;
	namespace?: { id: number; full_path?: string; kind?: string };
}

/** The usernames an issue is assigned to. */
export function assigneeLogins(issue: GlIssue): string[] {
	const assignees = issue.assignees ?? (issue.assignee ? [issue.assignee] : []);
	return assignees.map((a) => a.username);
}

/**
 * The body of a GitLab answer outside 2xx throws, naming what was asked. A
 * 403 for a token without the api scope says so: reads work with read_api,
 * writes do not.
 */
export function gitlabOk(response: ForgeResponse, what: string): unknown {
	const body = response.body as { error?: unknown; scope?: unknown } | null;
	if (response.status === 403 && body?.error === "insufficient_scope") {
		throw new ForgeHttpError(
			403,
			`GitLab refused ${what}: the token lacks the ${typeof body.scope === "string" ? body.scope : "api"} scope. Log in again with a token that has it ('glab auth login'), or set one in the environment.`,
		);
	}
	return expectOk(response, what, "GitLab");
}
