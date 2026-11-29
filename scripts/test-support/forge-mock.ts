/**
 * A fake GitHub REST API over a JSON state file, for the GitHub adapter's
 * tests and the fake `gh` (test-support/bin/gh). Nothing here reaches a
 * real forge. Each request is appended to MOCK_FORGE_LOG as one JSON line
 * `{ method, path, body }`.
 *
 * MOCK_FORGE_STATE names the state file (see ForgeState). Failure
 * switches: MOCK_FORGE_FAIL_ISSUE="<number>:<status>,..." answers reads of
 * those issues (and their comments) with that status; MOCK_FORGE_FAIL_ALL
 * answers every request with that status; MOCK_FORGE_FAIL_REPO answers the
 * repo read with that status.
 * It has no side effects; forge-preload.ts is what a CLI run preloads.
 */
import { appendFileSync, readFileSync } from "node:fs";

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
		labels: (seed.labels ?? []).map((name, i) => ({
			id: 500 + i,
			name,
			color: "ededed",
		})),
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
				const [number, status] = entry.split(":");
				return [number, Number(status)] as [string, number];
			}),
	);
}

const notFound = { message: "Not Found" };

/** Answer one REST request against `state`. */
export function answer(
	state: ForgeState,
	method: string,
	rawPath: string,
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
	if (method !== "GET") {
		return {
			status: 405,
			body: { message: `Unmocked write ${method} ${path}` },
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
	if (rest === "/assignees") {
		const logins = state.assignable ?? [state.login];
		return { status: 200, body: page(logins.map(userOf), query) };
	}
	if (rest === "/labels") {
		const labels = (state.labels ?? []).map((name, i) => ({
			id: 500 + i,
			name,
			color: "ededed",
		}));
		return { status: 200, body: page(labels, query) };
	}
	if (rest === "/issues") {
		const wanted = query.get("state") ?? "open";
		const all = Object.entries(state.issues)
			.sort(([a], [b]) => Number(b) - Number(a))
			.filter(
				([, seed]) => wanted === "all" || (seed.state ?? "open") === wanted,
			)
			.map(([number, seed]) => issueNode(state, number, seed));
		return { status: 200, body: page(all, query) };
	}
	const issuePath = /^\/issues\/(\d+)(\/comments)?$/.exec(rest);
	if (issuePath) {
		const [, number, comments] = issuePath;
		const failed = failures("MOCK_FORGE_FAIL_ISSUE").get(number);
		if (failed) return { status: failed, body: { message: "Mock failure" } };
		const seed = state.issues[number];
		if (!seed) return { status: 404, body: notFound };
		if (!comments) return { status: 200, body: issueNode(state, number, seed) };
		const list = commentsOf(seed).map((body) => ({
			id: ++ids,
			body,
			created_at: "2026-11-30T00:00:00Z",
			user: userOf(state.login),
		}));
		return { status: 200, body: page(list, query) };
	}
	return { status: 404, body: notFound };
}

/** Answer a request against the state file MOCK_FORGE_STATE, logging it. */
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
	return answer(state, method, path);
}
