/**
 * The local task source: a Linear-shaped work board kept in the work store
 * (`@weihung1017/work-store`), shared with sb's pool, with no remote
 * service behind it.
 *
 *   <configHome>/projects/<key>/work/store.json   ext.ttt.board: team name,
 *                                                 statuses, labels, cycle
 *   <configHome>/projects/<key>/work/counter.json the alias prefix (the team
 *                                                 key) and next number
 *   <configHome>/projects/<key>/work/records/     one record per issue
 *
 * ttt 3 kept the board under `.ttt/local/`; `ttt migrate --to-store` moves
 * it, and ttt refuses to run against it until then.
 */
import type { ErrorCode } from "../machine/index.js";

/** Workflow state types, as Linear names them. */
export const LOCAL_STATUS_TYPES = [
	"backlog",
	"unstarted",
	"started",
	"completed",
	"canceled",
] as const;
export type LocalStatusType = (typeof LOCAL_STATUS_TYPES)[number];

export interface LocalStatusDef {
	/** Stable id the adapter hands out as `statusId` */
	id: string;
	name: string;
	type: LocalStatusType;
}

export interface LocalLabelDef {
	id: string;
	name: string;
	color?: string;
}

export interface LocalCycle {
	id: string;
	name: string;
	start_date?: string;
	end_date?: string;
}

/** What `store.json.ext.ttt.board` holds: the board's definition. */
export interface LocalBoardDef {
	name: string;
	statuses: LocalStatusDef[];
	labels: LocalLabelDef[];
	current_cycle?: LocalCycle;
}

export interface LocalBoard {
	version: 1;
	team: { key: string; name: string };
	/**
	 * Number the next issue gets: the store's counter. It only grows: a
	 * number once handed out is never handed out again.
	 */
	next_number: number;
	statuses: LocalStatusDef[];
	labels: LocalLabelDef[];
	current_cycle?: LocalCycle;
}

/**
 * `blocks` and `blocked_by` are two sides of one relation; the store writes
 * both issues. `related` is symmetric.
 */
export const LOCAL_RELATION_TYPES = [
	"blocks",
	"blocked_by",
	"related",
] as const;
export type LocalRelationType = (typeof LOCAL_RELATION_TYPES)[number];

export interface LocalRelation {
	type: LocalRelationType;
	/** Identifier of the other issue */
	issue: string;
}

export interface LocalComment {
	id: string;
	body: string;
	/** Display name of the author */
	user?: string;
	/** Id of the author in config.users (older comments have only `user`) */
	user_id?: string;
	/**
	 * Set instead of `user_id` when the writer was no configured user
	 * (TTT_ACTOR or the OS user): such a comment has no configured author.
	 * A comment with neither field was written before ttt recorded them
	 */
	unconfigured?: boolean;
	created_at: string;
}

/** Who holds a claimed record other than a person: an sb session or device. */
export interface LocalHolder {
	kind: "session" | "user" | "device";
	/** The session id, user id, or device id */
	id: string;
	name?: string;
}

/**
 * A record of the work store as the local board shows it. Read-only: every
 * change goes through the store's ops (lib/local/moves.ts).
 */
export interface LocalIssue {
	/** The record's uid, `p_` and 10 base32 */
	uid?: string;
	/** `<TEAM KEY>-<number>`, e.g. MP-12: the record's alias */
	identifier: string;
	/** Former ids that still name the record (a re-prefix, a migration) */
	aliases?: string[];
	number: number;
	title: string;
	description?: string;
	/** Status name, one of board.statuses */
	state: string;
	/** 0 none, 1 urgent, 2 high, 3 medium, 4 low */
	priority: number;
	/** Label names, each one of board.labels */
	labels: string[];
	/** User id from config.toon users */
	assignee?: string;
	/** The holder of a claimed record (absent unless claimed) */
	holder?: LocalHolder;
	/** Estimate points, as Linear counts them */
	estimate?: number;
	/** Identifier of the parent issue; children are the issues naming it */
	parent?: string;
	relations: LocalRelation[];
	comments: LocalComment[];
	/** Cycle id from board.current_cycle at creation */
	cycle?: string;
	/** User id of whoever created it */
	creator?: string;
	created_at: string;
	updated_at: string;
	started_at?: string;
	completed_at?: string;
	canceled_at?: string;
}

export class LocalBoardError extends Error {
	readonly errorCode: ErrorCode = "refused";
	constructor(message: string) {
		super(message);
		this.name = "LocalBoardError";
	}
}
