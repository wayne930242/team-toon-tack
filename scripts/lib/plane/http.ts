import { TttError } from "../machine/index.js";
import { redactText, registerSecret } from "../machine/redact.js";

export const PLANE_CLOUD = "https://api.plane.so";
export const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
export const ISSUE_KEY = /^[a-z\d][a-z\d_]*-[1-9]\d*$/i;
// Live Plane Cloud requests can exceed 10 s. Writes still never retry.
const REQUEST_TIMEOUT_MS = 30_000;

export interface PlaneScope {
	base_url: string;
	workspace: string;
}

/** One PAT owner and one exact project, pinned by private init. */
export interface PlaneConfig extends PlaneScope {
	project_id: string;
	key: string;
	actor_id: string;
}

export function planeScope(
	workspace: unknown,
	baseUrl = PLANE_CLOUD,
): PlaneScope {
	let base: URL;
	try {
		if (!/^https?:\/\/[^/?#\\\s]+\/?$/i.test(baseUrl)) throw new Error();
		base = new URL(baseUrl);
	} catch {
		throw new TttError(
			"usage",
			"Plane base URL must be an HTTPS origin (HTTP only on loopback).",
		);
	}
	const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(base.hostname);
	if (
		base.username ||
		base.password ||
		(base.protocol !== "https:" && !loopback)
	)
		throw new TttError(
			"usage",
			"Plane base URL must be an HTTPS origin without credentials.",
		);
	if (typeof workspace !== "string" || !/^[a-z\d][a-z\d_-]*$/i.test(workspace))
		throw new TttError("usage", "Invalid Plane workspace slug.");
	return { base_url: base.origin, workspace };
}

export function assertNoPlaneCredential(value: unknown): void {
	const serialized = JSON.stringify(value);
	if (serialized !== undefined && redactText(serialized) !== serialized)
		throw new TttError(
			"refused",
			"Plane refused to expose credential material.",
		);
}

export type Row = Record<string, unknown>;
const invalid = () => new TttError("refused", "Invalid Plane response.");

export function row(value: unknown): Row {
	if (!value || typeof value !== "object" || Array.isArray(value))
		throw invalid();
	return value as Row;
}

export function str(value: unknown): string {
	if (typeof value !== "string" || !value) throw invalid();
	return value;
}

export function optional(value: unknown): string | undefined {
	return typeof value === "string" && value ? value : undefined;
}

export function uuid(value: unknown): string {
	const id = str(value);
	if (!UUID.test(id)) throw invalid();
	return id.toLowerCase();
}

/** Plane can return an assignee as a UUID or as a member object. */
export function assigneeId(value: unknown): string {
	if (value && typeof value === "object" && !Array.isArray(value))
		return uuid((value as { id?: unknown }).id);
	return uuid(value);
}

export function rows(value: unknown): Row[] {
	if (!Array.isArray(value)) throw invalid();
	return value.map(row);
}

export class PlaneHttpError extends Error {
	readonly errorCode?: "refused";

	constructor(
		method: string,
		readonly status: number,
	) {
		super(
			`Plane ${method} failed (HTTP ${status})${method === "GET" ? "" : "; check the issue before retrying"}.`,
		);
		if (status < 400) this.errorCode = "refused";
	}
}

export class PlaneHttp {
	readonly #key: string;

	constructor(
		readonly scope: PlaneScope,
		key: string | undefined,
	) {
		registerSecret(key);
		if (!key || !/^[\x21-\x7e]{8,}$/.test(key))
			throw new TttError(
				"auth",
				"Set PLANE_API_KEY to a valid Plane personal API key.",
			);
		this.#key = key;
	}

	async json(
		method: "GET" | "PATCH" | "POST",
		segments: string[],
		body?: Row,
		params?: URLSearchParams,
	): Promise<unknown> {
		if (!segments.every((segment) => /^[-a-z\d_]+$/i.test(segment)))
			throw new TttError("usage", "Invalid Plane API path.");
		const url = new URL(`/api/v1/${segments.join("/")}/`, this.scope.base_url);
		if (params) url.search = params.toString();
		const outgoing = JSON.stringify(body);
		if (
			redactText(url.href) !== url.href ||
			(outgoing !== undefined && redactText(outgoing) !== outgoing)
		)
			throw new TttError(
				"refused",
				"Plane refuses to send credentials in a URL or body.",
			);
		let response: Response;
		try {
			response = await fetch(url, {
				method,
				headers: {
					"X-API-Key": this.#key,
					...(body ? { "Content-Type": "application/json" } : {}),
				},
				body: outgoing,
				redirect: "manual",
				signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
			});
		} catch {
			throw new TttError(
				"network",
				method === "GET"
					? "Plane read failed."
					: "Plane write outcome unknown; read the issue before retrying.",
			);
		}
		if (!response.ok) {
			await response.body?.cancel();
			throw new PlaneHttpError(method, response.status);
		}
		if (response.status === 204) return undefined;
		let data: unknown;
		try {
			data = await response.json();
		} catch {
			throw new TttError(
				"refused",
				method === "GET"
					? "Invalid Plane JSON response."
					: "Invalid Plane write response; read the issue before retrying.",
			);
		}
		assertNoPlaneCredential(data);
		return data;
	}

	async *pages(segments: string[]): AsyncGenerator<Row[]> {
		const query = new URLSearchParams();
		const seen = new Set<string>();
		for (;;) {
			const data = await this.json("GET", segments, undefined, query);
			if (Array.isArray(data) && !seen.size) {
				yield rows(data);
				return;
			}
			const page = row(data);
			if (typeof page.next_page_results !== "boolean") throw invalid();
			yield rows(page.results);
			if (!page.next_page_results) return;
			const cursor = str(page.next_cursor);
			if (seen.has(cursor))
				throw new TttError("refused", "Repeated Plane pagination cursor.");
			seen.add(cursor);
			query.set("cursor", cursor);
		}
	}

	async list(segments: string[]): Promise<Row[]> {
		const result: Row[] = [];
		for await (const page of this.pages(segments)) result.push(...page);
		return result;
	}
}
