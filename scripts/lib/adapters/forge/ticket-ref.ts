/**
 * What a typed forge ticket names. A forge ticket's id is `<KEY>-<number>`
 * (SKALD-42): `#42` starts a comment in bash and is a glob under zsh's
 * extended_glob, while KEY-n fits every place a ticket id goes. Every input
 * form resolves here, and every refusal is made here: another repo or host,
 * pull or merge requests, and GitLab's incidents and work items.
 */
import type { TicketInput } from "../types.js";

/** The one repo a forge workspace takes tickets from. */
export interface ForgeRepo {
	provider: "github" | "gitlab" | "forgejo";
	host: string;
	/** owner/name (GitHub) or the project path (GitLab) */
	project: string;
	/** The display key, e.g. SKALD */
	key: string;
}

/** The default key: the repo name upper-cased, non-alphanumerics removed. */
export function defaultForgeKey(project: string): string {
	const name = project.split("/").pop() ?? project;
	return name.toUpperCase().replace(/[^A-Z0-9]/g, "") || "ISSUE";
}

/** Any form a forge ticket may be typed in, for commands that detect an id. */
export const FORGE_TICKET_INPUT =
	/^(?:#?\d+|!\d+|[A-Za-z0-9]+-\d+|[\w.-]+(?:\/[\w.-]+)+#\d+|https?:\/\/\S+)$/;

/** Why a pull or merge request is not a ticket. */
function pullRequest(repo: ForgeRepo): string {
	return repo.provider === "gitlab"
		? "is a merge request; ttt tickets are issues"
		: "is a pull request; ttt tickets are issues";
}

/** Why a GitLab item other than a plain issue is not a ticket. */
export function notPlainIssue(kind: string): string {
	const what =
		kind === "work_items" || kind === "task" ? "a work item" : `an ${kind}`;
	return `is ${what}; ttt tickets are plain issues`;
}

function only(repo: ForgeRepo): string {
	return `${repo.key} workspaces take ${repo.project} on ${repo.host} only`;
}

function ticket(repo: ForgeRepo, number: string): TicketInput {
	return { ok: true, id: `${repo.key}-${Number(number)}` };
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** An issue, pull request, or merge request URL at some host. */
function parseUrl(input: string, repo: ForgeRepo): TicketInput | null {
	let url: URL;
	try {
		url = new URL(input);
	} catch {
		return null;
	}
	const path = url.pathname.replace(/\/+$/, "");
	const match =
		/^\/(.+?)(?:\/-)?\/(issues\/incident|issues|pull|pulls|merge_requests|work_items)\/(\d+)$/.exec(
			path,
		);
	if (!match) {
		return {
			ok: false,
			reason: `${input} is not an issue URL: ${only(repo)}`,
		};
	}
	const [, project, kind, number] = match;
	if (!same(url.host, repo.host) || !same(project, repo.project)) {
		return { ok: false, reason: `${input} is not here: ${only(repo)}` };
	}
	if (kind === "issues/incident") {
		return { ok: false, reason: `${input} ${notPlainIssue("incident")}` };
	}
	if (kind === "work_items") {
		return { ok: false, reason: `${input} ${notPlainIssue(kind)}` };
	}
	if (kind !== "issues") {
		return { ok: false, reason: `${input} ${pullRequest(repo)}` };
	}
	return ticket(repo, number);
}

/**
 * The ticket id `input` names in the workspace of `repo`, or why it names
 * none there.
 */
export function parseForgeTicket(input: string, repo: ForgeRepo): TicketInput {
	const text = input.trim();
	let match = /^#?(\d+)$/.exec(text);
	if (match) return ticket(repo, match[1]);
	if (/^!\d+$/.test(text)) {
		return { ok: false, reason: `${text} ${pullRequest(repo)}` };
	}
	match = /^([A-Za-z0-9]+)-(\d+)$/.exec(text);
	if (match) {
		if (same(match[1], repo.key)) return ticket(repo, match[2]);
		return {
			ok: false,
			reason: `${text} is not a ${repo.key} ticket: ${only(repo)}`,
		};
	}
	match = /^([\w.-]+(?:\/[\w.-]+)+)#(\d+)$/.exec(text);
	if (match) {
		if (same(match[1], repo.project)) return ticket(repo, match[2]);
		return { ok: false, reason: `${text} is in another repo: ${only(repo)}` };
	}
	const url = /^https?:\/\//i.test(text) ? parseUrl(text, repo) : null;
	if (url) return url;
	return {
		ok: false,
		reason: `"${text}" is not a ticket id: use 42, '#42', ${repo.key}-42, ${repo.project}#42, or the issue URL`,
	};
}

/** The issue number of a ticket id `parseForgeTicket` produced. */
export function issueNumberOf(id: string): number | undefined {
	const match = /-(\d+)$/.exec(id) ?? /^(\d+)$/.exec(id);
	return match ? Number(match[1]) : undefined;
}
