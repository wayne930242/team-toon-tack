import { PLANE_KEY } from "../../credential-names.js";
import { classify, TttError } from "../../machine/index.js";
import { registerSecret } from "../../machine/redact.js";
import { mapStrings, PLANE_API_ORIGIN, strict } from "./urls.js";

export const readPlaneKey = () => process.env[PLANE_KEY];
export const NEED_PLANE_KEY = `${PLANE_KEY} is empty: set it in the environment or .ttt/.env (ttt takes no key flag).`;
export type Query = Record<string, string | number | boolean | undefined>;

function hideToken(text: string, key: string): string {
	for (const form of new Set([
		key,
		encodeURIComponent(key),
		new URLSearchParams({ k: key }).toString().slice(2),
	])) {
		text = text.split(form).join("[token hidden]");
	}
	return text;
}

export class PlaneHttpError extends Error {
	constructor(
		readonly status: number,
		readonly detail: string,
		readonly code?: string,
	) {
		super(`Plane HTTP ${status}: ${detail}${code ? ` (${code})` : ""}`);
		this.name = "PlaneHttpError";
	}
}

export class IncompleteTraversal extends TttError {
	constructor(error: unknown) {
		const { code, message } = classify(error);
		super(code, `Plane pagination did not finish: ${strict(message)}`);
		this.name = "IncompleteTraversal";
	}
}

interface CursorPage<T> {
	data: T[];
	has_more: boolean;
	next_cursor: string | null;
}
interface OffsetPage<T> {
	data: T[];
	next: number | null;
}

const wait = (ms: number) =>
	new Promise<void>((resolve) => setTimeout(resolve, ms));
const delay = (value: string | null, now: number) => {
	if (!value) return 1000;
	if (/^\d+(?:\.\d+)?$/.test(value)) return Number(value) * 1000;
	const date = Date.parse(value);
	return Number.isNaN(date) ? 1000 : Math.max(0, date - now);
};

export class PlaneTransport {
	constructor(
		private readonly readKey: () => string | undefined = readPlaneKey,
		private readonly request: typeof fetch = (...args) => fetch(...args),
		private readonly sleep = wait,
		private readonly now = Date.now,
	) {}

	private async call<T>(
		path: string,
		query: Query,
		method: string,
		body?: unknown,
		redirectLocation = false,
	): Promise<T> {
		let url: URL;
		try {
			url = new URL(path, PLANE_API_ORIGIN);
		} catch {
			throw new TttError("refused", "Invalid Plane API destination");
		}
		if (
			url.origin !== PLANE_API_ORIGIN ||
			url.username ||
			url.password ||
			!/^\/api\/v[12]\//.test(url.pathname)
		) {
			throw new TttError("refused", "Invalid Plane API destination");
		}
		for (const [name, value] of Object.entries(query)) {
			if (value !== undefined) url.searchParams.set(name, String(value));
		}
		let throttled = 0;
		let transient = 0;
		for (;;) {
			const key = this.readKey()?.trim();
			if (!key) throw new TttError("auth", NEED_PLANE_KEY);
			registerSecret(key);
			const safe = (s: string) => strict(hideToken(s, key));
			let response: Response;
			let source: string;
			try {
				response = await this.request(url.toString(), {
					method,
					redirect: "manual",
					headers: {
						"X-Api-Key": key,
						...(body === undefined
							? {}
							: { "Content-Type": "application/json" }),
					},
					body: body === undefined ? undefined : JSON.stringify(body),
				});
				source = await response.text();
			} catch (error) {
				if (method === "GET" && transient < 4) {
					await this.sleep(500 * 2 ** transient++);
					continue;
				}
				throw new TttError(
					"network",
					`Plane request failed: ${safe(classify(error).message)}`,
				);
			}
			if (response.status === 429) {
				const ms = delay(response.headers.get("retry-after"), this.now());
				if (ms > 60_000)
					throw new TttError(
						"network",
						`Plane rate limit: retry after ${Math.ceil(ms / 1000)}s`,
					);
				if (throttled === 3)
					throw new TttError(
						"network",
						"Plane rate limit: still throttled after 3 retries",
					);
				throttled++;
				await this.sleep(ms);
				continue;
			}
			if (response.status >= 500 && method === "GET" && transient < 4) {
				await this.sleep(500 * 2 ** transient++);
				continue;
			}
			if (redirectLocation && response.status >= 300 && response.status < 400) {
				const location = response.headers.get("location");
				if (location) return hideToken(location, key) as T;
			}
			let parsed: unknown;
			try {
				parsed = source ? JSON.parse(source) : undefined;
			} catch {
				/* Non-JSON errors go through strict below. */
			}
			if (!response.ok) {
				const problem = parsed as
					| { detail?: unknown; code?: unknown }
					| undefined;
				throw new PlaneHttpError(
					response.status,
					safe(
						typeof problem?.detail === "string"
							? problem.detail
							: source || response.statusText,
					),
					typeof problem?.code === "string" ? safe(problem.code) : undefined,
				);
			}
			if (redirectLocation)
				throw new TttError(
					"refused",
					"Plane attachment detail did not redirect",
				);
			if (source && parsed === undefined && method === "GET")
				throw new TttError(
					"network",
					"Plane returned an invalid JSON response",
				);
			return mapStrings(parsed, (text) => hideToken(text, key)) as T;
		}
	}

	get<T>(path: string, query: Query = {}): Promise<T> {
		return this.call(path, query, "GET");
	}
	post<T = void>(path: string, body: unknown, query: Query = {}): Promise<T> {
		return this.call(path, query, "POST", body);
	}
	patch(path: string, body: unknown): Promise<void> {
		return this.call(path, {}, "PATCH", body);
	}
	location(path: string): Promise<string> {
		return this.call(path, {}, "GET", undefined, true);
	}

	async *pages<T extends { id: string }>(
		path: string,
		query: Query = {},
	): AsyncGenerator<T[]> {
		const seenIds = new Set<string>();
		const seenCursors = new Set<string>();
		let cursor: string | undefined;
		const order = query.order_by ?? "created_at";
		if (order !== "created_at" && order !== "-created_at")
			throw new TttError(
				"internal",
				"Plane cursor traversal needs a cursor-safe order",
			);
		try {
			for (;;) {
				const page = await this.get<CursorPage<T>>(path, {
					per_page: 200,
					...query,
					order_by: order,
					paginate: "cursor",
					cursor,
				});
				if (!Array.isArray(page?.data) || typeof page.has_more !== "boolean")
					throw new TttError(
						"network",
						"Plane cursor response does not prove traversal completeness",
					);
				yield page.data.filter((row) => {
					if (typeof row?.id !== "string" || !row.id)
						throw new TttError("network", "Plane returned a row without an id");
					if (seenIds.has(row.id)) return false;
					seenIds.add(row.id);
					return true;
				});
				if (!page.has_more) return;
				if (!page.next_cursor || seenCursors.has(page.next_cursor))
					throw new TttError("network", "Plane cursor did not advance");
				cursor = page.next_cursor;
				seenCursors.add(cursor);
			}
		} catch (error) {
			if (!cursor) throw error;
			throw new IncompleteTraversal(error);
		}
	}

	async listAll<T extends { id: string }>(
		path: string,
		query?: Query,
	): Promise<T[]> {
		const rows: T[] = [];
		for await (const batch of this.pages<T>(path, query)) rows.push(...batch);
		return rows;
	}

	async *scanOffset<T>(
		path: string,
		query: Query,
		{ max }: { max: number },
	): AsyncGenerator<T[]> {
		const size = 200;
		let offset = 0;
		let scanned = 0;
		for (
			let requests = 0;
			scanned < max && requests < Math.ceil(max / size);
			requests++
		) {
			const page = await this.get<OffsetPage<T>>(path, {
				...query,
				per_page: size,
				offset,
			});
			if (!Array.isArray(page?.data))
				throw new TttError(
					"network",
					"Plane returned an invalid list response",
				);
			yield page.data.slice(0, max - scanned);
			scanned += page.data.length;
			if (page.next === null) return;
			if (!Number.isSafeInteger(page.next) || page.next <= offset)
				throw new TttError("network", "Plane offset did not advance");
			offset = page.next;
		}
	}
}
