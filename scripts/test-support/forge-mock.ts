/**
 * A fake GitHub REST API over a JSON state file, for the GitHub adapter's
 * tests and the fake `gh` (test-support/bin/gh). Nothing here reaches a
 * real forge. Each request is appended to MOCK_FORGE_LOG as one JSON line
 * `{ method, path, body }`; a write changes the state file as GitHub would.
 *
 * MOCK_FORGE_STATE names the state file (see ForgeState). Failure
 * switches: MOCK_FORGE_FAIL_ISSUE="<number>:<status>,..." answers reads of
 * those issues (and their comments) with that status; MOCK_FORGE_FAIL_ALL
 * answers every request with that status; MOCK_FORGE_FAIL_REPO answers the
 * repo read with that status; MOCK_FORGE_FAIL_WRITE="<route>:<status>,..."
 * answers writes of a route (create, issue, labels, unlabel, assignees,
 * unassign, comments, sub_issues) with that status and changes nothing;
 * MOCK_FORGE_CONTEST="<number>:<login>" adds that login as an assignee of
 * the issue right after the first label or assignee write to it, as a
 * second claimer would; MOCK_FORGE_UNLABEL="<number>" takes every label
 * off the issue right after an assignee write to it, as someone at GitHub
 * would; MOCK_FORGE_NO_SUB_ISSUES=1 answers the sub-issue
 * endpoints with 404. As on GitHub, an assignee the repo cannot assign
 * (outside `assignable`) is dropped silently, and adding a label the repo
 * lacks creates it.
 * It has no side effects; forge-preload.ts is what a CLI run preloads.
 */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";

export interface ForgeIssueSeed {
	title?: string;
	body?: string;
	/** Default open */
	state?: "open" | "closed";
	state_reason?: "completed" | "not_planned" | "duplicate" | "reopened";
	labels?: string[];
	assignees?: string[];
	/** Comment bodies, or a count of generated ones */
	comments?: string[] | number;
	/** The number is a pull request */
	pull?: boolean;
	/** The parent issue's number (sub-issues) */
	parent?: number;
	/** MOCK_FORGE_CONTEST already fired on this issue */
	contested?: boolean;
}

export interface ForgeState {
	/** owner/name */
	repo: string;
	/** The logged-in user */
	login: string;
	/** Assignable users' logins (default: the login) */
	assignable?: string[];
	/** Label names of the repo */
	labels?: string[];
	/** Issues and pull requests by number */
	issues: Record<string, ForgeIssueSeed>;
}

export interface ForgeAnswer {
	status: number;
	body: unknown;
}

const HOST = "github.com";
let ids = 0;
const userOf = (login: string) => ({
	login,
	id: [...login].reduce((sum, c) => sum * 31 + c.charCodeAt(0), 7) % 1e7,
});

function commentsOf(seed: ForgeIssueSeed): string[] {
	if (typeof seed.comments === "number") {
		return Array.from({ length: seed.comments }, (_, i) => `comment ${i + 1}`);
	}
	return seed.comments ?? [];
}

function labelNode(state: ForgeState, name: string) {
	const index = (state.labels ?? []).findIndex(
		(l) => l.toLowerCase() === name.toLowerCase(),
	);
	return { id: 500 + Math.max(index, 0), name, color: "ededed" };
}

function issueNode(state: ForgeState, number: string, seed: ForgeIssueSeed) {
	const kind = seed.pull ? "pull" : "issues";
	return {
		id: 1000 + Number(number),
		number: Number(number),
		title: seed.title ?? `Issue ${number}`,
		body: seed.body ?? null,
		state: seed.state ?? "open",
		state_reason: seed.state_reason ?? null,
		html_url: `https://${HOST}/${state.repo}/${kind}/${number}`,
		labels: (seed.labels ?? []).map((name) => labelNode(state, name)),
		assignees: (seed.assignees ?? []).map(userOf),
		assignee: seed.assignees?.[0] ? userOf(seed.assignees[0]) : null,
		...(seed.pull ? { pull_request: { url: "pr" } } : {}),
	};
}

function page<T>(items: T[], query: URLSearchParams): T[] {
	const size = Number(query.get("per_page") ?? 30);
	const n = Number(query.get("page") ?? 1);
	return items.slice((n - 1) * size, n * size);
}

function failures(name: string): Map<string, number> {
	return new Map(
		(process.env[name] ?? "")
			.split(",")
			.filter(Boolean)
			.map((entry) => {
				const at = entry.lastIndexOf(":");
				return [entry.slice(0, at), Number(entry.slice(at + 1))] as [
					string,
					number,
				];
			}),
	);
}

const notFound = { message: "Not Found" };
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The second claimer of MOCK_FORGE_CONTEST, once per issue. */
function contest(number: string, seed: ForgeIssueSeed): void {
	const [target, login] = (process.env.MOCK_FORGE_CONTEST ?? "").split(":");
	if (target !== number || !login || seed.contested) return;
	seed.contested = true;
	const assignees = seed.assignees ?? [];
	if (!assignees.some((a) => same(a, login)))
		seed.assignees = [...assignees, login];
}

interface WriteBody {
	title?: string;
	body?: string;
	state?: "open" | "closed";
	state_reason?: ForgeIssueSeed["state_reason"] | null;
	labels?: string[];
	assignees?: string[];
	sub_issue_id?: number;
}

/** Labels added to an issue; one the repo lacks is created, as GitHub does. */
function addLabels(state: ForgeState, seed: ForgeIssueSeed, names: string[]) {
	for (const name of names) {
		if (!(state.labels ?? []).some((l) => same(l, name))) {
			state.labels = [...(state.labels ?? []), name];
		}
		const labels = seed.labels ?? [];
		if (!labels.some((l) => same(l, name))) seed.labels = [...labels, name];
	}
}

/** Only the repo's assignable users are kept; others are dropped silently. */
function assignableOf(state: ForgeState, logins: string[]): string[] {
	const assignable = state.assignable ?? [state.login];
	return logins.filter((login) => assignable.some((a) => same(a, login)));
}

function issueWrite(
	state: ForgeState,
	method: string,
	number: string,
	route: string,
	body: WriteBody,
): ForgeAnswer {
	const seed = state.issues[number];
	if (!seed) return { status: 404, body: notFound };
	if (route === "" && method === "PATCH") {
		if (body.title !== undefined) seed.title = body.title;
		if (body.body !== undefined) seed.body = body.body;
		if (body.labels !== undefined) {
			seed.labels = [];
			addLabels(state, seed, body.labels);
		}
		if (body.assignees !== undefined) {
			seed.assignees = assignableOf(state, body.assignees);
		}
		if (body.state !== undefined) {
			seed.state = body.state;
			seed.state_reason =
				body.state === "closed"
					? (body.state_reason ?? "completed")
					: body.state_reason === null
						? undefined
						: "reopened";
		}
		return { status: 200, body: issueNode(state, number, seed) };
	}
	if (route === "/labels" && method === "POST") {
		addLabels(state, seed, body.labels ?? []);
		contest(number, seed);
		const labels = (seed.labels ?? []).map((n) => labelNode(state, n));
		return { status: 200, body: labels };
	}
	const unlabel = /^\/labels\/(.+)$/.exec(route);
	if (unlabel && method === "DELETE") {
		const name = decodeURIComponent(unlabel[1]);
		if (!(seed.labels ?? []).some((l) => same(l, name))) {
			return { status: 404, body: { message: "Label does not exist" } };
		}
		seed.labels = (seed.labels ?? []).filter((l) => !same(l, name));
		const labels = seed.labels.map((n) => labelNode(state, n));
		return { status: 200, body: labels };
	}
	if (route === "/assignees" && method === "POST") {
		const assignees = seed.assignees ?? [];
		for (const login of assignableOf(state, body.assignees ?? [])) {
			if (!assignees.some((a) => same(a, login))) assignees.push(login);
		}
		seed.assignees = assignees;
		contest(number, seed);
		if (process.env.MOCK_FORGE_UNLABEL === number) seed.labels = [];
		return { status: 201, body: issueNode(state, number, seed) };
	}
	if (route === "/assignees" && method === "DELETE") {
		const drop = body.assignees ?? [];
		seed.assignees = (seed.assignees ?? []).filter(
			(a) => !drop.some((d) => same(a, d)),
		);
		return { status: 200, body: issueNode(state, number, seed) };
	}
	if (route === "/comments" && method === "POST") {
		seed.comments = [...commentsOf(seed), body.body ?? ""];
		return {
			status: 201,
			body: { id: ++ids, body: body.body, user: userOf(state.login) },
		};
	}
	if (route === "/sub_issues" && method === "POST") {
		const child = Object.entries(state.issues).find(
			([n]) => 1000 + Number(n) === body.sub_issue_id,
		);
		if (!child) return { status: 404, body: notFound };
		child[1].parent = Number(number);
		return { status: 201, body: issueNode(state, number, seed) };
	}
	return { status: 404, body: notFound };
}

const ROUTES: [RegExp, string][] = [
	[/^\/issues$/, "create"],
	[/^\/issues\/\d+$/, "issue"],
	[/^\/issues\/\d+\/labels$/, "labels"],
	[/^\/issues\/\d+\/labels\/.+$/, "unlabel"],
	[/^\/issues\/\d+\/assignees$/, "assignees"],
	[/^\/issues\/\d+\/comments$/, "comments"],
	[/^\/issues\/\d+\/sub_issues$/, "sub_issues"],
];

function routeOf(method: string, rest: string): string | undefined {
	const route = ROUTES.find(([pattern]) => pattern.test(rest))?.[1];
	return route === "assignees" && method === "DELETE" ? "unassign" : route;
}

/** A write to the repo, applied to `state` in place. */
function answerWrite(
	state: ForgeState,
	method: string,
	rest: string,
	body: WriteBody,
): ForgeAnswer {
	const route = routeOf(method, rest);
	const failed = route && failures("MOCK_FORGE_FAIL_WRITE").get(route);
	if (failed) return { status: failed, body: { message: "Mock failure" } };
	if (route === "sub_issues" && process.env.MOCK_FORGE_NO_SUB_ISSUES) {
		return { status: 404, body: notFound };
	}
	if (rest === "/issues" && method === "POST") {
		const number = String(
			Math.max(0, ...Object.keys(state.issues).map(Number)) + 1,
		);
		const seed: ForgeIssueSeed = {
			title: body.title,
			...(body.body !== undefined ? { body: body.body } : {}),
			assignees: assignableOf(state, body.assignees ?? []),
		};
		state.issues[number] = seed;
		addLabels(state, seed, body.labels ?? []);
		return { status: 201, body: issueNode(state, number, seed) };
	}
	const issuePath = /^\/issues\/(\d+)(\/.*)?$/.exec(rest);
	if (!issuePath) return { status: 404, body: notFound };
	return issueWrite(state, method, issuePath[1], issuePath[2] ?? "", body);
}

/** Answer one REST request against `state`; a write changes it in place. */
export function answer(
	state: ForgeState,
	method: string,
	rawPath: string,
	body?: unknown,
): ForgeAnswer {
	const url = new URL(rawPath.replace(/^\/?/, "/"), `https://api.${HOST}`);
	const path = url.pathname;
	const query = url.searchParams;
	if (process.env.MOCK_FORGE_FAIL_ALL) {
		return {
			status: Number(process.env.MOCK_FORGE_FAIL_ALL),
			body: { message: "Mock failure" },
		};
	}
	if (path === "/user") return { status: 200, body: userOf(state.login) };
	const base = `/repos/${state.repo}`;
	if (path.toLowerCase() === base.toLowerCase()) {
		if (process.env.MOCK_FORGE_FAIL_REPO) {
			return {
				status: Number(process.env.MOCK_FORGE_FAIL_REPO),
				body: notFound,
			};
		}
		return {
			status: 200,
			body: { full_name: state.repo, name: state.repo.split("/")[1] },
		};
	}
	if (!path.startsWith(`${base}/`)) return { status: 404, body: notFound };
	const rest = path.slice(base.length);
	if (method !== "GET") {
		return answerWrite(state, method, rest, (body ?? {}) as WriteBody);
	}
	if (rest === "/assignees") {
		const logins = state.assignable ?? [state.login];
		return { status: 200, body: page(logins.map(userOf), query) };
	}
	const assignable = /^\/assignees\/([^/]+)$/.exec(rest);
	if (assignable) {
		const login = decodeURIComponent(assignable[1]);
		return assignableOf(state, [login]).length > 0
			? { status: 204, body: null }
			: { status: 404, body: notFound };
	}
	if (rest === "/labels") {
		const labels = (state.labels ?? []).map((name) => labelNode(state, name));
		return { status: 200, body: page(labels, query) };
	}
	if (rest === "/issues") {
		const wanted = query.get("state") ?? "open";
		const assignee = query.get("assignee");
		const all = Object.entries(state.issues)
			.sort(([a], [b]) => Number(b) - Number(a))
			.filter(
				([, seed]) => wanted === "all" || (seed.state ?? "open") === wanted,
			)
			.filter(
				([, seed]) =>
					!assignee || (seed.assignees ?? []).some((a) => same(a, assignee)),
			)
			.map(([number, seed]) => issueNode(state, number, seed));
		return { status: 200, body: page(all, query) };
	}
	const issuePath = /^\/issues\/(\d+)(\/comments|\/sub_issues)?$/.exec(rest);
	if (issuePath) {
		const [, number, sub] = issuePath;
		const failed = failures("MOCK_FORGE_FAIL_ISSUE").get(number);
		if (failed) return { status: failed, body: { message: "Mock failure" } };
		const seed = state.issues[number];
		if (!seed) return { status: 404, body: notFound };
		if (!sub) return { status: 200, body: issueNode(state, number, seed) };
		if (sub === "/sub_issues") {
			if (process.env.MOCK_FORGE_NO_SUB_ISSUES) {
				return { status: 404, body: notFound };
			}
			const children = Object.entries(state.issues)
				.filter(([, s]) => s.parent === Number(number))
				.map(([n, s]) => issueNode(state, n, s));
			return { status: 200, body: page(children, query) };
		}
		const list = commentsOf(seed).map((text) => ({
			id: ++ids,
			body: text,
			created_at: "2026-11-30T00:00:00Z",
			user: userOf(state.login),
		}));
		return { status: 200, body: page(list, query) };
	}
	return { status: 404, body: notFound };
}

/**
 * Answer a request against the state file MOCK_FORGE_STATE, logging it; a
 * write is saved back to the file.
 */
export function answerFromFile(
	method: string,
	path: string,
	body?: unknown,
): ForgeAnswer {
	const log = process.env.MOCK_FORGE_LOG;
	if (log) appendFileSync(log, `${JSON.stringify({ method, path, body })}\n`);
	const statePath = process.env.MOCK_FORGE_STATE;
	if (!statePath)
		return { status: 500, body: { message: "No MOCK_FORGE_STATE" } };
	const state = JSON.parse(readFileSync(statePath, "utf8")) as ForgeState;
	const result = answer(state, method, path, body);
	if (method !== "GET") writeFileSync(statePath, JSON.stringify(state));
	return result;
}
