/**
 * The task sources ttt knows, by `source.type` in config.toon: each one's
 * name, its line in init's source menu, the shape of its ticket ids, what
 * it can do, and its wiring: the adapter, the init flow, the sync, and the
 * identity owners are matched by. A command asks the registry instead of comparing the source's name,
 * so a new source is one entry here and one adapter.
 */
import type { Config, LocalConfig, UserConfig } from "../../utils.js";
import type { InitOptions, InitPaths } from "../init/types.js";
import { exitAs } from "../machine/index.js";
import { registerSecret } from "../machine/redact.js";
import type { SyncOptions } from "../sync/linear.js";
import type { SourceRead } from "../sync/merge.js";
import { workspaceTransport } from "./forge/auth.js";
import { forgeCapabilities, forgeMissingCapability } from "./forge/entry.js";
import {
	defaultForgeKey,
	FORGE_TICKET_INPUT,
	type ForgeRepo,
	parseForgeTicket,
} from "./forge/ticket-ref.js";
import { GitHubAdapter } from "./github-adapter.js";
import { GitLabAdapter } from "./gitlab-adapter.js";
import {
	ITSAPLAN_TICKET_ID,
	itsaplanTargetOf,
	workspaceItsaplanAdapter,
} from "./itsaplan-adapter.js";
import { LinearAdapter } from "./linear-adapter.js";
import { searchLinearText } from "./linear-text-search.js";
import { LocalAdapter } from "./local-adapter.js";
import { TrelloAdapter } from "./trello-adapter.js";
import type {
	IssueTextSearch,
	SourceIssue,
	TaskSourceAdapter,
	TaskSourceType,
	TicketInput,
} from "./types.js";

export interface SourceCapabilities {
	/** Tickets live in dated cycles */
	cycles: boolean;
	/** A ticket can have a parent ticket */
	parents: boolean;
	/** Tickets carry a creator a filter can match */
	creatorFilter: boolean;
	/** `completion_mode` and the parent rules apply when a ticket completes */
	completionModes: boolean;
	/** `ttt done` reads the whole ticket back from the source and records it */
	fullReadBack: boolean;
	/** `ttt create` takes its list ids from cycle.toon and defaults to todo */
	createNeedsCycleData: boolean;
	/** An OAuth app (not a person) may be the API actor */
	appActor: boolean;
	/** The source is the local board in the work store itself: nothing to sync */
	localBoard: boolean;
	/** `claim next` with nothing assigned takes the unassigned Todo tickets */
	handsOutUnassigned: boolean;
	/** The source has an in-progress status a claim moves a ticket to */
	claims: boolean;
	/** The source has a review status (`order review`, `status --set in-review`) */
	reviews: boolean;
	/** A ticket can be canceled at the source */
	cancels: boolean;
	/** Tickets carry a priority ttt can write */
	priorities: boolean;
	/** A ticket can have several assignees */
	multiAssignee: boolean;
	/** `ttt config teams|filters|status` (Linear teams and workflow states) apply */
	linearConfig: boolean;
	/** Pull or merge request descriptions hold work orders (`export --to-pr`) */
	pullDescriptions: boolean;
}

/** `ttt init --source <type>` for one source. */
export type InitFlow = (
	options: InitOptions,
	paths: InitPaths,
) => Promise<void>;

/** `ttt sync` for one source. */
export type Syncer = (
	config: Config,
	localConfig: LocalConfig,
	options: SyncOptions,
) => Promise<SourceRead[]>;

export interface SourceEntry {
	type: TaskSourceType;
	/** The source's name in messages ("Linear: MP-1 → Done") */
	name: string;
	/** Its line in `ttt init`'s source menu, which lists the entries in order */
	menu: { label: string; description: string };
	/** A ticket id `ttt sync <id>` takes as a single ticket */
	singleIssueId: RegExp;
	/**
	 * What a typed ticket names: the id ttt keeps it under, or a refusal
	 * (another repo, a pull request). Every command reads ticket arguments
	 * through it (resolveTicketInput)
	 */
	parseTicketInput: (input: string, config: Config) => TicketInput;
	/**
	 * What the source can do. It may depend on the config: a forge claims
	 * only when an in-progress label is mapped
	 */
	capabilitiesOf: (config: Config) => SourceCapabilities;
	/** The adapter every command reaches the source through */
	createAdapter: (config: Config) => TaskSourceAdapter;
	/** Search titles and descriptions across configured teams, when supported. */
	searchText?: (options: IssueTextSearch) => Promise<SourceIssue[]>;
	/** The init flow, loaded when `ttt init` runs */
	loadInit: () => Promise<InitFlow>;
	/** The sync, loaded when `ttt sync` runs; null when there is nothing to pull */
	loadSync: (() => Promise<Syncer>) | null;
	/**
	 * What a configured user is matched by as a ticket's assignee or
	 * creator: the identity the source's owner filters take
	 */
	ownerIdentity: (user: UserConfig) => string | undefined;
	/**
	 * Why a capability the config can switch on is off, naming the config
	 * key that turns it on. Commands that need it refuse with this before
	 * they read or write the source
	 */
	missingCapability?: (
		capability: CapabilityNeed,
		config: Config,
	) => string | undefined;
}

/** The capabilities a command may need and refuse without. */
export type CapabilityNeed =
	| "claims"
	| "reviews"
	| "cancels"
	| "priorities"
	| "parents";

/** Every source today matches owners by email. */
const byEmail = (user: UserConfig): string | undefined =>
	user.email || undefined;

function trelloAdapter(config: Config): TaskSourceAdapter {
	const apiKey = config.source?.trello?.apiKey || process.env.TRELLO_API_KEY;
	const token = config.source?.trello?.token || process.env.TRELLO_TOKEN;

	registerSecret(apiKey);
	registerSecret(token);
	if (!apiKey || !token) {
		console.error("Error: Trello credentials not configured.");
		console.error("Set TRELLO_API_KEY and TRELLO_TOKEN environment variables,");
		console.error("or run 'ttt init --source=trello' to configure.");
		exitAs("auth", "Trello credentials not configured.");
	}

	return new TrelloAdapter(apiKey, token);
}

/** Forge users are matched by login: GitHub hides most emails. */
const byLogin = (user: UserConfig): string | undefined =>
	user.login || undefined;

/** The repo a GitHub workspace takes tickets from (`source.github`). */
export function githubRepoOf(config: Config): ForgeRepo {
	const github = config.source?.github;
	if (!github?.repo) {
		throw new Error(
			"source.github.repo is not set in config.toon: run 'ttt init --source github --repo <owner/name>'.",
		);
	}
	return {
		provider: "github",
		host: github.host || "github.com",
		project: github.repo,
		key: github.key || defaultForgeKey(github.repo),
	};
}

/** The project a GitLab workspace takes plain issues from (`source.gitlab`). */
export function gitlabProjectOf(config: Config): ForgeRepo {
	const gitlab = config.source?.gitlab;
	if (!gitlab?.project) {
		throw new Error(
			"source.gitlab.project is not set in config.toon: run 'ttt init --source gitlab --project <group/name>'.",
		);
	}
	return {
		provider: "gitlab",
		host: gitlab.host || "gitlab.com",
		project: gitlab.project,
		key: gitlab.key || defaultForgeKey(gitlab.project),
	};
}

const TEAM_KEY_ID = /^[A-Z]+-\d+$/i;

/** A team key in any case is the upper-case key; anything else as typed. */
function keyedTicketInput(input: string): TicketInput {
	const id = input.trim();
	return { ok: true, id: TEAM_KEY_ID.test(id) ? id.toUpperCase() : id };
}

/**
 * The local board numbers its issues `<KEY>-<n>` under its one team, so a
 * bare `n` or `#n` names `<KEY>-n`; anything else reads as a team key does.
 */
function localTicketInput(input: string, config: Config): TicketInput {
	const number = /^#?(\d+)$/.exec(input.trim())?.[1];
	const teams = Object.values(config.teams ?? {});
	if (number && teams.length === 1 && teams[0].id) {
		return { ok: true, id: `${teams[0].id.toUpperCase()}-${number}` };
	}
	return keyedTicketInput(input);
}

/**
 * An It's a Plan ticket is `<KEY>-<number>` of the workspace's project, so a
 * bare `n` or `#n` names `<KEY>-n`; a key in any case is upper-cased.
 */
function itsaplanTicketInput(input: string, config: Config): TicketInput {
	const typed = input.trim();
	const number = /^#?(\d+)$/.exec(typed)?.[1];
	if (number)
		return { ok: true, id: `${itsaplanTargetOf(config).key}-${number}` };
	return {
		ok: true,
		id: ITSAPLAN_TICKET_ID.test(typed) ? typed.toUpperCase() : typed,
	};
}

/** Why a cancel refuses on a project without a canceled column. */
function itsaplanMissingCapability(
	capability: CapabilityNeed,
	config: Config,
): string | undefined {
	if (capability !== "cancels" || itsaplanCancels(config)) return undefined;
	return "This It's a Plan project has no column of type canceled: add one there, then rerun 'ttt init' so config.toon lists it.";
}

/** The project has a canceled column (config.toon's statuses, from init). */
function itsaplanCancels(config: Config): boolean {
	return Object.values(config.statuses ?? {}).some(
		(status) => status.type === "canceled",
	);
}

/** A Trello card id is case-sensitive: it is taken as typed. */
const asTyped = (input: string): TicketInput => ({
	ok: true,
	id: input.trim(),
});
/** A Trello card's shortLink (what ttt shows as its id) or its full id */
const TRELLO_CARD_ID = /^(?:[A-Za-z0-9]{8}|[0-9a-f]{24})$/;

export const SOURCES: Record<TaskSourceType, SourceEntry> = {
	linear: {
		type: "linear",
		name: "Linear",
		searchText: searchLinearText,
		menu: {
			label: "Linear (recommended)",
			description: "Full feature support with cycles and workflows",
		},
		singleIssueId: TEAM_KEY_ID,
		parseTicketInput: keyedTicketInput,
		capabilitiesOf: () => ({
			cycles: true,
			parents: true,
			creatorFilter: true,
			completionModes: true,
			fullReadBack: true,
			createNeedsCycleData: false,
			appActor: true,
			localBoard: false,
			handsOutUnassigned: false,
			claims: true,
			reviews: true,
			cancels: true,
			priorities: true,
			multiAssignee: false,
			linearConfig: true,
			pullDescriptions: false,
		}),
		createAdapter: () => new LinearAdapter(),
		loadInit: async () => (await import("../init/linear-init.js")).initLinear,
		loadSync: async () => (await import("../sync/linear.js")).syncLinear,
		ownerIdentity: byEmail,
	},
	trello: {
		type: "trello",
		name: "Trello",
		menu: {
			label: "Trello",
			description: "Board-based task management with lists as statuses",
		},
		singleIssueId: TRELLO_CARD_ID,
		parseTicketInput: asTyped,
		capabilitiesOf: () => ({
			cycles: false,
			parents: false,
			creatorFilter: false,
			completionModes: false,
			fullReadBack: false,
			createNeedsCycleData: true,
			appActor: false,
			localBoard: false,
			handsOutUnassigned: false,
			claims: true,
			reviews: true,
			cancels: true,
			priorities: true,
			multiAssignee: false,
			linearConfig: false,
			pullDescriptions: false,
		}),
		createAdapter: trelloAdapter,
		loadInit: async () => (await import("../init/trello-init.js")).initTrello,
		loadSync: async () => (await import("../sync/trello.js")).syncTrello,
		ownerIdentity: byEmail,
	},
	local: {
		type: "local",
		name: "Local board",
		menu: {
			label: "Local board (no account)",
			description:
				"Issues kept in the work store, shared with every worktree; move them to Linear later with 'ttt migrate'",
		},
		singleIssueId: TEAM_KEY_ID,
		parseTicketInput: localTicketInput,
		capabilitiesOf: () => ({
			cycles: true,
			parents: true,
			creatorFilter: true,
			completionModes: false,
			fullReadBack: false,
			createNeedsCycleData: false,
			appActor: false,
			localBoard: true,
			handsOutUnassigned: true,
			claims: true,
			reviews: true,
			cancels: true,
			priorities: true,
			multiAssignee: false,
			linearConfig: false,
			pullDescriptions: false,
		}),
		createAdapter: (config) => new LocalAdapter(config),
		loadInit: async () => (await import("../init/local-init.js")).initLocal,
		// The local board in the work store is the source itself; commands write it
		// and cycle.toon together, so there is no remote to pull from
		loadSync: null,
		ownerIdentity: byEmail,
	},
	github: {
		type: "github",
		name: "GitHub",
		menu: {
			label: "GitHub",
			description:
				"Issues of one repository; statuses from existing labels you map",
		},
		singleIssueId: FORGE_TICKET_INPUT,
		parseTicketInput: (input, config) =>
			parseForgeTicket(input, githubRepoOf(config)),
		capabilitiesOf: (config) =>
			forgeCapabilities(config.source?.github?.labels ?? {}, {
				parents: true,
				cancels: () => true,
				multiAssignee: true,
			}),
		createAdapter: (config) => {
			const repo = githubRepoOf(config);
			return new GitHubAdapter(
				repo,
				config.source?.github?.labels ?? {},
				workspaceTransport("github", repo.host),
				config.users,
				config.source?.github?.app_slug,
			);
		},
		missingCapability: forgeMissingCapability("github", "GitHub"),
		loadInit: async () => (await import("../init/github-init.js")).initGitHub,
		loadSync: async () => (await import("../sync/github.js")).syncGitHub,
		ownerIdentity: byLogin,
	},
	gitlab: {
		type: "gitlab",
		name: "GitLab",
		menu: {
			label: "GitLab (preview)",
			description:
				"Plain issues of one project; statuses from existing labels you map",
		},
		singleIssueId: FORGE_TICKET_INPUT,
		parseTicketInput: (input, config) =>
			parseForgeTicket(input, gitlabProjectOf(config)),
		// A closed GitLab issue has no close reason: cancel needs a label
		capabilitiesOf: (config) =>
			forgeCapabilities(config.source?.gitlab?.labels ?? {}, {
				parents: false,
				cancels: (labels) => !!labels.canceled,
				multiAssignee: !!config.source?.gitlab?.multi_assignee,
			}),
		createAdapter: (config) => {
			const repo = gitlabProjectOf(config);
			return new GitLabAdapter(
				repo,
				config.source?.gitlab?.labels ?? {},
				workspaceTransport("gitlab", repo.host),
				config.users,
				!!config.source?.gitlab?.multi_assignee,
			);
		},
		missingCapability: forgeMissingCapability("gitlab", "GitLab"),
		loadInit: async () => (await import("../init/gitlab-init.js")).initGitLab,
		loadSync: async () => (await import("../sync/gitlab.js")).syncGitLab,
		ownerIdentity: byLogin,
	},
	itsaplan: {
		type: "itsaplan",
		name: "It's a Plan",
		menu: {
			label: "It's a Plan",
			description:
				"Issues of one project through its REST API; columns as statuses",
		},
		singleIssueId: ITSAPLAN_TICKET_ID,
		parseTicketInput: itsaplanTicketInput,
		capabilitiesOf: (config) => ({
			cycles: false,
			parents: true,
			creatorFilter: false,
			completionModes: false,
			fullReadBack: false,
			createNeedsCycleData: false,
			appActor: false,
			localBoard: false,
			handsOutUnassigned: false,
			claims: true,
			reviews: true,
			cancels: itsaplanCancels(config),
			priorities: true,
			multiAssignee: false,
			linearConfig: false,
			pullDescriptions: false,
		}),
		createAdapter: workspaceItsaplanAdapter,
		missingCapability: itsaplanMissingCapability,
		loadInit: async () =>
			(await import("../init/itsaplan-init.js")).initItsaplan,
		loadSync: async () => (await import("../sync/itsaplan.js")).syncItsaplan,
		ownerIdentity: byEmail,
	},
};

/** The repo or project of a forge workspace; undefined on other sources. */
export function forgeRepoOf(config: Config): ForgeRepo | undefined {
	const type = sourceOf(config).type;
	if (type === "github") return githubRepoOf(config);
	if (type === "gitlab") return gitlabProjectOf(config);
	return undefined;
}

/** The source of a config without `source`, and init's default. */
export const DEFAULT_SOURCE_TYPE: TaskSourceType = "linear";

export function isSourceType(type: unknown): type is TaskSourceType {
	return typeof type === "string" && Object.hasOwn(SOURCES, type);
}

/** Why a `source.type` is refused, and what ttt takes instead. */
export function unknownSourceMessage(type: unknown): string {
	return `Unknown source type "${String(type)}": ttt supports ${Object.keys(SOURCES).join(", ")}. Fix source.type in config.toon, or run 'ttt init --source <type>'.`;
}

/**
 * The configured source type; a config without `source` is Linear (configs
 * written before Trello). An unknown type throws: it never falls back to
 * Linear.
 */
export function sourceTypeOf(config: Config): TaskSourceType {
	const type: unknown = config.source?.type ?? DEFAULT_SOURCE_TYPE;
	if (!isSourceType(type)) throw new Error(unknownSourceMessage(type));
	return type;
}

/** The configured source's entry. */
export function sourceOf(config: Config): SourceEntry {
	return SOURCES[sourceTypeOf(config)];
}

export function sourceCapabilities(config: Config): SourceCapabilities {
	return sourceOf(config).capabilitiesOf(config);
}
