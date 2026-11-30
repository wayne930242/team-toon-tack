/**
 * The machine interface every command shares: the exit-code table, and the
 * `--json` envelope written to stdout once, when the process exits.
 *
 * A command records its outcome here: `result(data)` on success, `fail` or
 * `markFailed` on a failure, `reportError` for a thrown error. Text mode
 * keeps every message it printed and only takes the exit code from the
 * table; `--json` mode sends all text to stderr and writes
 * `{"v":1,"command":...,"ok":...}` to stdout.
 */
import { writeSync } from "node:fs";
import { redactText, serializeDocument } from "./redact.js";

export const EXIT_CODES = {
	ok: 0,
	internal: 1,
	usage: 2,
	refused: 3,
	needs_confirmation: 4,
	auth: 5,
	network: 6,
	not_found: 7,
	conflict: 8,
} as const;

export type ErrorCode = Exclude<keyof typeof EXIT_CODES, "ok">;
export type Details = Record<string, unknown>;

export interface MachineError {
	code: ErrorCode;
	message: string;
	details?: Details;
}

export type Envelope =
	| { v: 1; command: string; ok: true; data: unknown }
	| { v: 1; command: string; ok: false; error: MachineError };

/** An error that names its code in the table. */
export class TttError extends Error {
	constructor(
		readonly errorCode: ErrorCode,
		message: string,
		readonly details?: Details,
	) {
		super(message);
		this.name = "TttError";
	}
}

interface State {
	command: string;
	json: boolean;
	help: boolean;
	data?: unknown;
	/** A pre-3.22 `--json` document, printed as it was instead of the envelope */
	legacy?: unknown;
	error?: MachineError;
	/** Text the command printed for stdout (JSON mode sends it to stderr) */
	text: string[];
	/** The last error lines it printed, for a failure it did not record */
	lastError: string[];
}

const state: State = {
	command: "",
	json: false,
	help: false,
	text: [],
	lastError: [],
};

export function isJsonMode(): boolean {
	return state.json;
}

/** Whether a step may ask: never in JSON mode, never without a terminal. */
export function canPrompt(): boolean {
	return !state.json && process.stdin.isTTY === true;
}

/** Record the command's result: the envelope's `data`. */
export function result(data: unknown): void {
	state.data = data;
}

/**
 * The document a command's `--json` printed before the envelope existed
 * (`config paths`, `label list`, `init`): printed as it was, on success, so
 * programs that read it keep working. Outside JSON mode (a script run
 * directly with its own `--json`) it is printed at once.
 */
export function legacyResult(doc: unknown): void {
	if (!state.json) {
		console.log(JSON.stringify(doc));
		return;
	}
	state.legacy = doc;
	state.data = doc;
}

/** Record a failure without printing or exiting: the exit code follows it. */
export function markFailed(
	code: ErrorCode,
	message: string,
	details?: Details,
): void {
	state.error = { code, message, ...(details ? { details } : {}) };
	process.exitCode = EXIT_CODES[code];
}

/** Print `message` to stderr, record the failure, and exit with its code. */
export function fail(
	code: ErrorCode,
	message: string,
	details?: Details,
): never {
	if (message) console.error(message);
	return exitAs(code, message, details);
}

/**
 * Record the failure (its message already printed) and exit with its code.
 * Without `message`, the envelope takes the last error lines printed.
 */
export function exitAs(
	code: ErrorCode,
	message?: string,
	details?: Details,
): never {
	markFailed(
		code,
		message ??
			(state.lastError.join("\n").trim() || `exit ${EXIT_CODES[code]}`),
		details,
	);
	process.exit(EXIT_CODES[code]);
}

/**
 * What an HTTP status means in the table: 6 only for a rate limit, a
 * timeout, or a server error; any other 4xx the tracker answered is a
 * refusal.
 */
function statusCode(status: number, absent: boolean): ErrorCode {
	if (status === 401 || status === 403) return "auth";
	if (status === 404 || status === 410 || absent) return "not_found";
	if (status === 409 || status === 412) return "conflict";
	if (status === 408 || status === 429 || status >= 500) return "network";
	return "refused";
}

/** A write that failed: its message, and what the error means in the table. */
export interface FailedWrite {
	success: false;
	error: string;
	errorCode: ErrorCode;
}

/** The result of a write that threw `error`, keeping its code. */
export function failedWrite(error: unknown): FailedWrite {
	const { code, message } = classify(error);
	return { success: false, error: message, errorCode: code };
}

/**
 * The order in which a batch's failed items decide its exit: the first code
 * any item has. A blocked credential or connection stops every item, so it
 * comes first; a single ticket's state comes last.
 */
export const BATCH_PRECEDENCE: readonly ErrorCode[] = [
	"auth",
	"network",
	"internal",
	"conflict",
	"not_found",
	"refused",
	"usage",
	"needs_confirmation",
];

/** The exit code of a batch whose failed items have `codes`. */
export function batchCode(codes: Iterable<ErrorCode>): ErrorCode {
	const present = new Set(codes);
	return BATCH_PRECEDENCE.find((code) => present.has(code)) ?? "internal";
}

/** The code of a write result that failed: its own, else a refusal. */
export function writeErrorCode(write: { errorCode?: ErrorCode }): ErrorCode {
	return write.errorCode ?? "refused";
}

function errorCodeOf(error: unknown): ErrorCode | undefined {
	const code = (error as { errorCode?: unknown } | null)?.errorCode;
	return typeof code === "string" && code in EXIT_CODES && code !== "ok"
		? (code as ErrorCode)
		: undefined;
}

const NETWORK_CODES = new Set([
	"ECONNREFUSED",
	"ECONNRESET",
	"ENOTFOUND",
	"EAI_AGAIN",
	"ETIMEDOUT",
	"EPIPE",
	"ENETUNREACH",
	"EHOSTUNREACH",
	"UND_ERR_CONNECT_TIMEOUT",
	"ConnectionRefused",
	"FailedToOpenSocket",
]);

/** The Linear SDK's error types, by what they mean here. */
const LINEAR_TYPES: Record<string, ErrorCode> = {
	AuthenticationError: "auth",
	Forbidden: "auth",
	FeatureNotAccessible: "auth",
	UsageLimitExceeded: "network",
	Ratelimited: "network",
	NetworkError: "network",
	InternalError: "network",
	LockTimeout: "conflict",
	InvalidInput: "refused",
	GraphqlError: "refused",
	UserError: "refused",
};

/** `error` and what it wraps: its cause, and the Linear SDK's raw error. */
function chain(error: unknown): Record<string, unknown>[] {
	const links: Record<string, unknown>[] = [];
	let link: unknown = error;
	while (link && typeof link === "object" && links.length < 5) {
		const current = link as Record<string, unknown>;
		if (links.includes(current)) break;
		links.push(current);
		link = current.cause ?? current.raw;
	}
	return links;
}

/** The HTTP status an error carries: its own, or its response's. */
function statusOf(links: Record<string, unknown>[]): number | undefined {
	for (const link of links) {
		const response = link.response as { status?: unknown } | undefined;
		for (const status of [link.status, link.statusCode, response?.status]) {
			if (typeof status === "number" && status >= 400 && status < 600)
				return status;
		}
	}
	return undefined;
}

/** The system error code (ECONNRESET, ENOENT, ...) an error carries. */
function errnoOf(links: Record<string, unknown>[]): string | undefined {
	for (const link of links) {
		if (typeof link.code === "string") return link.code;
	}
	return undefined;
}

/**
 * What a thrown error means in the table, the one place that decides it:
 * an error naming its own code (a rule ttt applies) keeps it; then the HTTP
 * status any tracker answered (forge, Trello, Linear); then the Linear
 * error type of a GraphQL answer without one; then a connection error, a
 * missing file, an argument-parse error. Anything else is internal.
 */
export function classify(error: unknown): MachineError {
	const message =
		error instanceof Error ? error.message : String(error ?? "error");
	const own = errorCodeOf(error);
	if (own) {
		const details = (error as { details?: Details }).details;
		return { code: own, message, ...(details ? { details } : {}) };
	}
	const links = chain(error);
	const absent = links.some((link) => link.absent === true);
	const status = statusOf(links);
	// Only a type the answer named (a GraphQL error's extensions.type): the
	// Linear SDK guesses one from the status when there is none, which the
	// status table decides better
	const named = (error as { errors?: { type?: unknown }[] } | null)?.errors?.[0]
		?.type;
	const linearType =
		typeof named === "string" && Object.hasOwn(LINEAR_TYPES, named)
			? LINEAR_TYPES[named]
			: undefined;
	// A GraphQL error comes as 400 or 200: its type says more than the status
	if (status !== undefined && !(status === 400 && linearType)) {
		return { code: statusCode(status, absent), message };
	}
	if (linearType) return { code: linearType, message };
	const errno = errnoOf(links);
	if (errno && NETWORK_CODES.has(errno)) return { code: "network", message };
	if (errno === "ENOENT") return { code: "not_found", message };
	// node:util parseArgs: an unknown option, a missing value, a stray word
	if (errno?.startsWith("ERR_PARSE_ARGS_")) return { code: "usage", message };
	if (
		links.some((link) => link instanceof TypeError) &&
		/fetch failed/i.test(message)
	) {
		return { code: "network", message };
	}
	return { code: "internal", message };
}

/**
 * A command's catch-all: print the error's message as before, record what
 * it means, and set the exit code. The process then exits on its own.
 */
export function reportError(error: unknown, prefix = ""): void {
	const classified = classify(error);
	console.error(`${prefix}${describeError(error)}`);
	markFailed(classified.code, classified.message, classified.details);
}

/** The code an exit status stands for. */
export function codeOfExit(status: number): ErrorCode {
	const entry = Object.entries(EXIT_CODES).find(([, n]) => n === status);
	return entry && entry[0] !== "ok" ? (entry[0] as ErrorCode) : "internal";
}

/** The one document `--json` writes, for a process exiting with `status`. */
export function envelopeFor(status: number): Envelope {
	const command = state.command;
	if (state.error) {
		// What the command did before it failed stays readable
		const error =
			state.data === undefined
				? state.error
				: {
						...state.error,
						details: { ...state.error.details, result: state.data },
					};
		return { v: 1, command, ok: false, error };
	}
	if (status !== 0) {
		const message = state.lastError.join("\n").trim() || `exit ${status}`;
		return {
			v: 1,
			command,
			ok: false,
			error: {
				code: codeOfExit(status),
				message,
				...(state.data !== undefined
					? { details: { result: state.data } }
					: {}),
			},
		};
	}
	if (state.data !== undefined) {
		return { v: 1, command, ok: true, data: state.data };
	}
	if (state.help) {
		return {
			v: 1,
			command,
			ok: true,
			data: { help: state.text.join("\n").trim() },
		};
	}
	return {
		v: 1,
		command,
		ok: false,
		error: {
			code: "internal",
			message: `ttt ${command} finished without a result.`,
		},
	};
}

/**
 * What an error says on stderr: its message, and its code when it has one.
 * Never the error's other fields, which can hold a request and its headers.
 */
export function describeError(error: unknown): string {
	if (error instanceof Error) {
		const code = (error as { code?: unknown }).code;
		return typeof code === "string" && !error.message.includes(code)
			? `${error.message} (${code})`
			: error.message;
	}
	return stderrLine([error]);
}

/**
 * One stderr line from `console.*` arguments: strings, numbers, and
 * booleans as they are, an error by `describeError`, any other object only
 * by its kind, never its fields.
 */
export function stderrLine(args: unknown[]): string {
	return args
		.map((a) => {
			if (typeof a === "string") return a;
			if (a instanceof Error) return describeError(a);
			if (a === null || (typeof a !== "object" && typeof a !== "function"))
				return String(a);
			if (Array.isArray(a)) return `[array of ${a.length}]`;
			return `[${(a as object).constructor?.name ?? "object"}]`;
		})
		.join(" ");
}

/** Write all of `text` to `fd`, waiting out a full non-blocking pipe. */
function writeAllSync(fd: number, text: string): void {
	let buffer = Buffer.from(text, "utf8");
	const pause = new Int32Array(new SharedArrayBuffer(4));
	while (buffer.length > 0) {
		try {
			const written = writeSync(fd, buffer);
			buffer = buffer.subarray(written);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EAGAIN") throw error;
			Atomics.wait(pause, 0, 0, 5);
		}
	}
}

let started = false;

/**
 * Start the run of `command`. With `json`, everything a command prints goes
 * to stderr and the envelope goes to stdout when the process exits; either
 * way the exit code follows the failure the command recorded.
 */
export function startCommand(
	command: string,
	options: { json: boolean; help?: boolean },
): void {
	state.command = command;
	state.json = options.json;
	state.help = options.help ?? false;
	if (started) return;
	started = true;

	if (options.json) {
		// One sink for every diagnostic: scrubbed on its final string
		const stderrWrite = process.stderr.write.bind(process.stderr) as (
			chunk: unknown,
			...rest: unknown[]
		) => boolean;
		const scrubbedWrite = (chunk: unknown, ...rest: unknown[]) => {
			const text =
				typeof chunk === "string"
					? chunk
					: chunk instanceof Uint8Array
						? Buffer.from(chunk).toString("utf8")
						: String(chunk);
			return stderrWrite(redactText(text), ...rest);
		};
		const toStderr = (...args: unknown[]) => {
			const line = stderrLine(args);
			if (state.text.length < 2000) state.text.push(line);
			scrubbedWrite(`${line}\n`);
		};
		const errorOut = (...args: unknown[]) => {
			const line = stderrLine(args);
			state.lastError = line.split("\n").slice(-5);
			scrubbedWrite(`${line}\n`);
		};
		console.log = toStderr;
		console.info = toStderr;
		console.debug = toStderr;
		console.table = toStderr;
		console.dir = toStderr;
		console.error = errorOut;
		console.warn = errorOut;
		console.trace = errorOut;
		process.stderr.write = scrubbedWrite as typeof process.stderr.write;
		process.stdout.write = scrubbedWrite as typeof process.stdout.write;
	}

	process.on("exit", (status) => {
		const { exitCode, document } = exitOutcome(status, state.json);
		process.exitCode = exitCode;
		if (document !== undefined) {
			writeAllSync(1, `${serializeDocument(document)}\n`);
		}
	});
}

/** Exit statuses of an interrupt (SIGINT, SIGTERM): kept, with no envelope. */
const INTERRUPTED = new Set([130, 143]);

/**
 * How a process exiting with `status` ends: its exit code from the failure
 * it recorded, and in JSON mode the one document stdout gets. An interrupt
 * keeps its status and prints nothing.
 */
export function exitOutcome(
	status: number,
	json: boolean,
): { exitCode: number; document?: unknown } {
	if (INTERRUPTED.has(status)) return { exitCode: status };
	const exitCode = state.error ? EXIT_CODES[state.error.code] : status;
	if (!json) return { exitCode };
	const envelope = envelopeFor(exitCode);
	return {
		exitCode: envelope.ok ? exitCode : EXIT_CODES[envelope.error.code],
		document:
			envelope.ok && state.legacy !== undefined ? state.legacy : envelope,
	};
}
