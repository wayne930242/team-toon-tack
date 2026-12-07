import { request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { request as httpsRequest } from "node:https";
import { TttError } from "../machine/index.js";
import { registerSecret } from "../machine/redact.js";
import { ForgeHttpError } from "./forge/transport.js";
import type { ForgejoRepo } from "./forgejo-config.js";

type Method = "GET" | "POST" | "PATCH" | "DELETE";

const PAGE_SIZE = 50;
const MAX_PAGES = 100;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 20_000;
const API_SEGMENT = /^[A-Za-z0-9_.-]+$/;

function malformed(): TttError {
	return new TttError(
		"network",
		"Forgejo returned an invalid HTTP response; check the source before repeating a write.",
	);
}

function requireAllowedMethod(method: Method): void {
	// Preserve Go strconv.ParseBool's spellings from Forge's old environment gate.
	switch (process.env.FORGE_READ_ONLY) {
		case undefined:
		case "":
		case "0":
		case "f":
		case "F":
		case "false":
		case "False":
		case "FALSE":
			return;
		case "1":
		case "t":
		case "T":
		case "true":
		case "True":
		case "TRUE":
			if (method === "GET") return;
			throw new TttError("refused", "FORGE_READ_ONLY blocks Forgejo writes.");
		default:
			throw new TttError(
				"usage",
				"Invalid FORGE_READ_ONLY; use true or false.",
			);
	}
}

interface HttpResponse {
	status: number;
	headers: IncomingHttpHeaders;
	body: string;
}

function requestOnce(
	url: URL,
	method: Method,
	token: string,
	expected: number,
	body: unknown,
): Promise<HttpResponse> {
	const send = url.protocol === "https:" ? httpsRequest : httpRequest;
	const payload = body === undefined ? undefined : JSON.stringify(body);
	const failed = () =>
		new TttError(
			"network",
			"Forgejo request did not complete; check the source before repeating a write.",
		);
	return new Promise((resolve, reject) => {
		const request = send(
			url,
			{
				method,
				// A direct, single-use socket: no proxy, redirect handling or retry.
				agent: false,
				maxHeaderSize: 16 * 1024,
				rejectUnauthorized: true,
				signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
				headers: {
					Accept: "application/json",
					...(payload === undefined
						? {}
						: {
								"Content-Type": "application/json",
								"Content-Length": Buffer.byteLength(payload),
							}),
				},
			},
			(response) => {
				const status = response.statusCode;
				response.on("error", () => reject(failed()));
				if (status === undefined) {
					reject(malformed());
					response.destroy();
					return;
				}
				// Never consume or echo error bodies or redirect targets.
				if (status !== expected) {
					resolve({ status, headers: response.headers, body: "" });
					response.destroy();
					return;
				}
				const chunks: Buffer[] = [];
				let size = 0;
				response.on("data", (chunk: Buffer) => {
					size += chunk.byteLength;
					if (size > MAX_RESPONSE_BYTES) {
						reject(malformed());
						response.destroy();
						return;
					}
					chunks.push(chunk);
				});
				response.on("end", () => {
					if (!response.complete) {
						reject(failed());
						return;
					}
					resolve({
						status,
						headers: response.headers,
						body: Buffer.concat(chunks, size).toString("utf8"),
					});
				});
			},
		);
		request.on("error", () => reject(failed()));
		request.on("close", () => reject(failed()));
		// NODE_DEBUG=https can print the connection options before TLS setup.
		request.setHeader("Authorization", `token ${token}`);
		request.end(payload);
	});
}

/** REST API v1 on the configured origin; the token travels only in Authorization. */
export class ForgejoTransport {
	constructor(private readonly repo: ForgejoRepo) {}

	private async included(
		method: Method,
		endpoint: string,
		expected: number,
		body?: unknown,
		page?: number,
	): Promise<{ value: unknown; headers: IncomingHttpHeaders }> {
		const token = process.env.FORGEJO_TOKEN;
		if (!token)
			throw new TttError(
				"auth",
				"Forgejo needs FORGEJO_TOKEN in the calling environment.",
			);
		registerSecret(token);
		if (/[^!-~]/.test(token))
			throw new TttError("auth", "Invalid FORGEJO_TOKEN.");
		requireAllowedMethod(method);
		if (
			(endpoint !== "user" &&
				!endpoint.startsWith(`repos/${this.repo.project}/`)) ||
			!endpoint
				.split("/")
				.every(
					(part) => API_SEGMENT.test(part) && part !== "." && part !== "..",
				)
		)
			throw new TttError("refused", "Invalid Forgejo API path.");

		// forgejoRepoOf validated and normalized the private workspace origin.
		const url = new URL(`/api/v1/${endpoint}`, this.repo.origin);
		if (page !== undefined) {
			url.searchParams.set("limit", String(PAGE_SIZE));
			url.searchParams.set("page", String(page));
		}
		const parsed = await requestOnce(url, method, token, expected, body);
		if (parsed.status < 200 || (parsed.status >= 300 && parsed.status < 400)) {
			throw new TttError(
				"refused",
				`Forgejo returned an unexpected HTTP status (${parsed.status}); redirects are disabled.`,
			);
		}
		if (parsed.status >= 400) {
			throw new ForgeHttpError(
				parsed.status,
				`Forgejo API refused ${method} (HTTP ${parsed.status}).`,
			);
		}
		if (parsed.status !== expected) throw malformed();
		let value: unknown = null;
		if (expected !== 204) {
			try {
				value = JSON.parse(parsed.body);
			} catch {
				throw malformed();
			}
		} else if (parsed.body.trim()) {
			throw malformed();
		}
		return { value, headers: parsed.headers };
	}

	async request(
		method: Method,
		endpoint: string,
		expected: number,
		body?: unknown,
	): Promise<unknown> {
		return (await this.included(method, endpoint, expected, body)).value;
	}

	/** Generate each page locally. Server URLs are only checked as pagination metadata. */
	async list<T>(
		endpoint: string,
		decode: (value: unknown) => T,
		id: (item: T) => number,
	): Promise<T[]> {
		const items: T[] = [];
		const seen = new Set<number>();
		for (let page = 1; page <= MAX_PAGES; page++) {
			const { value, headers } = await this.included(
				"GET",
				endpoint,
				200,
				undefined,
				page,
			);
			if (!Array.isArray(value) || value.length > PAGE_SIZE) throw malformed();
			for (const raw of value) {
				const item = decode(raw);
				const key = id(item);
				if (seen.has(key)) throw malformed();
				seen.add(key);
				items.push(item);
			}
			const link = headers.link;
			const next = this.nextPage(
				Array.isArray(link) ? link.join(",") : link,
				endpoint,
				page,
			);
			const total = headers["x-total-count"];
			if (Array.isArray(total)) throw malformed();
			if (
				total !== undefined &&
				(!/^\d+$/.test(total) ||
					!Number.isSafeInteger(Number(total)) ||
					items.length > Number(total))
			)
				throw malformed();
			if (
				next &&
				(!value.length ||
					(total !== undefined && items.length === Number(total)))
			)
				throw malformed();
			if (total !== undefined && items.length === Number(total)) return items;
			if (!next && total === undefined && value.length < PAGE_SIZE)
				return items;
			if (!value.length) throw malformed();
		}
		throw new TttError(
			"refused",
			"Forgejo result exceeded the pagination limit; no complete read was verified.",
		);
	}

	private nextPage(
		link: string | undefined,
		endpoint: string,
		page: number,
	): boolean {
		if (link === undefined) return false;
		let next = false;
		for (const part of link.split(",")) {
			const match = /^\s*<([^<>]+)>;\s*rel="(next|prev|first|last)"\s*$/.exec(
				part,
			);
			if (!match) throw malformed();
			let url: URL;
			try {
				url = new URL(match[1]);
			} catch {
				throw malformed();
			}
			const namedPage = url.searchParams.get("page") ?? "";
			if (
				url.origin !== this.repo.origin ||
				url.username ||
				url.password ||
				url.hash ||
				url.pathname.toLowerCase() !== `/api/v1/${endpoint}`.toLowerCase() ||
				[...url.searchParams.keys()].sort().join(",") !== "limit,page" ||
				url.searchParams.get("limit") !== String(PAGE_SIZE) ||
				!/^[1-9]\d*$/.test(namedPage) ||
				!Number.isSafeInteger(Number(namedPage))
			)
				throw malformed();
			if (match[2] === "next") {
				if (next || Number(namedPage) !== page + 1) throw malformed();
				next = true;
			}
		}
		return next;
	}
}
