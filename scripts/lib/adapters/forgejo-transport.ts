import { execFile } from "node:child_process";
import { delimiter, isAbsolute } from "node:path";
import { TttError } from "../machine/index.js";
import { registerSecret } from "../machine/redact.js";
import { ForgeHttpError } from "./forge/transport.js";
import type { ForgejoRepo } from "./forgejo-config.js";

type Method = "GET" | "POST" | "PATCH" | "DELETE";
interface IncludedResponse {
	status: number;
	headers: Map<string, string>;
	body: string;
}

function malformed(): TttError {
	return new TttError(
		"network",
		"Forgejo CLI returned an invalid HTTP response.",
	);
}

function parseIncluded(stdout: string): IncludedResponse {
	const separator = /\r?\n\r?\n/.exec(stdout);
	if (!separator) throw malformed();
	const [line, ...headerLines] = stdout
		.slice(0, separator.index)
		.split(/\r?\n/);
	const status = /^HTTP\/\d(?:\.\d)? ([1-5]\d{2})(?: [^\r\n]*)?$/.exec(line);
	if (!status) throw malformed();
	const headers = new Map<string, string>();
	for (const raw of headerLines) {
		const header = /^([\w-]+):\s*([^\r\n]*)$/.exec(raw);
		if (!header) throw malformed();
		const key = header[1].toLowerCase();
		// Preserve duplicates so the pagination validator cannot miss conflicting metadata.
		headers.set(
			key,
			[headers.get(key), header[2].trim()]
				.filter((v) => v !== undefined)
				.join(","),
		);
	}
	return {
		status: Number(status[1]),
		headers,
		body: stdout.slice(separator.index + separator[0].length),
	};
}

const PAGE_SIZE = 50;
const MAX_PAGES = 100;

/** Only the trusted executable receives the configured credential, and only in its environment. */
export class ForgejoTransport {
	constructor(private readonly repo: ForgejoRepo) {}

	private async included(
		method: Method,
		endpoint: string,
		expected: number,
		body?: unknown,
	): Promise<{ value: unknown; headers: Map<string, string> }> {
		const token = process.env.FORGEJO_TOKEN;
		if (!token)
			throw new TttError(
				"auth",
				"Forgejo needs FORGEJO_TOKEN in the calling environment.",
			);
		registerSecret(token);
		const override = process.env.TTT_FORGE_PATH;
		if (override !== undefined && !isAbsolute(override)) {
			throw new TttError(
				"usage",
				"TTT_FORGE_PATH must name an absolute executable path.",
			);
		}
		const searchPath = (process.env.PATH ?? "")
			.split(delimiter)
			.filter(isAbsolute)
			.join(delimiter);
		if (!override && !searchPath) {
			throw new TttError(
				"auth",
				"Forge CLI needs an absolute PATH entry or TTT_FORGE_PATH.",
			);
		}
		const env: NodeJS.ProcessEnv = { PATH: searchPath, FORGE_TOKEN: token };
		for (const key of [
			"FORGE_READ_ONLY",
			"SSL_CERT_FILE",
			"SSL_CERT_DIR",
		] as const) {
			if (process.env[key] !== undefined) env[key] = process.env[key];
		}
		const args = [
			"--forge-type",
			"forgejo",
			"--host",
			this.repo.origin,
			"--repo",
			this.repo.project,
			"api",
			"--method",
			method,
			"--include",
			"--no-redirect",
			...(body === undefined ? [] : ["--input", "-"]),
			endpoint,
		];
		const run = await new Promise<{ code: number; out: string }>(
			(resolve, reject) => {
				const child = execFile(
					override ?? "forge",
					args,
					{
						env,
						maxBuffer: 4 * 1024 * 1024,
						timeout: 20_000,
						windowsHide: true,
					},
					(error, out) => {
						if (!error || typeof error.code === "number") {
							resolve({ code: error ? Number(error.code) : 0, out });
							return;
						}
						reject(
							error.code === "ENOENT"
								? new TttError(
										"auth",
										"Forge CLI is unavailable; put forge on PATH or set TTT_FORGE_PATH.",
									)
								: new TttError(
										"network",
										"Forge CLI did not complete; check the source before repeating a write.",
									),
						);
					},
				);
				// An early refusal may close the pipe without reading; the exit and response decide.
				child.stdin?.on("error", () => {});
				child.stdin?.end(body === undefined ? undefined : JSON.stringify(body));
			},
		);
		const parsed = parseIncluded(run.out);
		if (parsed.status < 200 || (parsed.status >= 300 && parsed.status < 400)) {
			throw new TttError(
				"refused",
				`Forgejo returned an unexpected HTTP status (${parsed.status}); redirects are disabled.`,
			);
		}
		if (parsed.status >= 400) {
			// Forge may exit nonzero for HTTP failures, notably 404. Never echo the response.
			throw new ForgeHttpError(
				parsed.status,
				`Forgejo API refused ${method} (HTTP ${parsed.status}).`,
			);
		}
		if (run.code !== 0 || parsed.status !== expected) throw malformed();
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
				`${endpoint}?limit=${PAGE_SIZE}&page=${page}`,
				200,
			);
			if (!Array.isArray(value) || value.length > PAGE_SIZE) throw malformed();
			for (const raw of value) {
				const item = decode(raw);
				const key = id(item);
				if (seen.has(key)) throw malformed();
				seen.add(key);
				items.push(item);
			}
			const next = this.nextPage(headers.get("link"), endpoint, page);
			const total = headers.get("x-total-count");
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
