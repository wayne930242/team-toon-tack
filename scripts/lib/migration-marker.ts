/**
 * The marker of a migration whose switch has begun: `.ttt/migration.toon`.
 *
 * `ttt migrate` writes it before the first of its cycle.toon, work-order,
 * and config.toon writes, and removes it only after config.toon names the
 * new source. While it exists, those files may name one ticket by two ids
 * (work orders already holding Linear ids while config.toon still names
 * the local board), so every write of cached tickets, work orders, or the
 * local board refuses (A-F018): `refuseDuringMigration` is called by the
 * one write each of them has (updateCycleData, writeOrderFile, the local
 * board's writers). Reading still works. A rerun of `ttt migrate` finishes
 * the switch from the marker and removes it.
 *
 * Imports nothing from utils.ts, so the stores utils.ts reads can use it.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { decode, encode } from "@toon-format/toon";
import { writeFileAtomic } from "./atomic-file.js";
import { getPaths } from "./paths.js";

/** One ticket the migration moves: its local id and its Linear issue. */
export interface MigrationMove {
	local: string;
	/** Linear UUID */
	id: string;
	/** Linear identifier (ENG-2) */
	identifier: string;
}

export interface MigrationMarker {
	to: "linear";
	/** Linear team key */
	team: string;
	/** The migration's started_at (its journal's), which names its order notes */
	started_at: string;
	/** When the switch began */
	marked_at: string;
	/** The planned moves, local id to Linear issue */
	tickets: MigrationMove[];
}

export function markerPath(): string {
	return path.join(getPaths().baseDir, "migration.toon");
}

/** A write refused while a migration's switch is unfinished. */
export class MigrationInProgressError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "MigrationInProgressError";
	}
}

/** True while this process runs the migration: its own writes pass. */
let migrating = false;

/** Run `migration` as the migration, whose writes the marker lets pass. */
export async function asMigration<T>(migration: () => Promise<T>): Promise<T> {
	migrating = true;
	try {
		return await migration();
	} finally {
		migrating = false;
	}
}

export async function readMarker(): Promise<MigrationMarker | undefined> {
	try {
		return decode(await fs.readFile(markerPath(), "utf8"), {
			strict: false,
		}) as unknown as MigrationMarker;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
}

export async function writeMarker(marker: MigrationMarker): Promise<void> {
	await writeFileAtomic(markerPath(), encode(marker));
}

export async function removeMarker(): Promise<void> {
	await fs.rm(markerPath(), { force: true });
}

/**
 * Throws, before anything is written, while a migration's switch is
 * unfinished, unless this process runs that migration.
 */
export async function refuseDuringMigration(): Promise<void> {
	if (migrating) return;
	try {
		await fs.access(markerPath());
	} catch {
		return;
	}
	throw new MigrationInProgressError(
		`A migration to Linear has not finished switching (${markerPath()}): until it does, work orders, cycle.toon, and the local board may name one ticket by two ids, so nothing is written. Run 'ttt migrate --to linear' to finish it.`,
	);
}
