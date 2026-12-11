/** Preload for CLI fixtures. Every HTTP or storage operation is local. */

import dns from "node:dns/promises";
import { EventEmitter } from "node:events";
import {
	appendFileSync,
	existsSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import type { ClientRequest, IncomingMessage } from "node:http";
import https from "node:https";
import { Readable } from "node:stream";
import { setTimeout } from "node:timers/promises";
import type { PlaneWorkItem } from "../lib/adapters/plane/types.js";
import {
	ARCHIVED,
	ENG,
	ME,
	PEER,
	type PlaneMockState,
	type PlaneRequest,
	planeComment,
	planeItem,
	QA,
	uuid,
} from "./plane-workspace.js";

const env = process.env;
const stateFile = env.MOCK_PLANE_STATE ?? "";
const logFile = env.MOCK_PLANE_LOG ?? "";
let lastPatch = "";
let postedComment = false;
let held = false;
const attempts = new Map<string, number>();
const projects = [
	{
		id: ENG,
		name: "Engineering Platform",
		identifier: "ENG",
		archived_at: null,
	},
	{ id: QA, name: "Quality", identifier: "QA", archived_at: null },
	{ id: ARCHIVED, name: "Old", identifier: "OLD", archived_at: "2020-01-01" },
];
const me = { id: ME, email: "me@example.test", display_name: "Sam" };
const peer = { id: PEER, email: "peer@example.test", display_name: "Sam" };
const actors = [me, peer];
const log = (request: PlaneRequest) =>
	appendFileSync(logFile, `${JSON.stringify(request)}\n`);
const read = () =>
	JSON.parse(readFileSync(stateFile, "utf8")) as PlaneMockState;
const persist = (state: PlaneMockState) =>
	writeFileSync(stateFile, JSON.stringify(state));
const problem = (status: number, detail: string, code = "fixture-error") =>
	Response.json({ detail, code }, { status });
function expanded(state: PlaneMockState, row: PlaneWorkItem): PlaneWorkItem {
	return {
		...row,
		state:
			state.states[row.project_id]?.find(({ id }) => id === row.state_id) ??
			row.state,
		assignees: actors.filter(({ id }) => row.assignee_ids?.includes(id)),
		labels: state.labels.filter(({ id }) => row.label_ids?.includes(id)),
	};
}
function page<T>(items: T[], q: Record<string, string>, forced?: number) {
	const size = forced ?? Number(q.per_page || "200");
	const cursor = q.paginate === "cursor";
	const start = Number(cursor ? q.cursor || "0" : q.offset || "0");
	const next = start + size;
	const data = items.slice(start, next);
	return cursor
		? Response.json({
				data,
				next_cursor: next < items.length ? String(next) : null,
				has_more: next < items.length,
				pagination: { style: "cursor" },
			})
		: Response.json({
				data,
				next: next < items.length ? next : null,
				total_count: items.length,
				pagination: { style: "offset" },
			});
}
const includes = (filter: string | undefined, value: string) =>
	!filter || filter.split(",").includes(value);

async function planeFetch(
	input: string | URL | Request,
	init?: RequestInit,
): Promise<Response> {
	const url = new URL(input instanceof Request ? input.url : String(input));
	const method = init?.method ?? "GET";
	const headers = new Headers(init?.headers);
	const key = headers.get("x-api-key");
	const q = Object.fromEntries(url.searchParams);
	const body: Record<string, unknown> | undefined =
		typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
	const [, , version, , , ...route] = url.pathname
		.split("/")
		.filter((part, i) => i === 0 || part.length > 0);
	const parts = url.pathname.split("/").filter(Boolean);
	const project =
		route[0] === "projects" && route.length > 1 ? route[1] : undefined;
	const itemRoute = project ? route.slice(2) : route;
	const workItem = itemRoute[0] === "work-items";
	const match = workItem && itemRoute.length > 1 ? itemRoute[1] : undefined;
	const pathLabel = `${method} ${url.pathname}`;
	const attempt = (attempts.get(pathLabel) ?? 0) + 1;
	attempts.set(pathLabel, attempt);
	const observed =
		match &&
		(match === lastPatch ||
			read().rows.find((row) => row.id === lastPatch)?.identifier === match);
	const phase =
		observed &&
		method === "GET" &&
		(itemRoute.length === 2 || (itemRoute[2] === "comments" && postedComment))
			? "post-write"
			: undefined;
	log({
		origin: url.origin,
		method,
		path: url.pathname,
		query: q,
		headers: { xApiKey: !!key },
		body,
		attempt,
		phase,
	});
	if (url.origin !== "https://api.plane.so" || init?.redirect !== "manual")
		throw new Error("fixture caught unexpected fetch");
	if (key !== "test-key")
		return problem(
			401,
			env.MOCK_PLANE_ECHO_KEY ? `invalid key: ${key}` : "invalid Plane key",
		);
	if (
		env.MOCK_PLANE_429_LONG ||
		(env.MOCK_PLANE_429_ONCE && attempt === 1 && parts[2] === "users")
	) {
		return new Response(null, {
			status: 429,
			headers: { "Retry-After": env.MOCK_PLANE_429_LONG ? "120" : "0" },
		});
	}
	if (parts.slice(2).join("/") === "users/me") return Response.json(me);
	if (parts[3] !== "test") return problem(404, "unknown workspace");
	if (
		env.MOCK_PLANE_ECHO_URL &&
		workItem &&
		method === "GET" &&
		match === env.MOCK_PLANE_ECHO_URL
	)
		return problem(403, "denied https://docs.example.test/x?k=SENTINEL-D15");
	if (env.MOCK_PLANE_HOLD && !held && workItem && method === "GET") {
		held = true;
		writeFileSync(`${env.MOCK_PLANE_HOLD}.held`, "");
		for (let n = 0; n < 100 && !existsSync(env.MOCK_PLANE_HOLD); n++)
			await setTimeout(50);
	}
	const state = read();
	const relation = env.MOCK_PLANE_RELATION ?? "admin";
	// An empty work-item audience still admits workspace owners and admins.
	const visible = (row: PlaneWorkItem) =>
		relation === "owner" ||
		relation === "admin" ||
		!state.audienceRestrictedIds?.includes(row.id);
	if (!project && route[0] === "projects")
		return page(
			projects.filter((p) => !p.archived_at || q.include_archived === "true"),
			q,
		);
	if (route[0] === "members")
		return page(
			[...actors, { id: uuid(8), display_name: "No email" }].map((user, i) => ({
				id: uuid(50 + i),
				member_id: user.id,
				member: user,
				role: "admin",
			})),
			q,
		);
	if (itemRoute[0] === "permissions")
		return Response.json(
			project
				? {
						permission_grants:
							env.MOCK_PLANE_DENY_VIEW === project
								? []
								: env.MOCK_PLANE_COND_VIEW === project
									? ["workitem:view+creator"]
									: ["workitem:view"],
					}
				: { relation },
		);
	const estimate = project ? state.estimates[project] : undefined;
	if (project && !itemRoute.length && method === "GET") {
		const found = projects.find(({ id }) => id === project);
		return found
			? Response.json({ ...found, estimate_id: estimate?.id ?? null })
			: problem(404, "unknown project");
	}
	if (project && itemRoute[0] === "estimates" && itemRoute[2] === "points") {
		return estimate && itemRoute[1] === estimate.id
			? page(estimate.points, q)
			: problem(404, "unknown estimate scale");
	}
	if (project && itemRoute[0] === "states")
		return page(state.states[project] ?? [], q);
	if (project && itemRoute[0] === "labels") return page(state.labels, q);
	if (project && itemRoute[0] === "cycles") {
		if (method === "GET") return page(state.cycles, q);
		if (env.MOCK_PLANE_FAIL_CYCLE_ADD)
			return problem(400, "cannot add to cycle");
		state.cycleItems = [
			...(state.cycleItems ?? []),
			...((body?.add as string[] | undefined) ?? []),
		];
		persist(state);
		return Response.json({ added: body?.add });
	}
	if (route[0] === "assets" && version === "v1")
		return Response.json({
			asset_url: "https://uploads.plane.so/asset?k=INERT-ASSET",
		});
	if (route[0] === "work-item-relation-definitions")
		return page([{ id: uuid(501), outward: "Relates To", is_active: true }], q);
	if (!workItem) return problem(404, "unknown fixture API route");
	if (body?.estimate !== undefined)
		return problem(
			400,
			"estimate must be sent as estimate_point_id",
			"invalid_request",
		);
	const point = estimate?.points.find(
		({ id }) => id === body?.estimate_point_id,
	);
	if (body?.estimate_point_id !== undefined && !point)
		return problem(
			400,
			"estimate point belongs to another scale",
			"invalid_request",
		);
	if (!match && method === "POST" && project) {
		const n = Math.max(0, ...state.rows.map((row) => row.sequence_id)) + 1;
		const ident =
			projects.find(({ id }) => id === project)?.identifier ?? "ENG";
		const row = planeItem(n, {
			project_id: project,
			identifier: `${ident}-${n}`,
			name: String(body?.name),
			state_id: String(body?.state_id ?? state.states[project]?.[1]?.id),
			description_html: body?.description_html as string,
			...(body?.parent_id ? { parent_id: String(body.parent_id) } : {}),
			estimate_point: point && { value: point.value },
		});
		state.rows.push(row);
		persist(state);
		return Response.json(expanded(state, row), { status: 201 });
	}
	if (!match) {
		if (q.parent_id && q.cursor && env.MOCK_PLANE_CHILDREN_FAIL_PAGE2)
			return problem(403, "children second page denied");
		const rows = state.rows.filter(
			(row) =>
				visible(row) &&
				(!project || row.project_id === project) &&
				includes(q.project_id__in, row.project_id) &&
				includes(q.state_id__in, row.state_id) &&
				(!q.parent_id || row.parent_id === q.parent_id) &&
				(q.archived === "true" ||
					(!row.archived_at &&
						!row.is_draft &&
						expanded(state, row).state?.group !== "triage" &&
						row.project_id !== ARCHIVED)) &&
				(!q.assignee_id__in ||
					row.assignee_ids?.some((id) => includes(q.assignee_id__in, id))) &&
				(q.assignee_id__isnull !== "true" || !row.assignee_ids?.length) &&
				(!q.label_id__in ||
					row.label_ids?.some((id) => includes(q.label_id__in, id))) &&
				(!q.cycle_id ||
					!state.cycleItems ||
					state.cycleItems.includes(row.id)) &&
				(!q.priority || q.priority === row.priority),
		);
		return page(
			rows.map((row) => expanded(state, row)),
			q,
			q.parent_id && env.MOCK_PLANE_CHILDREN_FAIL_PAGE2 ? 1 : undefined,
		);
	}
	const row = state.rows.find(
		(row) =>
			(row.id === match || row.identifier === match) &&
			(!project || row.project_id === project),
	);
	if (!row || row.archived_at || !visible(row))
		return problem(404, "ticket not found");
	const sub = itemRoute[2];
	if (!sub) {
		if (expanded(state, row).state?.group === "triage")
			return problem(404, "triage work item is not served by this route");
		if (method === "GET") {
			if (observed && env.MOCK_PLANE_VANISH_AFTER_PATCH)
				return problem(404, "ticket vanished");
			if (observed && env.MOCK_PLANE_REREAD_401)
				return problem(401, "key revoked");
			if (env.MOCK_PLANE_FAIL_DETAIL === row.identifier)
				return problem(402, "detail refused");
			return Response.json(expanded(state, row));
		}
		if (method === "PATCH") {
			if (
				env.MOCK_PLANE_FAIL_PATCH &&
				(env.MOCK_PLANE_FAIL_PATCH === "true" ||
					body?.state_id === env.MOCK_PLANE_FAIL_PATCH)
			)
				return problem(402, "state write refused");
			if (
				body?.state_id &&
				!state.states[row.project_id]?.some(({ id }) => body.state_id === id)
			)
				return problem(400, "state belongs to another project");
			lastPatch = row.id;
			if (!env.MOCK_PLANE_LOSE_PATCH) {
				Object.assign(row, body);
				if (point) row.estimate_point = { value: point.value };
			}
			persist(state);
			return new Response(null, { status: 204 });
		}
	}
	if (sub === "comments") {
		if (method === "GET") {
			if (env.MOCK_PLANE_FAIL_DETAIL === row.identifier)
				return problem(402, "detail refused");
			return page(state.comments[row.id] ?? [], q);
		}
		if (env.MOCK_PLANE_FAIL_COMMENT) return problem(402, "comment refused");
		state.comments[row.id] ??= [];
		const comments = state.comments[row.id];
		const html = String(body?.comment_html)
			.replace(/<pre>[\s\S]*?<\/pre>/g, (pre) => pre.replaceAll("\n", "<br>"))
			.replaceAll("'", "&#39;");
		comments.push(planeComment(100 + comments.length, html));
		postedComment = true;
		persist(state);
		return new Response(null, { status: 201 });
	}
	if (sub === "attachments") {
		if (version === "v2") return page(state.attachments[row.id] ?? [], q);
		const target =
			env.MOCK_PLANE_STORAGE_TARGET ??
			"https://uploads.plane.so/download?sig=INERT-FETCH";
		return new Response(null, { status: 302, headers: { Location: target } });
	}
	if (
		sub === "dependencies" ||
		(sub === "relations" && body?.direction === "Relates To")
	)
		return new Response(null, { status: 204 });
	return problem(404, "unknown fixture item operation");
}

Object.assign(globalThis, { fetch: planeFetch });

const fakeLookup = async (host: string) => {
	log({
		origin: `https://${host}`,
		method: "DNS",
		path: "/",
		query: {},
		headers: { xApiKey: false },
		attempt: 1,
	});
	return [
		{
			address: host === "b.s3.amazonaws.com" ? "10.0.0.5" : "142.250.1.1",
			family: 4,
		},
	];
};
Object.assign(dns, { lookup: fakeLookup });

function fakeHttps(
	url: URL,
	options: https.RequestOptions,
	callback: (result: IncomingMessage) => void,
): ClientRequest {
	const request = Object.assign(new EventEmitter(), {
		end() {
			options.lookup?.(url.hostname, { all: false, family: 4 }, (err, addr) => {
				if (err) {
					request.emit("error", err);
					return;
				}
				const key = new Headers(options.headers as Record<string, string>).has(
					"x-api-key",
				);
				log({
					origin: url.origin,
					method: "STORAGE",
					path: url.pathname,
					query: {},
					headers: { xApiKey: key },
					attempt: 1,
					address: String(addr),
				});
				if (
					key ||
					options.servername !== url.hostname ||
					!options.rejectUnauthorized ||
					addr !== "142.250.1.1"
				)
					throw new Error("fixture caught unpinned or keyed storage request");
				if (!["uploads.plane.so", "a.s3.amazonaws.com"].includes(url.hostname))
					throw new Error("fixture caught forbidden storage dial");
				const location =
					url.pathname === "/hop-out"
						? "https://img.example.test/x"
						: url.pathname === "/hop-in"
							? "https://a.s3.amazonaws.com/x"
							: url.pathname === "/hop-private"
								? "https://b.s3.amazonaws.com/x"
								: undefined;
				const chunks =
					url.pathname === "/big"
						? Array.from({ length: 30 }, () => Buffer.alloc(1024 * 1024))
						: [Buffer.from("image bytes")];
				const response = Object.assign(Readable.from(chunks), {
					statusCode: location ? 302 : 200,
					headers: { location, "content-type": "image/png" },
				});
				callback(response as unknown as IncomingMessage);
			});
			return request;
		},
	});
	return request as unknown as ClientRequest;
}
Object.assign(https, { request: fakeHttps });
