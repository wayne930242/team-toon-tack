/**
 * It's a Plan's REST API, as ttt uses it: the reads and writes of one
 * project's issues, its columns, labels and members, authenticated by a
 * personal API key in the `x-api-key` header.
 *
 * The key is read from one environment variable (or `.ttt/.env`) at each
 * request and never written, printed, or put in an error. Redirects are not
 * followed: fetch would carry the `x-api-key` header to whatever origin a
 * redirect names.
 */
import { ITSAPLAN_KEY } from "../credential-names.js";
import { TttError } from "../machine/index.js";
import { registerSecret } from "../machine/redact.js";

/** The variable holding the API key unless local.toon names another. */
export const DEFAULT_ITSAPLAN_KEY_ENV = ITSAPLAN_KEY;

/** The project issue list has no cursor or offset past this limit. */
export const ITSAPLAN_ISSUE_LIST_LIMIT = 500;

/** A project's column: a workflow status. */
export interface ItsaplanColumn {
	id: number;
	name: string;
	/** backlog, unstarted, started, completed, canceled */
	stateType: string;
	position: number;
}

export interface ItsaplanLabel {
	id: number;
	name: string;
	color?: string;
}

/** Someone an issue can be assigned to: a member or an agent's bot user. */
export interface ItsaplanAssignee {
	userId: string;
	name: string;
	email: string;
	username: string | null;
	kind: "member" | "agent";
	canAssign: boolean;
}

export interface ItsaplanProject {
	id: number;
	key: string;
	/** `<team>.<KEY>`: how routes name the project */
	ref: string;
	name: string;
	teamName?: string;
	workspaceSlug?: string;
	pointsEstimateEnabled?: boolean;
	subtasksEnabled?: boolean;
}

/** GET /projects/:ref: the project with its naming. */
export interface ItsaplanScaffold {
	project: ItsaplanProject;
	columns: ItsaplanColumn[];
	labels: ItsaplanLabel[];
	assignees: ItsaplanAssignee[];
}

/** Another issue, as a parent or a relation names it. */
export interface ItsaplanIssueRef {
	id: number;
	identifier: string;
	title: string;
}

/** One row of a list: no description, no relations. */
export interface ItsaplanHit {
	id: number;
	identifier: string;
	title: string;
	columnId: number;
	parentId: number | null;
	parent: ItsaplanIssueRef | null;
	assigneeUserId: string | null;
	priority: string | null;
	estimatePoints: number | null;
	labelIds: number[];
	archived?: boolean;
	createdAt?: string;
}

export interface ItsaplanLink {
	id: number;
	kind: "blocks" | "relates" | "duplicates";
	/** outward: this issue blocks (relates to) the other */
	direction: "outward" | "inward";
	issue: ItsaplanIssueRef;
}

/** The full issue: GET /issues/:id and GET /projects/:ref/issues/:n. */
export interface ItsaplanIssue {
	id: number;
	identifier: string;
	title: string;
	description: string;
	columnId: number;
	parentId: number | null;
	assigneeUserId: string | null;
	createdByUserId?: string | null;
	priority: string | null;
	estimatePoints: number | null;
	labelIds: number[];
	archivedAt?: string | null;
	createdAt?: string;
	parent?: ItsaplanIssueRef | null;
	links?: ItsaplanLink[];
}

/** One feed entry: a comment or a change-log line. */
export interface ItsaplanFeedItem {
	id: number;
	kind: string;
	actorUserId: string | null;
	actorName: string | null;
	body: string | null;
	createdAt: string;
}

export interface ItsaplanUser {
	id: string;
	name: string;
	email: string;
	username?: string | null;
}

/** An answer other than 2xx; `status` tells absent (404) from refused. */
export class ItsaplanApiError extends Error {
	constructor(
		readonly status: number,
		message: string,
		/** The API's stable error code, when it sent one */
		readonly code?: string,
	) {
		super(message);
		this.name = "ItsaplanApiError";
	}

	/** The issue, project or comment does not exist (or is not visible) */
	get absent(): boolean {
		return this.status === 404;
	}
}

/** It's a Plan says the issue or project does not exist. */
export function isItsaplanAbsent(error: unknown): boolean {
	return error instanceof ItsaplanApiError && error.absent;
}

/**
 * The API root a workspace names: an https URL (http only to this machine),
 * without credentials, query or fragment, and without a trailing slash. A
 * self-hosted instance behind a proxy names its prefix too
 * (`https://plan.example.com/api`).
 */
export function itsaplanBaseUrl(raw: string): string {
	let url: URL;
	try {
		url = new URL(raw.trim());
	} catch {
		throw new TttError(
			"usage",
			"The It's a Plan base URL is not a URL: give the API root, e.g. https://plan.example.com/api.",
		);
	}
	const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
	if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
		throw new TttError(
			"usage",
			"The It's a Plan base URL must be https (http only for localhost): the API key travels with every request.",
		);
	}
	if (url.username || url.password || url.search || url.hash) {
		throw new TttError(
			"usage",
			"The It's a Plan base URL takes no credentials, query, or fragment.",
		);
	}
	return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

type Query = Record<string, string | number | boolean | undefined>;

export interface ItsaplanClientOptions {
	/** The API root (itsaplanBaseUrl) */
	baseUrl: string;
	/** The variable holding the key, named in errors */
	keyEnv: string;
	/** Reads the key at each request */
	readKey: () => string | undefined;
	/** Tests pass their own; default the global fetch */
	fetch?: typeof fetch;
}

const HIDDEN = "[api key hidden]";

export class ItsaplanClient {
	readonly baseUrl: string;
	readonly keyEnv: string;
	private readonly readKey: () => string | undefined;
	private readonly fetchImpl: typeof fetch;

	constructor(options: ItsaplanClientOptions) {
		this.baseUrl = itsaplanBaseUrl(options.baseUrl);
		this.keyEnv = options.keyEnv;
		this.readKey = options.readKey;
		this.fetchImpl = options.fetch ?? ((input, init) => fetch(input, init));
	}

	/** The host the API is on, for messages. */
	get host(): string {
		return new URL(this.baseUrl).host;
	}

	async request<T>(
		method: "GET" | "POST" | "PATCH" | "DELETE",
		path: string,
		options: { query?: Query; body?: unknown } = {},
	): Promise<T> {
		const key = (this.readKey() ?? "").trim();
		registerSecret(key);
		if (!key) {
			throw new TttError(
				"auth",
				`${this.keyEnv} is empty: ttt reads the It's a Plan API key from it. Set it in the environment or .ttt/.env (ttt takes no key flag).`,
			);
		}
		const url = new URL(`${this.baseUrl}${path}`);
		for (const [name, value] of Object.entries(options.query ?? {})) {
			if (value !== undefined) url.searchParams.set(name, String(value));
		}
		let response: Response;
		try {
			response = await this.fetchImpl(url.toString(), {
				method,
				redirect: "manual",
				headers: {
					"x-api-key": key,
					Accept: "application/json",
					...(options.body === undefined
						? {}
						: { "Content-Type": "application/json" }),
					"User-Agent": "team-toon-tack",
				},
				body:
					options.body === undefined ? undefined : JSON.stringify(options.body),
			});
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			// The cause keeps the connection error's code (ECONNRESET, ...)
			throw new Error(
				`It's a Plan request to ${this.host} failed: ${hide(message, key)}`,
				{ cause: error },
			);
		}
		const text = hide(await response.text(), key);
		if (response.status >= 300 && response.status < 400) {
			throw new ItsaplanApiError(
				response.status,
				`It's a Plan answered ${method} ${path} with a redirect (${response.status}); ttt does not follow it, since the API key would go along. Check the base URL in config.toon (source.itsaplan.base_url).`,
			);
		}
		const parsed = parseJson(text);
		if (!response.ok) {
			const body = parsed as { error?: unknown; code?: unknown } | null;
			const reason =
				typeof body?.error === "string" ? body.error : text.slice(0, 300);
			const hint =
				response.status === 401
					? ` The key in ${this.keyEnv} is missing, expired, or for another instance than ${this.host}.`
					: "";
			throw new ItsaplanApiError(
				response.status,
				`It's a Plan ${method} ${path} failed (${response.status}): ${reason}.${hint}`,
				typeof body?.code === "string" ? body.code : undefined,
			);
		}
		return parsed as T;
	}

	/** The user the key acts as; a refused key throws a 401. */
	async me(): Promise<ItsaplanUser> {
		const me = await this.request<{
			authenticated: boolean;
			user?: ItsaplanUser;
		}>("GET", "/me");
		if (!me?.authenticated || !me.user) {
			throw new ItsaplanApiError(
				401,
				`It's a Plan did not accept the key in ${this.keyEnv}: it is missing, expired, disabled, or for another instance than ${this.host}.`,
			);
		}
		return me.user;
	}

	projects(): Promise<ItsaplanProject[]> {
		return this.request("GET", "/projects");
	}

	scaffold(project: string): Promise<ItsaplanScaffold> {
		return this.request("GET", `/projects/${encodeURIComponent(project)}`);
	}

	listIssues(project: string, query: Query): Promise<ItsaplanHit[]> {
		return this.request(
			"GET",
			`/projects/${encodeURIComponent(project)}/issues`,
			{ query },
		);
	}

	issue(id: number): Promise<ItsaplanIssue> {
		return this.request("GET", `/issues/${id}`);
	}

	issueByNumber(project: string, number: number): Promise<ItsaplanIssue> {
		return this.request(
			"GET",
			`/projects/${encodeURIComponent(project)}/issues/${number}`,
		);
	}

	createIssue(
		project: string,
		body: Record<string, unknown>,
	): Promise<ItsaplanIssue> {
		return this.request(
			"POST",
			`/projects/${encodeURIComponent(project)}/issues`,
			{ body },
		);
	}

	updateIssue(
		id: number,
		patch: Record<string, unknown>,
	): Promise<ItsaplanIssue> {
		return this.request("PATCH", `/issues/${id}`, { body: patch });
	}

	/** Every comment of an issue, oldest first (replies included). */
	async comments(id: number): Promise<ItsaplanFeedItem[]> {
		const items: ItsaplanFeedItem[] = [];
		let cursor: string | undefined;
		for (let page = 0; page < 100; page++) {
			const answer = await this.request<{
				items: ItsaplanFeedItem[];
				nextCursor: unknown;
			}>("GET", `/issues/${id}/feed`, {
				query: { filter: "comments", order: "asc", limit: 100, cursor },
			});
			items.push(...answer.items.filter((item) => item.kind === "comment"));
			if (!answer.nextCursor) break;
			cursor = JSON.stringify(answer.nextCursor);
		}
		return items;
	}

	addComment(id: number, body: string): Promise<ItsaplanFeedItem> {
		return this.request("POST", `/issues/${id}/comments`, { body: { body } });
	}

	/** Link `id` to `target`; `kind` reads from `id` (it blocks the target). */
	addLink(
		id: number,
		target: number,
		kind: "blocks" | "blocked_by" | "relates",
	): Promise<unknown> {
		return this.request("POST", `/issues/${id}/links`, {
			body: { targetIssueId: target, kind },
		});
	}

	createLabel(project: string, name: string): Promise<ItsaplanLabel> {
		return this.request(
			"POST",
			`/projects/${encodeURIComponent(project)}/labels`,
			{ body: { name } },
		);
	}
}

function hide(text: string, key: string): string {
	return key ? text.split(key).join(HIDDEN) : text;
}

function parseJson(text: string): unknown {
	if (!text.trim()) return null;
	try {
		return JSON.parse(text);
	} catch {
		return { error: text.slice(0, 300) };
	}
}
