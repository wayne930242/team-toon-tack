/**
 * The task sources ttt knows, by `source.type` in config.toon: each one's
 * name, the shape of its ticket ids, and what it can do. A command asks the
 * registry what the source can do instead of comparing its name, so a new
 * source is one entry here and one adapter.
 */
import type { Config, TaskSourceType } from "../../utils.js";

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
	/** The source is the board under .ttt/local itself: nothing to sync */
	localBoard: boolean;
	/** `claim next` with nothing assigned takes the unassigned Todo tickets */
	handsOutUnassigned: boolean;
}

export interface SourceEntry {
	type: TaskSourceType;
	/** The source's name in messages ("Linear: MP-1 → Done") */
	name: string;
	/** A ticket id `ttt sync <id>` takes as a single ticket */
	singleIssueId: RegExp;
	capabilities: SourceCapabilities;
}

const TEAM_KEY_ID = /^[A-Z]+-\d+$/i;
/** A Trello card's shortLink (what ttt shows as its id) or its full id */
const TRELLO_CARD_ID = /^(?:[A-Za-z0-9]{8}|[0-9a-f]{24})$/;

export const SOURCES: Record<TaskSourceType, SourceEntry> = {
	linear: {
		type: "linear",
		name: "Linear",
		singleIssueId: TEAM_KEY_ID,
		capabilities: {
			cycles: true,
			parents: true,
			creatorFilter: true,
			completionModes: true,
			fullReadBack: true,
			createNeedsCycleData: false,
			appActor: true,
			localBoard: false,
			handsOutUnassigned: false,
		},
	},
	trello: {
		type: "trello",
		name: "Trello",
		singleIssueId: TRELLO_CARD_ID,
		capabilities: {
			cycles: false,
			parents: false,
			creatorFilter: false,
			completionModes: false,
			fullReadBack: false,
			createNeedsCycleData: true,
			appActor: false,
			localBoard: false,
			handsOutUnassigned: false,
		},
	},
	local: {
		type: "local",
		name: "Local board",
		singleIssueId: TEAM_KEY_ID,
		capabilities: {
			cycles: true,
			parents: true,
			creatorFilter: true,
			completionModes: false,
			fullReadBack: false,
			createNeedsCycleData: false,
			appActor: false,
			localBoard: true,
			handsOutUnassigned: true,
		},
	},
};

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
	const type: unknown = config.source?.type ?? "linear";
	if (!isSourceType(type)) throw new Error(unknownSourceMessage(type));
	return type;
}

/** The configured source's entry. */
export function sourceOf(config: Config): SourceEntry {
	return SOURCES[sourceTypeOf(config)];
}

export function sourceCapabilities(config: Config): SourceCapabilities {
	return sourceOf(config).capabilities;
}
