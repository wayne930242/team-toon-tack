/**
 * The migration's mapping file (migration-linear.toon in the personal
 * folder, beside the work store the board is in): our id for
 * every object created in Linear, and how far each create got. createOnce
 * makes a rerun look an id up instead of creating it twice.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { decode, encode } from "@toon-format/toon";
import { withRetry } from "../../utils.js";
import { writeFileAtomic } from "../atomic-file.js";
import { classify, type ErrorCode } from "../machine/index.js";
import { getPaths } from "../paths.js";

export class MigrateError extends Error {
	/** What the refusal means in the exit-code table (lib/machine) */
	constructor(
		message: string,
		readonly errorCode: ErrorCode = "refused",
	) {
		super(message);
	}
}

/** Another migrate run holds the lock; this one changed nothing. */
export class MigrateBusyError extends MigrateError {
	constructor(message: string) {
		super(message, "conflict");
	}
}

export interface Progress {
	/** Our UUID for the object in Linear */
	id: string;
	/** A create was sent; its outcome may be unknown */
	attempted: boolean;
	created: boolean;
}

export interface LabelEntry extends Progress {
	name: string;
	/** True when Linear already had this label (nothing to create) */
	existing: boolean;
}

export interface CommentEntry extends Progress {
	local: string;
}

export interface IssueEntry extends Progress {
	local: string;
	/** Linear identifier, known once created */
	identifier?: string;
	/**
	 * Local `updated_at` of the version Linear holds: recorded when the create
	 * is sent and after each update. A later local one is sent as an update.
	 */
	updated_at?: string;
	/** Local identifier of the parent Linear holds; absent for none */
	parent?: string;
	comments: CommentEntry[];
}

export interface RelationEntry extends Progress {
	from: string;
	to: string;
	type: "blocks" | "related";
}

export const describeRelation = (r: RelationEntry) =>
	`${r.from} ${r.type} ${r.to}`;

export interface MigrationFile {
	target: { team_id: string; team_name: string; team_key?: string };
	started_at: string;
	finished_at?: string;
	labels: LabelEntry[];
	issues: IssueEntry[];
	relations: RelationEntry[];
}

/** Where the run keeps its files: the personal folder, which holds `work/`. */
export function migrationDir(): string {
	return getPaths().personal;
}

export function mappingPath(): string {
	return path.join(migrationDir(), "migration-linear.toon");
}

/** Held by a real (not dry) run from start to end. */
export function lockPath(): string {
	return path.join(migrationDir(), "migration.lock");
}

export async function readMapping(): Promise<MigrationFile | undefined> {
	try {
		return decode(await fs.readFile(mappingPath(), "utf8"), {
			strict: false,
		}) as unknown as MigrationFile;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw new MigrateError(
			`${mappingPath()}: ${error instanceof Error ? error.message : error}`,
		);
	}
}

export async function writeMapping(mapping: MigrationFile): Promise<void> {
	await writeFileAtomic(mappingPath(), encode(mapping));
}

function message(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** True when Linear has the entity, false on its "not found" answer. */
async function exists(lookup: () => Promise<unknown>): Promise<boolean> {
	try {
		await withRetry(lookup);
		return true;
	} catch (error) {
		if (/not found/i.test(message(error))) return false;
		throw error;
	}
}

/**
 * Create once: an earlier attempt that may have reached Linear is looked up
 * first; a failed create is looked up before it counts as failed, since the
 * answer may be what got lost. `onAttempt` records, with the attempt, what
 * the create sends.
 */
export async function createOnce(
	entry: Progress,
	lookup: () => Promise<unknown>,
	create: () => Promise<{ success: boolean }>,
	save: () => Promise<void>,
	what: string,
	onAttempt?: () => void,
): Promise<void> {
	if (entry.created) return;
	if (entry.attempted && (await exists(lookup))) {
		entry.created = true;
		await save();
		return;
	}
	onAttempt?.();
	entry.attempted = true;
	await save();
	let failure: { code: ErrorCode; reason: string } | undefined;
	try {
		const payload = await create();
		if (!payload.success) {
			failure = { code: "refused", reason: "Linear answered success=false" };
		}
	} catch (error) {
		failure = { code: classify(error).code, reason: message(error) };
	}
	if (failure && !(await exists(lookup))) {
		throw new MigrateError(
			`Creating ${what} failed: ${failure.reason}`,
			failure.code,
		);
	}
	entry.created = true;
	await save();
}

/** A team's estimate setting, as Linear names it. */
