// REST shapes and IDs pared down from the fork's plane-fixture.cases.ts.
const fixtureId = (n: number) =>
	`10000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
export const DEV = fixtureId(1);
export const QA = fixtureId(2);
export const ALICE = fixtureId(4);
export const BOB = fixtureId(5);
export const TODO = fixtureId(20);
export const STARTED = fixtureId(21);
export const DONE = fixtureId(22);
export const FIRST = fixtureId(100);
export const SECOND = fixtureId(101);
export const PAT = "fixture-plane-not-a-live-key";
const scope = "/api/v1/workspaces/lab/";

interface RequestLog {
	method: string;
	pathname: string;
	search: string;
	body?: unknown;
}
interface Issue {
	id: string;
	project: string;
	sequence_id: number;
	name: string;
	description_html: string;
	priority: string;
	state: string;
	labels: string[];
	assignees: string[];
}

export function planeFixture() {
	const requests: RequestLog[] = [];
	const comments: {
		id: string;
		actor: string;
		comment_html: string;
		created_at: string;
	}[] = [];
	let forwarded = 0;
	const storage = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch() {
			forwarded++;
			return Response.json({});
		},
	});
	const first: Issue = {
		id: FIRST,
		project: DEV,
		sequence_id: 1,
		name: "First issue",
		description_html: `<p>Details</p><img src="${storage.url}asset">`,
		priority: "medium",
		state: TODO,
		labels: [],
		assignees: [ALICE],
	};
	const second: Issue = {
		...first,
		id: SECOND,
		sequence_id: 2,
		name: "Second issue",
		assignees: [],
	};
	const flags = {
		viewer: ALICE,
		exact: undefined as Partial<Issue> | undefined,
		redirect: false,
		losePatch: false,
		beforePatchResponse: undefined as (() => Promise<void>) | undefined,
		loseComment: false,
		denied: false,
		// Plane Cloud returns assignees as member objects, not UUIDs.
		expandAssignees: false,
	};
	const roster = [
		{ id: ALICE, display_name: "Alice" },
		{ id: BOB, display_name: "Bob" },
	];
	const json = Response.json;
	const out = (issue: Issue) =>
		flags.expandAssignees
			? {
					...issue,
					assignees: issue.assignees.map((id) => ({
						id,
						display_name: roster.find((m) => m.id === id)?.display_name,
					})),
				}
			: issue;
	const missing = () => json({ message: "missing" }, { status: 404 });
	const page = (results: unknown[], more = false) =>
		json({
			results,
			next_page_results: more,
			...(more ? { next_cursor: "1:50:0" } : {}),
		});
	const api = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(req) {
			const { pathname, search, searchParams } = new URL(req.url);
			const method = req.method;
			const body: unknown = method === "GET" ? undefined : await req.json();
			requests.push({ method, pathname, search, body });
			if (req.headers.get("X-API-Key") !== PAT || flags.denied)
				return json({ error: PAT }, { status: 401 });
			if (pathname === "/api/v1/users/me/")
				return flags.redirect
					? Response.redirect(`${storage.url}redirect`)
					: json({ id: flags.viewer, display_name: "Owner" });
			if (!pathname.startsWith(scope)) return missing();
			const route = pathname.slice(scope.length);
			if (route === "projects/")
				return page([
					{ id: DEV, identifier: "DEV", name: "Development" },
					{ id: QA, identifier: "QA", name: "Quality" },
				]);
			if (route === "work-items/DEV-1/")
				return json(out({ ...first, ...flags.exact }));
			if (route === "work-items/DEV-2/") return json(out(second));
			const prefix = `projects/${DEV}/`;
			if (!route.startsWith(prefix)) return missing();
			const resource = route.slice(prefix.length);
			if (resource === "members/") return json(roster);
			if (resource === "states/")
				return page([
					{ id: TODO, name: "Todo", group: "unstarted", sequence: 0 },
					{ id: STARTED, name: "In Progress", group: "started", sequence: 1 },
					{ id: DONE, name: "Done", group: "completed", sequence: 2 },
				]);
			if (resource === "labels/") return page([]);
			if (resource === "work-items/")
				return searchParams.has("cursor")
					? page([out(second)])
					: page([out(first)], true);
			if (resource === `work-items/${FIRST}/`) {
				if (method === "GET") return json(out(first));
				if (
					method === "PATCH" &&
					body &&
					typeof body === "object" &&
					"state" in body &&
					"assignees" in body
				) {
					Object.assign(first, body);
					await flags.beforePatchResponse?.();
					return flags.losePatch
						? json({ error: PAT }, { status: 502 })
						: json(out(first));
				}
			}
			if (resource === `work-items/${SECOND}/`) return json(out(second));
			if (resource === `work-items/${SECOND}/comments/`) return page([]);
			if (resource === `work-items/${FIRST}/comments/`) {
				if (method === "GET") return page(comments);
				if (
					method === "POST" &&
					body &&
					typeof body === "object" &&
					"comment_html" in body &&
					typeof body.comment_html === "string"
				) {
					const comment = {
						id: fixtureId(300 + comments.length),
						actor: ALICE,
						comment_html: body.comment_html,
						created_at: "2026-11-28T13:14:15Z",
					};
					comments.push(comment);
					return flags.loseComment
						? json({ error: PAT }, { status: 502 })
						: json(comment, { status: 201 });
				}
			}
			return missing();
		},
	});
	return {
		origin: api.url.origin,
		requests,
		first,
		second,
		flags,
		comments,
		writes: () => requests.filter((request) => request.method !== "GET"),
		forwarded: () => forwarded,
		close: () => {
			api.stop(true);
			storage.stop(true);
		},
	};
}
