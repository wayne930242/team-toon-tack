/**
 * How a forge adapter reaches its host's REST API. The `cli` transport runs
 * the platform's own CLI (`gh api`), so ttt never reads the token: the CLI
 * holds the login. Each request answers its HTTP status and decoded body;
 * a request that got no HTTP answer (CLI missing, not logged in) throws.
 */
import { spawn } from "node:child_process";

export interface ForgeResponse {
	status: number;
	body: unknown;
}

export interface ForgeTransport {
	/** The forge's name in messages (GitHub, GitLab) */
	readonly forge: string;
	/** The host the transport talks to (github.com, a GitHub Enterprise host) */
	readonly host: string;
	/** One request; `path` is relative to the API root, query included */
	request(method: string, path: string, body?: unknown): Promise<ForgeResponse>;
}

/** An HTTP answer that is not a success, with the forge's own message. */
export class ForgeHttpError extends Error {
	constructor(
		readonly status: number,
		message: string,
	) {
		super(message);
		this.name = "ForgeHttpError";
	}
}

/** The forge's message in an error body, if it has one. */
export function forgeMessage(body: unknown): string | undefined {
	if (body && typeof body === "object" && "message" in body) {
		const message = (body as { message: unknown }).message;
		if (typeof message === "string") return message;
	}
	return undefined;
}

/** Throws a ForgeHttpError for any answer outside 2xx, naming `forge`. */
export function expectOk(
	response: ForgeResponse,
	what: string,
	forge: string,
): unknown {
	if (response.status >= 200 && response.status < 300) return response.body;
	const message = forgeMessage(response.body);
	throw new ForgeHttpError(
		response.status,
		`${forge} API error (${response.status}) ${what}${message ? `: ${message}` : ""}`,
	);
}

/** Every item of a paged list: `per_page=100&page=n` until a short page. */
export async function fetchAllPages<T>(
	transport: ForgeTransport,
	path: string,
	what: string,
	options: { pageSize?: number; until?: (items: T[]) => boolean } = {},
): Promise<T[]> {
	const pageSize = options.pageSize ?? 100;
	const separator = path.includes("?") ? "&" : "?";
	const items: T[] = [];
	for (let page = 1; ; page++) {
		const response = await transport.request(
			"GET",
			`${path}${separator}per_page=${pageSize}&page=${page}`,
		);
		const body = expectOk(response, what, transport.forge);
		if (!Array.isArray(body)) {
			throw new Error(
				`${transport.forge} API answered ${what} with a non-list body.`,
			);
		}
		items.push(...(body as T[]));
		if (body.length < pageSize || options.until?.(items)) return items;
	}
}

interface CliRun {
	code: number | null;
	stdout: string;
	stderr: string;
	missing: boolean;
}

function runCli(
	command: string,
	args: string[],
	input: string | undefined,
): Promise<CliRun> {
	return new Promise((resolve) => {
		const child = spawn(command, args, {
			stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
		});
		// Bytes, decoded once at the end: a multibyte character split across
		// two pipe chunks would otherwise become U+FFFD
		const out: Buffer[] = [];
		const err: Buffer[] = [];
		child.stdout?.on("data", (chunk: Buffer) => out.push(chunk));
		child.stderr?.on("data", (chunk: Buffer) => err.push(chunk));
		const text = (chunks: Buffer[]) => Buffer.concat(chunks).toString("utf8");
		child.on("error", (error: NodeJS.ErrnoException) => {
			resolve({
				code: null,
				stdout: text(out),
				stderr: text(err) || error.message,
				missing: error.code === "ENOENT",
			});
		});
		child.on("close", (code) => {
			resolve({ code, stdout: text(out), stderr: text(err), missing: false });
		});
		// A CLI that is missing or exits early closes stdin: that is reported
		// by the run, not as an unhandled pipe error
		child.stdin?.on("error", () => {});
		child.stdin?.end(input);
	});
}

/** `HTTP/2.0 404 Not Found` headers, a blank line, then the body. */
function parseIncluded(stdout: string): ForgeResponse | null {
	const status = /^HTTP\/[\d.]+ (\d{3})/.exec(stdout);
	if (!status) return null;
	const split = /\r?\n\r?\n/.exec(stdout);
	const text = split ? stdout.slice(split.index + split[0].length) : "";
	let body: unknown = null;
	if (text.trim()) {
		try {
			body = JSON.parse(text);
		} catch {
			body = text;
		}
	}
	return { status: Number(status[1]), body };
}

/**
 * The `gh` transport: `gh api --hostname <host> --include -X <method> <path>`,
 * the body on stdin. gh keeps the token; ttt never sees it.
 */
export class GhCliTransport implements ForgeTransport {
	readonly forge = "GitHub";

	constructor(readonly host: string) {}

	async request(
		method: string,
		path: string,
		body?: unknown,
	): Promise<ForgeResponse> {
		const args = [
			"api",
			"--hostname",
			this.host,
			"--include",
			"-X",
			method,
			path,
		];
		if (body !== undefined) args.push("--input", "-");
		const run = await runCli(
			"gh",
			args,
			body === undefined ? undefined : JSON.stringify(body),
		);
		if (run.missing) {
			throw new Error(
				`GitHub CLI (gh) is not installed or not on PATH. Install it from https://cli.github.com, then run 'gh auth login --hostname ${this.host}'.`,
			);
		}
		const response = parseIncluded(run.stdout);
		if (response) return response;
		if (/gh auth login|not logged in|authentication/i.test(run.stderr)) {
			throw new Error(
				`gh is not logged in to ${this.host}: run 'gh auth login --hostname ${this.host}'.`,
			);
		}
		const detail = run.stderr.trim().split("\n")[0] || "no output";
		throw new Error(`gh api failed (exit ${run.code}): ${detail}`);
	}
}
