/**
 * Preloaded (`bun --preload`) into CLI subprocesses so they talk to a fake
 * It's a Plan REST API at https://plan.test/api. Each request is appended
 * to MOCK_ITSAPLAN_LOG as one JSON line `{ method, path, body, key }`,
 * `key` being whether the right x-api-key came along.
 *
 * MOCK_ITSAPLAN_STATE names a JSON file holding one project (see
 * ItsaplanMockState); writes go back to it, so several CLI processes share
 * one fake instance. The key it takes is MOCK_ITSAPLAN_KEY (default
 * test-itsaplan-key); another one is answered as the real API does: /me
 * with `authenticated: false`, every other route with a 401.
 *
 * A request to any other host is logged as `{ method, path: <url>,
 * foreign: true, sentKey }` and answered with a 502, never sent on, unless
 * MOCK_ITSAPLAN_PASS_THROUGH is set (itsaplan-linear-mock.ts sets it).
 *
 * Failure switches: MOCK_ITSAPLAN_FAIL="<METHOD> <path regex>=<status>,..."
 * answers matching requests with that status; MOCK_ITSAPLAN_REDIRECT=1
 * answers every request with a 302 to another host;
 * MOCK_ITSAPLAN_LOSE_CREATE=<n> stores the n-th issue this process creates
 * and answers it with a 502 (or MOCK_ITSAPLAN_LOSE_CREATE_STATUS) after
 * the write, simulating an error from the API or the gateway.
 */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";

export const MOCK_ORIGIN = "https://plan.test";
const PREFIX = "/api";

export interface MockItsaplanComment {
	id: number;
	body: string;
	actorUserId: string | null;
	actorName: string | null;
	createdAt: string;
}

export interface MockItsaplanIssue {
	id: number;
	number: number;
	title: string;
	description?: string;
	columnId: number;
	parentId?: number | null;
	assigneeUserId?: string | null;
	priority?: string | null;
	estimatePoints?: number | null;
	labelIds?: number[];
	createdAt?: string;
	comments?: MockItsaplanComment[];
	/** Moved to the project with this key; GET by `formerNumber` finds it */
	projectKey?: string;
	formerNumber?: number;
}

export interface ItsaplanMockState {
	project: {
		id: number;
		key: string;
		ref: string;
		name: string;
		pointsEstimateEnabled?: boolean;
		subtasksEnabled?: boolean;
	};
	columns: { id: number; name: string; stateType: string; position: number }[];
	labels: { id: number; name: string; color?: string }[];
	assignees: {
		userId: string;
		name: string;
		email: string;
		username: string | null;
		kind: "member" | "agent";
		canAssign: boolean;
	}[];
	/** The user the key acts as */
	me: string;
	issues: MockItsaplanIssue[];
	links: { id: number; source: number; target: number; kind: string }[];
	nextId: number;
}

const statePath = process.env.MOCK_ITSAPLAN_STATE;
let creates = 0;

function load(): ItsaplanMockState {
	return JSON.parse(readFileSync(statePath as string, "utf8"));
}

function save(state: ItsaplanMockState): void {
	writeFileSync(statePath as string, JSON.stringify(state, null, 2));
}

function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

const fail = (status: number, error: string) => json({ error }, status);

function identifier(state: ItsaplanMockState, issue: MockItsaplanIssue) {
	return `${issue.projectKey ?? state.project.key}-${issue.number}`;
}

function ref(state: ItsaplanMockState, id: number | null | undefined) {
	const issue = state.issues.find((i) => i.id === id);
	return issue
		? { id: issue.id, identifier: identifier(state, issue), title: issue.title }
		: null;
}

function hit(state: ItsaplanMockState, issue: MockItsaplanIssue) {
	const column = state.columns.find((c) => c.id === issue.columnId);
	return {
		id: issue.id,
		sequenceNumber: issue.number,
		identifier: identifier(state, issue),
		title: issue.title,
		columnId: issue.columnId,
		column: { name: column?.name, stateType: column?.stateType, color: "" },
		parentId: issue.parentId ?? null,
		parent: ref(state, issue.parentId),
		assigneeUserId: issue.assigneeUserId ?? null,
		priority: issue.priority ?? null,
		estimatePoints: issue.estimatePoints ?? null,
		labelIds: issue.labelIds ?? [],
		archived: false,
		createdAt: issue.createdAt ?? "2026-01-01T00:00:00.000Z",
	};
}

function full(state: ItsaplanMockState, issue: MockItsaplanIssue) {
	const links = state.links.flatMap((link) => {
		const outward = link.source === issue.id;
		if (!outward && link.target !== issue.id) return [];
		return [
			{
				id: link.id,
				kind: link.kind,
				direction: outward ? "outward" : "inward",
				issue: ref(state, outward ? link.target : link.source),
			},
		];
	});
	return {
		...hit(state, issue),
		description: issue.description ?? "",
		createdByUserId: state.me,
		archivedAt: null,
		links,
	};
}

function matchFailure(method: string, path: string): number | undefined {
	for (const item of (process.env.MOCK_ITSAPLAN_FAIL ?? "")
		.split(",")
		.filter(Boolean)) {
		const at = item.lastIndexOf("=");
		const [m, pattern] = item.slice(0, at).split(" ");
		if (m === method && new RegExp(pattern).test(path)) {
			return Number(item.slice(at + 1));
		}
	}
	return undefined;
}

function respond(
	method: string,
	path: string,
	query: URLSearchParams,
	body: Record<string, unknown> | undefined,
	keyOk: boolean,
): Response {
	const state = load();
	if (path === "/me") {
		const me = state.assignees.find((a) => a.userId === state.me);
		return keyOk && me
			? json({
					authenticated: true,
					user: { id: me.userId, name: me.name, email: me.email },
				})
			: json({ authenticated: false });
	}
	if (!keyOk) return fail(401, "Unauthorized");
	const refs = [state.project.ref, state.project.key];
	let m = /^\/projects\/([^/]+)(\/.*)?$/.exec(path);
	if (m) {
		if (!refs.includes(decodeURIComponent(m[1])))
			return fail(404, "Project not found");
		const rest = m[2] ?? "";
		if (method === "GET" && rest === "") {
			return json({
				project: state.project,
				columns: state.columns,
				labels: state.labels,
				assignees: state.assignees,
			});
		}
		if (method === "GET" && rest === "/issues") {
			let issues = state.issues.filter((i) => !i.projectKey);
			const column = query.get("columnId");
			if (column) issues = issues.filter((i) => i.columnId === Number(column));
			const assignee = query.get("assigneeUserId");
			if (assignee)
				issues = issues.filter((i) => i.assigneeUserId === assignee);
			if (query.get("sort") === "created" && query.get("dir") === "desc") {
				issues.reverse();
			}
			const limit = Number(query.get("limit") ?? 50);
			return json(issues.slice(0, limit).map((i) => hit(state, i)));
		}
		if (method === "POST" && rest === "/issues") {
			const issue: MockItsaplanIssue = {
				id: state.nextId++,
				number: Math.max(0, ...state.issues.map((i) => i.number)) + 1,
				title: String(body?.title),
				description: (body?.description as string) ?? "",
				columnId: Number(body?.columnId),
				parentId: (body?.parentId as number) ?? null,
				assigneeUserId: (body?.assigneeUserId as string) ?? null,
				priority: (body?.priority as string) ?? null,
				estimatePoints: (body?.estimatePoints as number) ?? null,
				labelIds: (body?.labelIds as number[]) ?? [],
				createdAt: new Date().toISOString(),
			};
			if (!state.columns.some((c) => c.id === issue.columnId))
				return fail(400, "Unknown column");
			state.issues.push(issue);
			save(state);
			creates++;
			if (Number(process.env.MOCK_ITSAPLAN_LOSE_CREATE) === creates) {
				const status = Number(
					process.env.MOCK_ITSAPLAN_LOSE_CREATE_STATUS ?? 502,
				);
				return fail(status, "Error after create");
			}
			return json(full(state, issue), 201);
		}
		const n = /^\/issues\/(\d+)$/.exec(rest);
		if (method === "GET" && n) {
			// An old number of a moved issue resolves to it, as the API does
			const issue = state.issues.find(
				(i) =>
					(i.number === Number(n[1]) && !i.projectKey) ||
					i.formerNumber === Number(n[1]),
			);
			return issue ? json(full(state, issue)) : fail(404, "Issue not found");
		}
		if (method === "POST" && rest === "/labels") {
			const name = String(body?.name);
			if (state.labels.some((l) => l.name === name))
				return fail(409, "A label with this name exists");
			const label = { id: state.nextId++, name, color: "#888888" };
			state.labels.push(label);
			save(state);
			return json(label, 201);
		}
	}
	m = /^\/issues\/(\d+)(\/.*)?$/.exec(path);
	if (m) {
		const issue = state.issues.find((i) => i.id === Number(m?.[1]));
		if (!issue) return fail(404, "Issue not found");
		const rest = m[2] ?? "";
		if (method === "GET" && rest === "") return json(full(state, issue));
		if (method === "PATCH" && rest === "") {
			for (const [key, value] of Object.entries(body ?? {})) {
				(issue as unknown as Record<string, unknown>)[key] = value;
			}
			save(state);
			return json({ ...full(state, issue), movedByAutomation: [] });
		}
		if (method === "GET" && rest === "/feed") {
			const after = query.get("cursor")
				? (JSON.parse(String(query.get("cursor"))) as { id: number }).id
				: 0;
			const limit = Number(query.get("limit") ?? 25);
			const comments = (issue.comments ?? []).filter((c) => c.id > after);
			const page = comments.slice(0, limit);
			return json({
				items: page.map((c) => ({ ...c, kind: "comment", issueId: issue.id })),
				nextCursor:
					comments.length > limit
						? {
								ts: page[page.length - 1].createdAt,
								id: page[page.length - 1].id,
							}
						: null,
			});
		}
		if (method === "POST" && rest === "/comments") {
			const me = state.assignees.find((a) => a.userId === state.me);
			const comment: MockItsaplanComment = {
				id: state.nextId++,
				body: String(body?.body),
				actorUserId: state.me,
				actorName: me?.name ?? null,
				createdAt: new Date().toISOString(),
			};
			issue.comments = [...(issue.comments ?? []), comment];
			save(state);
			return json({ ...comment, kind: "comment", issueId: issue.id }, 201);
		}
		if (method === "POST" && rest === "/links") {
			const target = Number(body?.targetIssueId);
			const kind = String(body?.kind);
			const [source, to, stored] =
				kind === "blocked_by"
					? [target, issue.id, "blocks"]
					: [issue.id, target, kind];
			// A pair linked with this kind in either direction is a 409, as
			// the API answers (the inverse of a blocks link contradicts it)
			if (
				state.links.some(
					(l) =>
						l.kind === stored &&
						((l.source === source && l.target === to) ||
							(l.source === to && l.target === source)),
				)
			)
				return fail(409, "These issues are already linked");
			state.links.push({
				id: state.nextId++,
				source,
				target: to,
				kind: stored,
			});
			save(state);
			return json({ id: state.nextId - 1 }, 201);
		}
	}
	return fail(400, `Unmocked It's a Plan request: ${method} ${path}`);
}

const previous = globalThis.fetch;

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
	const url = new URL(String(input));
	const method = init?.method ?? "GET";
	if (url.origin !== MOCK_ORIGIN) {
		// Under the fake Linear (itsaplan-linear-mock.ts) its requests go on
		if (process.env.MOCK_ITSAPLAN_PASS_THROUGH) return previous(input, init);
		// Any other host never reaches the network: logged, then refused
		if (process.env.MOCK_ITSAPLAN_LOG) {
			const sentKey = new Headers(init?.headers).has("x-api-key");
			appendFileSync(
				process.env.MOCK_ITSAPLAN_LOG,
				`${JSON.stringify({ method, path: url.href, foreign: true, sentKey })}\n`,
			);
		}
		return fail(502, `Unmocked host ${url.host}`);
	}
	const path = url.pathname.startsWith(PREFIX)
		? url.pathname.slice(PREFIX.length)
		: url.pathname;
	const body = init?.body ? JSON.parse(String(init.body)) : undefined;
	const headers = new Headers(init?.headers);
	const keyOk =
		headers.get("x-api-key") ===
		(process.env.MOCK_ITSAPLAN_KEY ?? "test-itsaplan-key");
	if (process.env.MOCK_ITSAPLAN_LOG) {
		appendFileSync(
			process.env.MOCK_ITSAPLAN_LOG,
			`${JSON.stringify({ method, path: `${path}${url.search}`, body, key: keyOk })}\n`,
		);
	}
	if (process.env.MOCK_ITSAPLAN_REDIRECT) {
		return new Response(null, {
			status: 302,
			headers: { Location: "https://elsewhere.test/api/me" },
		});
	}
	const status = matchFailure(method, path);
	if (status) return fail(status, `Mock failure ${status}`);
	return respond(method, path, url.searchParams, body, keyOk);
}) as typeof fetch;
