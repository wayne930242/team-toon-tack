import fs from "node:fs/promises";
import type { LinearClient } from "@linear/sdk";
// decode uses { strict: false } because encode() produces inline arrays
// that strict mode rejects (RangeError: Expected 0 inline array items).
import { decode } from "@toon-format/toon";
import {
	isSourceType,
	sourceCapabilities,
	sourceOf,
	sourceTypeOf,
	unknownSourceMessage,
} from "./lib/adapters/registry.js";
import type {
	SourceIssue,
	TaskSourceType,
	TicketRef,
} from "./lib/adapters/types.js";
import { fieldsOf, WRITERS, writeTickets } from "./lib/cycle-cache.js";
import { checkLegacyPersonal } from "./lib/legacy-personal.js";
import {
	authMode,
	createLinearClient,
	ENV_TTT_USER,
	isAppActor,
	LinearAuthError,
	resolveAppActorUser,
} from "./lib/linear-auth.js";
import { classify, describeError, exitAs, fail } from "./lib/machine/index.js";
import { refuseDuringMigration } from "./lib/migration-marker.js";
import { type AncestorSearch, getPaths } from "./lib/paths.js";
import {
	effectiveConfig,
	effectiveLocal,
	saveConfigParts,
	saveLocalParts,
	storedLocal,
} from "./lib/project-store.js";
import { sourceIssueToTask as remoteIssueToTask } from "./lib/remote-task.js";

export {
	loadCycleData,
	saveCycleData,
	updateCycleData,
} from "./lib/cycle-cache.js";
export {
	type AncestorSearch,
	findAncestorWithTtt,
	getPaths,
} from "./lib/paths.js";
export { isTransientError, withRetry } from "./lib/retry.js";

export interface TeamConfig {
	id: string;
	name: string;
	icon?: string;
}

export interface UserConfig {
	id: string;
	/** May be empty for a forge user, who is matched by login */
	email: string;
	/** The user's login at a forge (GitHub, GitLab) */
	login?: string;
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

// Task source type for multi-source support (defined beside the adapters)
export type { TaskSourceType };

// Source configuration for different task management systems
export interface SourceConfig {
	type: TaskSourceType;
	// Trello-specific config (credentials stored in env vars for security)
	trello?: {
		apiKey?: string; // Usually from TRELLO_API_KEY env var
		token?: string; // Usually from TRELLO_TOKEN env var
	};
	// GitHub: the one repo this workspace takes issues from
	github?: GitHubSourceConfig;
	// GitLab: the one project this workspace takes plain issues from
	gitlab?: GitLabSourceConfig;
	plane?: { workspace: string };
}

/** `source.github` in config.toon. */
export interface GitHubSourceConfig {
	/** Default github.com */
	host?: string;
	/** owner/name */
	repo: string;
	/** Display key of the tickets (SKALD-42); default the repo name upper-cased */
	key?: string;
	/** Repository labels mapped to statuses */
	labels?: { in_progress?: string; in_review?: string };
	/** The GitHub App whose installation token the team runs as; its bot's handoff blocks are trusted */
	app_slug?: string;
}

/** `source.gitlab` in config.toon. */
export interface GitLabSourceConfig {
	/** Default gitlab.com */
	host?: string;
	/** The project path, nested groups included (group/sub/name) */
	project: string;
	/** Display key of the tickets (SKALD-42); default the project name upper-cased */
	key?: string;
	/**
	 * Project labels mapped to statuses. A
	 * closed GitLab issue has no close reason, so canceled is a label too
	 */
	labels?: { in_progress?: string; in_review?: string; canceled?: string };
	/** An issue keeps several assignees (a paid plan); detected at init */
	multi_assignee?: boolean;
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
	authorId?: string;
	authorUnproven?: boolean;
	viaApp?: boolean;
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
	/**
	 * Who stands for the ticket: the current user when the source assigns
	 * it to them among others, else its first assignee
	 */
	assignee?: string;
	/** Every assignee, by owner identity; kept only when there are several */
	assignees?: string[];
	/** A forge ticket's place at its host */
	ref?: TicketRef;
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
	share_project?: boolean;
	project_target?: string;
	current_user: string | string[]; // single user key or array of user keys (team mode)
	team: string; // dev team key from config.teams (single dev team)
	dev_testing_status?: string; // dev team's testing/review status (optional)
	qa_pm_teams?: QaPmTeamConfig[]; // multiple QA/PM teams with their testing statuses
	completion_mode?: CompletionMode; // how done-job handles task completion
	exclude_labels?: string[];
	plane_trusted_hosts?: string[];
	labels?: string[]; // include only these labels (optional filter, OR logic)
	status_source?: "remote" | "local"; // 'remote' = update Linear immediately, 'local' = only update local until sync --update
	linear_api_key_env?: string; // env var name holding the Linear API key for this workspace (default: LINEAR_API_KEY)
	auth?: "cli" | "token"; // forges: the logged-in gh/glab (default) or a bearer token in token_env
	token_env?: string; // forges, auth token: the env var (or .ttt/.env entry) holding the token, never the token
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
	const paths = getPaths();
	checkLegacyPersonal(paths);
	const { configPath, search } = paths;
	let config: Config;
	try {
		const fileContent = await fs.readFile(configPath, "utf-8");
		config = effectiveConfig(
			decode(fileContent, { strict: false }) as unknown as Config,
			paths,
		);
	} catch (error) {
		console.error(
			`Error loading config from ${configPath}: ${describeError(error)}`,
		);
		reportSearchRange(search);
		console.error("Run `bun run init` to create configuration files.");
		const { code } = classify(error);
		exitAs(
			code === "internal" ? "usage" : code,
			`Error loading config from ${configPath}: ${error instanceof Error ? error.message : error}`,
			{ path: configPath },
		);
	}
	// Every command loads the config: an unknown source fails here, before
	// anything reaches a source
	const type: unknown = config.source?.type;
	if (type !== undefined && !isSourceType(type)) {
		fail("usage", `Error in ${configPath}: ${unknownSourceMessage(type)}`, {
			path: configPath,
		});
	}
	const validate = sourceOf(config).validateConfig;
	if (validate) {
		try {
			const stored = storedLocal(paths.localPath);
			validate(config, stored && effectiveLocal(stored, paths));
		} catch (error) {
			const { code, message } = classify(error);
			fail(code, message);
		}
	}
	return config;
}

export async function loadLocalConfig(): Promise<LocalConfig> {
	const paths = getPaths();
	checkLegacyPersonal(paths);
	const { localPath, search } = paths;
	try {
		const fileContent = await fs.readFile(localPath, "utf-8");
		const local = effectiveLocal(
			decode(fileContent, { strict: false }) as unknown as LocalConfig,
			paths,
		);
		const storedConfig = await fs.readFile(paths.configPath, "utf8").then(
			(text) => {
				try {
					return decode(text, { strict: false }) as unknown as Config;
				} catch {
					return undefined;
				}
			},
			() => undefined,
		);
		if (storedConfig) {
			const config = effectiveConfig(storedConfig, paths);
			const type = config.source?.type;
			if (isSourceType(type)) {
				try {
					sourceOf(config).validateConfig?.(config, local);
				} catch (error) {
					const { code, message } = classify(error);
					fail(code, message);
				}
			}
		}
		return local;
	} catch (error) {
		console.error(`Error: ${localPath} not found.`);
		reportSearchRange(search);
		console.error("Run `bun run init` to create local configuration.");
		const { code } = classify(error);
		exitAs(
			code === "internal" ? "not_found" : code,
			`${localPath} not found.`,
			{ path: localPath },
		);
	}
}

/** Get current user keys as an array (normalizes single string to array) */
export function getCurrentUserKeys(localConfig: LocalConfig): string[] {
	if (Array.isArray(localConfig.current_user)) {
		return localConfig.current_user;
	}
	return localConfig.current_user ? [localConfig.current_user] : [];
}

/**
 * The owner identities (the registry's `ownerIdentity`: an email, or a
 * forge login) of all configured current users. Empty when no user is
 * configured (team-wide mode), except for an app actor told whose tickets
 * to track.
 */
export function getUserIdentities(
	config: Config,
	localConfig: LocalConfig,
): string[] {
	const userKeys = getCurrentUserKeys(localConfig);

	if (userKeys.length === 0) {
		return appActorUserEmails(config); // No user filter = all users
	}

	// Each source matches a user by its owner identity (the registry's wiring)
	const { ownerIdentity } = sourceOf(config);
	const identities: string[] = [];
	for (const key of userKeys) {
		const user = config.users[key];
		if (!user) {
			console.error(`Error: User "${key}" not found in config.toon`);
			console.error(`Available users: ${Object.keys(config.users).join(", ")}`);
			exitAs("not_found", `User "${key}" not found in config.toon`, {
				user: key,
				available: Object.keys(config.users),
			});
		}
		const identity = ownerIdentity(user);
		if (identity) {
			identities.push(identity);
		}
	}
	return identities;
}

/**
 * @deprecated Use getUserIdentities(config, localConfig): a forge matches
 * users by login, not email. Loads both configs and returns the current
 * users' owner identities.
 */
export async function getUserEmails(): Promise<string[]> {
	const localConfig = await loadLocalConfig();
	const config = await loadConfig();
	return getUserIdentities(config, localConfig);
}

/** Every assignee of a cached ticket, by owner identity. */
export function assigneesOf(
	task: Pick<Task, "assignee" | "assignees">,
): string[] {
	if (task.assignees && task.assignees.length > 0) return task.assignees;
	return task.assignee ? [task.assignee] : [];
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
		exitAs("not_found", "No current user configured.");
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
		fail("auth", `Error: ${(error as Error).message}`);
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
		exitAs("auth", (error as Error).message);
	}
}

/** config.toon may hold source credentials (source.trello): a new one is private. */
/** Refused while a migration runs or is unfinished, as every store write is. */
export async function saveConfig(config: Config): Promise<void> {
	await refuseDuringMigration();
	await saveConfigParts(config);
}

export async function saveLocalConfig(config: LocalConfig): Promise<void> {
	await refuseDuringMigration();
	await saveLocalParts(config);
}

// Get first team key from config
export function getDefaultTeamKey(config: Config): string {
	const keys = Object.keys(config.teams);
	if (keys.length === 0) {
		fail("not_found", "Error: No teams defined in config.toon");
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
		exitAs("not_found", `Team "${key}" not found in config.toon`, {
			team: key,
			available: Object.keys(config.teams),
		});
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

	const kept: Task = { ...task };
	const branch = existingTask.branch ?? task.branch;
	const estimate = existingTask.estimate ?? task.estimate;
	const reviewPushedAt = existingTask.reviewPushedAt || task.reviewPushedAt;
	// A field neither copy has stays out: cycle.toon would store it as null
	if (branch != null) kept.branch = branch;
	if (estimate != null) kept.estimate = estimate;
	if (reviewPushedAt) kept.reviewPushedAt = reviewPushedAt;
	else delete kept.reviewPushedAt;
	return kept;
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
 * If the task exists (matched by id), it is replaced, keeping the branch,
 * estimate, and review record cycle.toon holds. Otherwise it is appended.
 * `cycleData` is changed to what was written and returned.
 */
export async function upsertTaskInCycleData(
	task: Task,
	cycleData: CycleData | null,
): Promise<CycleData> {
	if (!cycleData) {
		fail("not_found", "No cycle data found. Run ttt sync first.");
	}
	const written = await writeTickets("api", (current) => {
		if (!current) {
			// cycle.toon is gone: write the caller's copy with the task
			const { cycleId, cycleName } = cycleData;
			const index = cycleData.tasks.findIndex((t) => t.id === task.id);
			const tasks =
				index >= 0
					? cycleData.tasks.map((t, i) =>
							i === index ? preserveLocalTaskFields(task, t) : t,
						)
					: [...cycleData.tasks, task];
			return {
				cycle: { cycleId, cycleName },
				tickets: tasks.map((t) => ({ id: t.id, fields: {}, add: t })),
			};
		}
		const existing = current.tasks.find((t) => t.id === task.id);
		const fields = existing
			? fieldsOf(preserveLocalTaskFields(task, existing), WRITERS.api)
			: {};
		return { tickets: [{ id: task.id, fields, add: task }] };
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
		fail("not_found", "No cycle data found. Run ttt sync first.");
	}
	const written = await writeTickets("cancel", (current) => {
		if (!current) {
			const { cycleId, cycleName } = cycleData;
			return {
				cycle: { cycleId, cycleName },
				tickets: cycleData.tasks
					.filter((t) => t.id !== taskId)
					.map((t) => ({ id: t.id, fields: {}, add: t })),
			};
		}
		return { remove: [taskId] };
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
	return { ...remoteIssueToTask(issue, sourceType), localStatus };
}
