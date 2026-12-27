/**
 * How a forge adapter reaches its host's REST API. The `cli` transport runs
 * the platform's own CLI (`gh api`, `glab api`), so ttt never reads the token: the CLI
 * holds the login. Each request answers its HTTP status and decoded body;
 * a request that got no HTTP answer (CLI missing, not logged in) throws.
 */
import { spawn } from "node:child_process";
import { TttError } from "../../machine/index.js";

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

/**
 * The forge's message in an error body, if it has one: GitHub's and
 * GitLab's `message`, or GitLab's `error` (and its description).
 */
export function forgeMessage(body: unknown): string | undefined {
	if (!body || typeof body !== "object") return undefined;
	const { message, error, error_description } = body as Record<string, unknown>;
	if (typeof message === "string") return message;
	if (message && typeof message === "object") return JSON.stringify(message);
	if (typeof error === "string") {
		return typeof error_description === "string"
			? `${error}: ${error_description}`
			: error;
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

/**
 * Every item of a paged list: `per_page=100&page=n` until a short page.
 * `listOf` takes the items out of an answer that is not a plain list.
 */
export async function fetchAllPages<T>(
	transport: ForgeTransport,
	path: string,
	what: string,
	options: {
		pageSize?: number;
		until?: (items: T[]) => boolean;
		listOf?: (body: unknown) => unknown;
	} = {},
): Promise<T[]> {
	const pageSize = options.pageSize ?? 100;
	const separator = path.includes("?") ? "&" : "?";
	const items: T[] = [];
	for (let page = 1; ; page++) {
		const response = await transport.request(
			"GET",
			`${path}${separator}per_page=${pageSize}&page=${page}`,
		);
		const answer = expectOk(response, what, transport.forge);
		const body = options.listOf ? options.listOf(answer) : answer;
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
	dropEnv: readonly string[],
): Promise<CliRun> {
	const env = { ...process.env };
	for (const name of dropEnv) delete env[name];
	return new Promise((resolve) => {
		const child = spawn(command, args, {
			env,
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

/** What a platform CLI transport differs in. */
interface CliFlavor {
	forge: string;
	/** The CLI's command */
	command: string;
	/** Where to install it */
	install: string;
	/** Extra arguments before the path (glab: the JSON content type) */
	extraArgs: string[];
	/** The CLI says it has no login, from its stderr or the answer */
	loggedOut(run: CliRun, response: ForgeResponse | null): boolean;
}

/**
 * A transport through a platform CLI's `api` command:
 * `<cli> api --hostname <host> --include -X <method> <path>`, the body on
 * stdin. The CLI keeps the token; ttt never sees it.
 */
class CliTransport implements ForgeTransport {
	readonly forge: string;

	constructor(
		readonly host: string,
		private readonly flavor: CliFlavor,
		/** Variables kept from the CLI: tokens it would use over its login */
		private readonly dropEnv: readonly string[] = [],
	) {
		this.forge = flavor.forge;
	}

	async request(
		method: string,
		path: string,
		body?: unknown,
	): Promise<ForgeResponse> {
		const { command } = this.flavor;
		const args = [
			"api",
			"--hostname",
			this.host,
			"--include",
			"-X",
			method,
			...this.flavor.extraArgs,
			path,
		];
		if (body !== undefined) args.push("--input", "-");
		const run = await runCli(
			command,
			args,
			body === undefined ? undefined : JSON.stringify(body),
			this.dropEnv,
		);
		const login = `${command} auth login --hostname ${this.host}`;
		if (run.missing) {
			// The CLI holds the token: without it there is no credential
			throw new TttError(
				"auth",
				`${this.forge} CLI (${command}) is not installed or not on PATH. Install it from ${this.flavor.install}, then run '${login}'.`,
			);
		}
		const response = parseIncluded(run.stdout);
		if (this.flavor.loggedOut(run, response)) {
			throw new TttError(
				"auth",
				`${command} is not logged in to ${this.host}: run '${login}'.`,
			);
		}
		if (response) return response;
		const detail = run.stderr.trim().split("\n")[0] || "no output";
		// No HTTP answer at all: the request never reached the forge
		throw new TttError(
			"network",
			`${command} api failed (exit ${run.code}): ${detail}`,
		);
	}
}

/** The `gh` transport (GitHub, GitHub Enterprise). */
export class GhCliTransport extends CliTransport {
	constructor(host: string, dropEnv: readonly string[] = []) {
		super(
			host,
			{
				forge: "GitHub",
				command: "gh",
				install: "https://cli.github.com",
				extraArgs: [],
				loggedOut: (run, response) =>
					!response &&
					/gh auth login|not logged in|authentication/i.test(run.stderr),
			},
			dropEnv,
		);
	}
}

/**
 * The `glab` transport (GitLab, self-managed GitLab). glab sends a request
 * without a valid token, so no login is a 401 from the host. The body is
 * JSON, said in a header: GitLab reads a body by its content type.
 */
export class GlabCliTransport extends CliTransport {
	constructor(host: string, dropEnv: readonly string[] = []) {
		super(
			host,
			{
				forge: "GitLab",
				command: "glab",
				install: "https://gitlab.com/gitlab-org/cli",
				extraArgs: ["-H", "Content-Type: application/json"],
				loggedOut: (run, response) =>
					response
						? response.status === 401
						: /glab auth login|not authenticated|no token/i.test(run.stderr),
			},
			dropEnv,
		);
	}
}
