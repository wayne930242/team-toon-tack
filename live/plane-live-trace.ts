import { createHash } from "node:crypto";
import { appendFileSync } from "node:fs";
import https from "node:https";
import { PLANE_API_ORIGIN } from "../scripts/lib/adapters/plane/urls.js";

export const SANDBOX = "ttt-live-sandbox";
export const TRACE_ENV = "TTT_PLANE_LIVE_TRACE";

export interface Attempt {
	method: string;
	host: string;
	path?: string;
	request?: string;
	keyed: boolean;
	at: number;
	status: number;
	retryAfter?: string;
	invalidFields?: string[];
	blocked?: boolean;
}

// Preload only in the child CLI. Never record headers, queries, or storage paths.
const log = process.env[TRACE_ENV];
if (log) {
	const record = (row: Attempt) =>
		appendFileSync(log, `${JSON.stringify(row)}\n`);
	const realFetch = globalThis.fetch;
	globalThis.fetch = Object.assign(
		async (input: URL | Request | string, init?: RequestInit) => {
			const url = new URL(input instanceof Request ? input.url : input);
			const method = (
				init?.method ?? (input instanceof Request ? input.method : "GET")
			).toUpperCase();
			const keyed = new Headers(
				init?.headers ?? (input instanceof Request ? input.headers : undefined),
			).has("X-Api-Key");
			const api = url.origin === PLANE_API_ORIGIN;
			const cursor = url.searchParams.get("cursor");
			// Unique logical requests without persisting the cursor itself.
			const request = api
				? `${method} ${url.pathname} ${cursor ? createHash("sha256").update(cursor).digest("hex").slice(0, 16) : "first"}`
				: undefined;
			const row: Attempt = {
				method,
				host: url.hostname,
				path: api ? url.pathname : undefined,
				request,
				keyed,
				at: Date.now(),
				status: 0,
			};
			const inSandbox =
				/^\/api\/v[12]\/workspaces\//.test(url.pathname) &&
				url.pathname.split("/")[4] === SANDBOX;
			if (
				(keyed && !api) ||
				(api &&
					!inSandbox &&
					!(method === "GET" && url.pathname === "/api/v2/users/me/"))
			) {
				record({ ...row, blocked: true });
				throw new Error("Plane live request escaped the sandbox");
			}
			try {
				const response = await realFetch(input, init);
				row.status = response.status;
				if (api && response.status === 400) {
					const payload = (await response
						.clone()
						.json()
						.catch(() => null)) as { errors?: { field?: string }[] } | null;
					const expected = new Set([
						"name",
						"estimate",
						"estimate_point_id",
						"state_id",
						"label_ids",
						"assignee_ids",
						"parent_id",
						"priority",
						"expand",
						"fields",
						"relation_type",
						"direction",
					]);
					row.invalidFields = (
						Array.isArray(payload?.errors) ? payload.errors : []
					).flatMap(({ field }) =>
						field && expected.has(field) ? [field] : [],
					);
				}
				if (response.status === 429) {
					const retry = response.headers.get("retry-after");
					if (
						retry &&
						(/^\d+$/.test(retry) || Number.isFinite(Date.parse(retry)))
					)
						row.retryAfter = retry;
				}
				return response;
			} finally {
				record(row);
			}
		},
		realFetch,
	);

	const realRequest = https.request;
	// The Plane downloader uses the URL + options overload for DNS-pinned HTTPS.
	https.request = ((
		url: URL,
		options: https.RequestOptions,
		callback: Parameters<typeof realRequest>[2],
	) => {
		const keyed = Object.keys(options.headers ?? {}).some(
			(name) => name.toLowerCase() === "x-api-key",
		);
		record({
			method: options.method ?? "GET",
			host: url.hostname,
			keyed,
			at: Date.now(),
			status: 0,
			blocked: keyed,
		});
		if (keyed)
			throw new Error(
				"Plane live storage request attempted to carry the API key",
			);
		return realRequest(url, options, callback);
	}) as typeof realRequest;
}
