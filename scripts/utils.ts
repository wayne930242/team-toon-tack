import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { LinearClient } from "@linear/sdk";
// decode uses { strict: false } because encode() produces inline arrays
// that strict mode rejects (RangeError: Expected 0 inline array items).
import { decode, encode } from "@toon-format/toon";
import {
	isSourceType,
	sourceCapabilities,
	sourceOf,
	sourceTypeOf,
	unknownSourceMessage,
} from "./lib/adapters/registry.js";
import type { SourceIssue } from "./lib/adapters/types.js";
import { writeFileAtomic } from "./lib/atomic-file.js";
import { withFileLock } from "./lib/file-lock.js";
import {
	authMode,
	createLinearClient,
	ENV_TTT_USER,
	isAppActor,
	LinearAuthError,
	resolveAppActorUser,
} from "./lib/linear-auth.js";

export interface AncestorSearch {
	/** Directory the search started from (the process cwd). */
	from: string;
	/** Last directory checked before the search gave up ($HOME or the filesystem root). */
	to: string;
}

/**
 * Walk up from `startDir` looking for a `.ttt` directory, stopping at $HOME
 * or the filesystem root, whichever comes first, so the search never escapes
 * the user's home tree. Returns the directory that holds `.ttt` (not the
 * `.ttt` path itself), or `null` with the searched range when none is found.
 */
export function findAncestorWithTtt(
	startDir: string,
): { dir: string } | { dir: null; search: AncestorSearch } {
	const home = process.env.HOME || os.homedir();
	let dir = startDir;
	for (;;) {
		if (existsSync(path.join(dir, ".ttt"))) {
			return { dir };
		}
		if (dir === home) break;
		const parent = path.dirname(dir);
		if (parent === dir) break; // filesystem root
		dir = parent;
	}
	return { dir: null, search: { from: startDir, to: dir } };
}

// Resolve base directory - supports multiple configuration methods
function resolveBaseDir(searchAncestors: boolean): {
	baseDir: string;
	search: AncestorSearch | null;
} {
	// 1. Check for TOON_DIR environment variable (set by CLI or user) - wins
	// over the upward search, same as an explicit --dir.
	if (process.env.TOON_DIR) {
		return { baseDir: path.resolve(process.env.TOON_DIR), search: null };
	}

	// 2. Check for legacy LINEAR_TOON_DIR environment variable
	if (process.env.LINEAR_TOON_DIR) {
		return { baseDir: path.resolve(process.env.LINEAR_TOON_DIR), search: null };
	}

	const cwd = process.cwd();

	// 3. `init` (and anything else that opts out) always targets cwd/.ttt:
	// reusing a discovered ancestor would let it silently rewrite a shared
	// monorepo-root config from inside a worktree.
	if (!searchAncestors) {
		return { baseDir: path.join(cwd, ".ttt"), search: null };
	}

	// 4. Walk up from cwd to the nearest ancestor holding `.ttt` (monorepo
	// root, typically), so commands work from nested submodules/worktrees.
	const found = findAncestorWithTtt(cwd);
	if (found.dir !== null) {
		return { baseDir: path.join(found.dir, ".ttt"), search: null };
	}

	// 5. Nothing found anywhere up the chain - fall back to cwd/.ttt so the
	// caller's error message can report the exact directory it tried, plus
	// the range it searched.
	return { baseDir: path.join(cwd, ".ttt"), search: found.search };
}

/**
 * Resolved on every call, so a TOON_DIR set after this module loads still
 * applies. Caching it at module load made the base directory depend on import
 * order.
 *
 * Pass `{ search: false }` to opt out of the upward ancestor search (used by
 * `init`, which must always target cwd/.ttt regardless of what a parent
 * directory holds).
 */
export function getPaths(opts: { search?: boolean } = {}) {
	const { baseDir, search } = resolveBaseDir(opts.search ?? true);
	return {
		baseDir,
		configPath: path.join(baseDir, "config.toon"),
		cyclePath: path.join(baseDir, "cycle.toon"),
		localPath: path.join(baseDir, "local.toon"),
		outputPath: path.join(baseDir, "output"),
		envPath: path.join(baseDir, ".env"),
		/** Set only when no ancestor `.ttt` was found, for error messages. */
		search,
	};
}

export interface TeamConfig {
	id: string;
	name: string;
	icon?: string;
}

export interface UserConfig {
	id: string;
	email: string;
	displayName: string;
	role?: string;
}

export interface LabelConfig {
	id: string;
	name: string;
	color?: string;
}

export interface CycleInfo {
	id: string;
	name: string;
	start_date: string;
	end_date: string;
}

export interface StatusTransitions {
	todo: string | string[]; // Status name(s) for "todo" tasks - supports multiple for sync filter (e.g., ['Backlog', 'Todo'])
	in_progress: string; // Target status for "in progress" (move destination)
	done: string; // Target status for "done" (move destination)
	testing?: string; // Target status for "testing" (move destination, optional)
	blocked?: string; // Target status for "blocked" (move destination, optional)
}

// QA/PM Team configuration with its testing status
export interface QaPmTeamConfig {
	team: string; // team key from config.teams
	testing_status: string; // testing status name for this team
}

// Completion mode determines how done-job handles task completion
export type CompletionMode =
	| "simple" // Mark task as done + parent as done (default when no QA/PM teams)
	| "strict_review" // Mark task to dev testing + parent to QA testing
	| "upstream_strict" // Mark task as done + parent to testing, fallback to dev testing if no parent (default when QA/PM teams set)
	| "upstream_not_strict"; // Mark task as done + parent to testing, no fallback

// Task source type for multi-source support
export type TaskSourceType = "linear" | "trello" | "local";

// Source configuration for different task management systems
export interface SourceConfig {
	type: TaskSourceType;
	// Trello-specific config (credentials stored in env vars for security)
	trello?: {
		apiKey?: string; // Usually from TRELLO_API_KEY env var
		token?: string; // Usually from TRELLO_TOKEN env var
	};
}

export interface Config {
	// Source configuration (defaults to Linear for backwards compatibility)
	source?: SourceConfig;
	teams: Record<string, TeamConfig>;
	users: Record<string, UserConfig>;
	labels?: Record<string, LabelConfig>;
	priorities?: Record<string, { value: number; name: string }>;
	statuses?: Record<string, { name: string; type: string }>;
	status_transitions?: StatusTransitions;
	priority_order?: string[]; // e.g., ['urgent', 'high', 'medium', 'low', 'none']
	current_cycle?: CycleInfo;
	cycle_history?: CycleInfo[];
}

// Linear priority value to name mapping (fixed by Linear API)
export const PRIORITY_NAMES: Record<number, string> = {
	0: "none",
	1: "urgent",
	2: "high",
	3: "medium",
	4: "low",
};

export const DEFAULT_PRIORITY_ORDER = [
	"urgent",
	"high",
	"medium",
	"low",
	"none",
];

export function getPrioritySortIndex(
	priority: number,
	priorityOrder?: string[],
): number {
	const order = priorityOrder ?? DEFAULT_PRIORITY_ORDER;
	const name = PRIORITY_NAMES[priority] ?? "none";
	const index = order.indexOf(name);
	return index === -1 ? order.length : index;
}

export interface Attachment {
	id: string;
	title: string;
	url: string;
	sourceType?: string;
	localPath?: string; // Local path for downloaded Linear images
}

export interface Comment {
	id: string;
	body: string;
	createdAt: string;
	user?: string;
}

export interface TaskEstimate {
	hours: number;
	note?: string;
	updatedAt: string;
}

export interface Task {
	id: string;
	/** @deprecated Use sourceId instead. Kept for backwards compatibility. */
	linearId: string;
	/** Internal ID from the source system (Linear UUID, Trello card ID, etc.) */
	sourceId?: string;
	/** Source type this task came from */
	sourceType?: TaskSourceType;
	title: string;
	status: string;
	localStatus:
		| "pending"
		| "in-progress"
		| "in-review"
		| "completed"
		| "blocked";
	assignee?: string;
	priority: number;
	labels: string[];
	branch?: string;
	description?: string;
	parentIssueId?: string;
	subIssues?: Task[];
	url?: string;
	attachments?: Attachment[];
	comments?: Comment[];
	/** Local human-effort estimate (`ttt estimate`), kept across syncs */
	estimate?: TaskEstimate;
	/** Estimate points at the source, where it has them */
	points?: number;
	/**
	 * When `sync --update` last pushed this ticket's local review to the
	 * source (status_source: local); a later local-only status change clears
	 * it. Tells `ttt order close` a review the source sent back from one it
	 * never saw. Kept across syncs.
	 */
	reviewPushedAt?: string;
	relations?: { type: "blocks" | "blocked_by" | "related"; issueId: string }[];
}

export interface CycleData {
	cycleId: string;
	cycleName: string;
	updatedAt: string;
	tasks: Task[];
}

export interface LocalConfig {
	current_user: string | string[]; // single user key or array of user keys (team mode)
	team: string; // dev team key from config.teams (single dev team)
	dev_testing_status?: string; // dev team's testing/review status (optional)
	qa_pm_teams?: QaPmTeamConfig[]; // multiple QA/PM teams with their testing statuses
	completion_mode?: CompletionMode; // how done-job handles task completion
	exclude_labels?: string[];
	labels?: string[]; // include only these labels (optional filter, OR logic)
	status_source?: "remote" | "local"; // 'remote' = update Linear immediately, 'local' = only update local until sync --update
	linear_api_key_env?: string; // env var name holding the Linear API key for this workspace (default: LINEAR_API_KEY)
	// Legacy fields (for backwards compatibility)
	teams?: string[]; // deprecated: use team (single dev team)
	qa_pm_team?: string; // deprecated: use qa_pm_teams
}

export async function fileExists(filePath: string): Promise<boolean> {
	try {
		await fs.access(filePath);
		return true;
	} catch {
		return false;
	}
}

function reportSearchRange(search: AncestorSearch | null): void {
	if (search) {
		console.error(
			`No .ttt directory found from ${search.from} up to ${search.to}.`,
		);
	}
}

export async function loadConfig(): Promise<Config> {
	const { configPath, search } = getPaths();
	let config: Config;
	try {
		const fileContent = await fs.readFile(configPath, "utf-8");
		config = decode(fileContent, { strict: false }) as unknown as Config;
	} catch (error) {
		console.error(`Error loading config from ${configPath}:`, error);
		reportSearchRange(search);
		console.error("Run `bun run init` to create configuration files.");
		process.exit(1);
	}
	// Every command loads the config: an unknown source fails here, before
	// anything reaches a source
	const type: unknown = config.source?.type;
	if (type !== undefined && !isSourceType(type)) {
		console.error(`Error in ${configPath}: ${unknownSourceMessage(type)}`);
		process.exit(1);
	}
	return config;
}

export async function loadLocalConfig(): Promise<LocalConfig> {
	const { localPath, search } = getPaths();
	try {
		const fileContent = await fs.readFile(localPath, "utf-8");
		return decode(fileContent, { strict: false }) as unknown as LocalConfig;
	} catch {
		console.error(`Error: ${localPath} not found.`);
		reportSearchRange(search);
		console.error("Run `bun run init` to create local configuration.");
		process.exit(1);
	}
}

/** Get current user keys as an array (normalizes single string to array) */
export function getCurrentUserKeys(localConfig: LocalConfig): string[] {
	if (Array.isArray(localConfig.current_user)) {
		return localConfig.current_user;
	}
	return localConfig.current_user ? [localConfig.current_user] : [];
}

/** Get emails for all configured current users. Returns empty array if no users configured (team-wide mode). */
export async function getUserEmails(): Promise<string[]> {
	const localConfig = await loadLocalConfig();
	const config = await loadConfig();
	const userKeys = getCurrentUserKeys(localConfig);

	if (userKeys.length === 0) {
		return appActorUserEmails(config); // No user filter = all users
	}

	// Each source matches a user by its owner identity (the registry's wiring)
	const { ownerIdentity } = sourceOf(config);
	const emails: string[] = [];
	for (const key of userKeys) {
		const user = config.users[key];
		if (!user) {
			console.error(`Error: User "${key}" not found in config.toon`);
			console.error(`Available users: ${Object.keys(config.users).join(", ")}`);
			process.exit(1);
		}
		const identity = ownerIdentity(user);
		if (identity) {
			emails.push(identity);
		}
	}
	return emails;
}

/**
 * @deprecated Use getUserEmails() instead. Returns the first user's email;
 * kept because the package's public entry exported it in v3.17.0.
 */
export async function getUserEmail(): Promise<string> {
	const emails = await getUserEmails();
	if (emails.length === 0) {
		console.error("Error: No current user configured.");
		console.error("Run `ttt init` to configure users.");
		process.exit(1);
	}
	return emails[0];
}

/**
 * Who "me" is when no current_user is configured. A personal API key can be
 * left unscoped (all users), but an OAuth app is not a person: it must be
 * told whose tickets to track, via LINEAR_TTT_USER, or the command fails.
 */
export function appActorUserEmails(config: Config): string[] {
	if (!sourceCapabilities(config).appActor || !isAppActor()) {
		return [];
	}
	try {
		return resolveAppActorUser(config.users, process.env[ENV_TTT_USER]);
	} catch (error) {
		console.error(`Error: ${(error as Error).message}`);
		process.exit(1);
	}
}

export function getLinearClient(): LinearClient {
	try {
		return createLinearClient();
	} catch (error) {
		console.error(`Error: ${(error as Error).message}`);
		if (error instanceof LinearAuthError && authMode() === null) {
			console.error(
				'Set it in your shell: export LINEAR_API_KEY="lin_api_xxxxx"',
			);
		}
		process.exit(1);
	}
}

// Node and undici error codes, as whole upper-case words: Linear's errors
// echo the query, and a type name such as "IssueConnection" holds "ECONN"
// read case-insensitively
const TRANSIENT_CODES =
	/\b(ECONN[A-Z]+|ETIMEDOUT|ENETUNREACH|ENOTFOUND|EAI_AGAIN|UND_ERR\w*)\b/;
const TRANSIENT_WORDS =
	/\b(terminated|socket|fetch failed|other side closed|network|timeout|502|503|504)\b/i;

export function isTransientError(err: unknown): boolean {
	if (!err) return false;
	const e = err as {
		message?: unknown;
		cause?: { message?: unknown };
		raw?: { message?: unknown; cause?: { message?: unknown } };
		type?: unknown;
		status?: unknown;
	};
	const parts = [
		typeof e.message === "string" ? e.message : "",
		typeof e.cause?.message === "string" ? e.cause.message : "",
		typeof e.raw?.message === "string" ? e.raw.message : "",
		typeof e.raw?.cause?.message === "string" ? e.raw.cause.message : "",
		typeof e.type === "string" ? e.type : "",
	];
	const status = typeof e.status === "number" ? e.status : 0;
	if (status >= 500 && status < 600) return true;
	if (status === 429) return true;
	const text = parts.join(" ");
	return TRANSIENT_CODES.test(text) || TRANSIENT_WORDS.test(text);
}

export async function withRetry<T>(
	fn: () => Promise<T>,
	opts: { retries?: number; label?: string } = {},
): Promise<T> {
	const retries = opts.retries ?? 4;
	let lastErr: unknown;
	for (let attempt = 0; attempt <= retries; attempt++) {
		try {
			return await fn();
		} catch (err) {
			lastErr = err;
			if (!isTransientError(err) || attempt === retries) throw err;
			const delay = Math.min(2 ** attempt * 500, 8000) + Math.random() * 250;
			const msg = (err as { message?: string })?.message ?? String(err);
			if (opts.label) {
				process.stdout.write(
					`\n  [retry ${attempt + 1}/${retries}] ${opts.label}: ${msg.slice(0, 120)}\n`,
				);
			}
			await new Promise((r) => setTimeout(r, delay));
		}
	}
	throw lastErr;
}

export async function loadCycleData(): Promise<CycleData | null> {
	const { cyclePath } = getPaths();
	try {
		await fs.access(cyclePath);
	} catch {
		return null;
	}
	try {
		const fileContent = await fs.readFile(cyclePath, "utf-8");
		return decode(fileContent, { strict: false }) as unknown as CycleData;
	} catch (error) {
		console.error(
			`Warning: Failed to decode ${cyclePath}: ${error instanceof Error ? error.message : error}`,
		);
		return null;
	}
}

export async function saveCycleData(data: CycleData): Promise<void> {
	await writeFileAtomic(getPaths().cyclePath, encode(data));
}

/**
 * Read cycle.toon, change it, write it back: the one way commands write it.
 * `change` gets the current data (null when there is none) and returns
 * what to write, or null to write nothing. Returns what was written, else
 * the data `change` saw.
 *
 * The read and the write happen under `cycle.toon.lock`, and `change` sees
 * the file as it is then, not as the command read it at start: a command
 * changes its own tickets in it, so two commands at once keep both
 * changes. The write is atomic.
 */
export async function updateCycleData(
	change: (current: CycleData | null) => CycleData | null | undefined,
): Promise<CycleData | null> {
	const { cyclePath } = getPaths();
	return withFileLock(
		`${cyclePath}.lock`,
		(holder) =>
			new Error(
				`${cyclePath} is locked by ${holder}. Wait for that command to finish; if none runs, remove ${cyclePath}.lock.`,
			),
		async () => {
			const current = await loadCycleData();
			const next = change(current);
			if (!next) return current;
			await saveCycleData(next);
			return next;
		},
	);
}

/** Put `tasks` into `data`: each replaces the task of its id, else is appended. */
export function putTasks(data: CycleData, tasks: Task[]): CycleData {
	for (const task of tasks) {
		const index = data.tasks.findIndex((t) => t.id === task.id);
		if (index >= 0) data.tasks[index] = task;
		else data.tasks.push(task);
	}
	return data;
}

/** config.toon may hold source credentials (source.trello): a new one is private. */
export async function saveConfig(config: Config): Promise<void> {
	await writeFileAtomic(getPaths().configPath, encode(config), {
		newFileMode: 0o600,
	});
}

export async function saveLocalConfig(config: LocalConfig): Promise<void> {
	await writeFileAtomic(getPaths().localPath, encode(config), {
		newFileMode: 0o600,
	});
}

// Get first team key from config
export function getDefaultTeamKey(config: Config): string {
	const keys = Object.keys(config.teams);
	if (keys.length === 0) {
		console.error("Error: No teams defined in config.toon");
		process.exit(1);
	}
	return keys[0];
}

// Get team ID by key or return first team
export function getTeamId(config: Config, teamKey?: string): string {
	const key = teamKey || getDefaultTeamKey(config);
	const team = config.teams[key];
	if (!team) {
		console.error(`Error: Team "${key}" not found in config.toon`);
		console.error(`Available teams: ${Object.keys(config.teams).join(", ")}`);
		process.exit(1);
	}
	return team.id;
}

// Get source type from config, defaulting to "linear" for backwards compatibility
export function getSourceType(config: Config): TaskSourceType {
	return sourceTypeOf(config);
}

/** The source's name in messages ("Linear: MP-1 → Done"). */
export function getSourceName(config: Config): string {
	return sourceOf(config).name;
}

// Helper to get sourceId from Task, falling back to linearId for backwards compatibility
export function getTaskSourceId(task: Task): string {
	return task.sourceId ?? task.linearId;
}

/**
 * Find a task by its display ID.
 *
 * A full ID (e.g. "MP-624") matches exactly. A bare number (e.g. "624") matches
 * the ticket with that number regardless of team prefix; when several teams
 * share the number the candidates are reported and nothing is returned, so the
 * caller asks for the full ID instead of acting on a guess.
 */
export function findTaskByIssueId(
	tasks: Task[],
	issueId: string,
): Task | undefined {
	const exact = tasks.find((t) => t.id === issueId);
	if (exact) return exact;

	if (!/^\d+$/.test(issueId)) return undefined;

	const matches = tasks.filter((t) => t.id.endsWith(`-${issueId}`));
	if (matches.length === 1) return matches[0];
	if (matches.length > 1) {
		console.error(
			`Ambiguous issue "${issueId}": ${matches.map((t) => t.id).join(", ")}. Use the full ID.`,
		);
	}
	return undefined;
}

export function preserveLocalTaskFields(task: Task, existingTask?: Task): Task {
	if (!existingTask) {
		return task;
	}

	return {
		...task,
		branch: existingTask.branch ?? task.branch,
		estimate: existingTask.estimate ?? task.estimate,
		reviewPushedAt: existingTask.reviewPushedAt ?? task.reviewPushedAt,
	};
}

/**
 * The public cache helpers change the object their caller passed in and
 * return it, as they did before they went through updateCycleData: copy
 * what was written into it.
 */
function adoptWritten(target: CycleData, written: CycleData | null): CycleData {
	if (written && written !== target) Object.assign(target, written);
	return target;
}

/**
 * Update or insert a task in cycle data and save to disk.
 * If the task exists (matched by id), it is replaced. Otherwise it is appended.
 * `cycleData` is changed to what was written and returned.
 */
export async function upsertTaskInCycleData(
	task: Task,
	cycleData: CycleData | null,
): Promise<CycleData> {
	if (!cycleData) {
		console.error("No cycle data found. Run ttt sync first.");
		process.exit(1);
	}
	const written = await updateCycleData((current) => {
		const data = current ?? cycleData;
		const idx = data.tasks.findIndex((t) => t.id === task.id);
		if (idx >= 0) {
			data.tasks[idx] = preserveLocalTaskFields(task, data.tasks[idx]);
		} else {
			data.tasks.push(task);
		}
		data.updatedAt = new Date().toISOString();
		return data;
	});
	return adoptWritten(cycleData, written);
}

/**
 * Remove a task from cycle data by id and save to disk. `cycleData` is
 * changed to what was written and returned.
 */
export async function removeTaskFromCycleData(
	taskId: string,
	cycleData: CycleData | null,
): Promise<CycleData> {
	if (!cycleData) {
		console.error("No cycle data found. Run ttt sync first.");
		process.exit(1);
	}
	const written = await updateCycleData((current) => {
		const data = current ?? cycleData;
		data.tasks = data.tasks.filter((t) => t.id !== taskId);
		data.updatedAt = new Date().toISOString();
		return data;
	});
	return adoptWritten(cycleData, written);
}

/**
 * Convert a SourceIssue from an adapter to a local Task.
 */
export function sourceIssueToTask(
	issue: SourceIssue,
	sourceType: TaskSourceType,
	localStatus: Task["localStatus"] = "pending",
): Task {
	return {
		id: issue.id,
		linearId: issue.sourceId,
		sourceId: issue.sourceId,
		sourceType,
		title: issue.title,
		status: issue.status,
		localStatus,
		assignee: issue.assigneeEmail,
		priority: issue.priority,
		labels: issue.labels,
		description: issue.description,
		parentIssueId: issue.parentIssueId,
		url: issue.url,
		attachments: issue.attachments?.map((a) => ({
			id: a.id,
			title: a.title,
			url: a.url,
			sourceType: a.sourceType,
		})),
		comments: issue.comments?.map((c) => ({
			id: c.id,
			body: c.body,
			createdAt: c.createdAt,
			user: c.user,
		})),
		// Only sources that have them add these keys, so cycle.toon for
		// other sources stays as it was
		...(issue.estimate !== undefined ? { points: issue.estimate } : {}),
		...(issue.relations
			? { relations: issue.relations.map((r) => ({ ...r })) }
			: {}),
	};
}
