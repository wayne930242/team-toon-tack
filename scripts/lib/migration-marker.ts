/**
 * The marker of a running or unfinished migration: `.ttt/migration.toon`.
 *
 * `ttt migrate` writes it first, before it reads or writes anything else,
 * then refuses while any command holds a lease (lib/command-lease.ts); it
 * removes it only after the switch is verified. While it exists, every
 * command that writes refuses at its entry (lib/command-entry.ts), so none
 * spans the migration; the one write each store has (updateCycleData,
 * writeOrderFile, the local board's writers) checks it too, as a backstop.
 * Reading still works.
 *
 * Once the run has its switch planned, the marker records the plan: the
 * moves, the order note, and the config.toon and local.toon to write. The
 * switch runs from the plan as the marker holds it, and a rerun finishes it
 * the same way, never from config.toon, which a crash may have left half
 * switched (A-F019, A-F020).
 *
 * Imports nothing from utils.ts at run time, so the stores utils.ts reads
 * can use it.
 */
import { readFileSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { decode, encode } from "@toon-format/toon";
import type { Config, LocalConfig } from "../utils.js";
import { writeFileAtomic } from "./atomic-file.js";
import { processAlive } from "./file-lock.js";
import type { ErrorCode } from "./machine/index.js";
import { getPaths } from "./paths.js";

/** One ticket the migration moves: its local id and its Linear issue. */
export interface MigrationMove {
	local: string;
	/** Linear UUID */
	id: string;
	/** Linear identifier (ENG-2) */
	identifier: string;
}

/** The switch to the new source, planned before its first write. */
export interface SwitchPlan {
	/** Linear team key */
	team: string;
	/** The migration's started_at (its journal's), which names its order notes */
	started_at: string;
	/** When the switch was planned */
	planned_at: string;
	/** The moves, local id to Linear issue */
	tickets: MigrationMove[];
	/** Board status name to Linear state name, for the cached tickets */
	statuses: { local: string; linear: string }[];
	/** cycle.toon's cycle name after the switch */
	cycle_name: string;
	/** Who the work orders' notes of the switch name */
	by: string;
	/** config.toon after the switch */
	config: Config;
	/** local.toon after the switch, current_user mapped already */
	local: LocalConfig;
	/** No Linear user matched current_user: local.toon tracks all users */
	no_current_user?: boolean;
}

export interface MigrationMarker {
	/** The source the run moves the workspace to */
	to: "linear" | "itsaplan";
	/** When the run began */
	marked_at: string;
	/** The run's process, for messages: whether it still runs */
	pid?: number;
	host?: string;
	/** Absent until the run has planned its switch */
	switch?: SwitchPlan; // Legacy repo-carried plans are not trusted.
	plan_id?: string;
	/**
	 * It's a Plan: the switch is planned in the run's journal in the
	 * personal directory; a rerun finishes it from there
	 */
	planned?: boolean;
}

/** The marker of the `.ttt` at `baseDir` (default: the one commands use). */
export function markerPath(baseDir = getPaths().baseDir): string {
	return path.join(baseDir, "migration.toon");
}

/** A write refused while a migration's switch is unfinished. */
export class MigrationInProgressError extends Error {
	readonly errorCode: ErrorCode = "conflict";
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

/** The marker as it is now, read at once (a signal handler cannot wait). */
export function readMarkerSync(
	file = markerPath(),
): MigrationMarker | undefined {
	try {
		return decode(readFileSync(file, "utf8"), {
			strict: false,
		}) as unknown as MigrationMarker;
	} catch {
		return undefined;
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
	await writeFileAtomic(markerPath(), encode(marker), { newFileMode: 0o600 });
}

export async function removeMarker(): Promise<void> {
	await fs.rm(markerPath(), { force: true });
}

/**
 * Throws, before anything is written, while a migration of the `.ttt` at
 * `baseDir` runs or is unfinished, unless this process runs that migration.
 */
export async function refuseDuringMigration(
	baseDir = getPaths().baseDir,
): Promise<void> {
	if (migrating) return;
	const marker = markerPath(baseDir);
	try {
		await fs.access(marker);
	} catch {
		return;
	}
	throw new MigrationInProgressError(migrationInProgressMessage(marker));
}

/**
 * Why a write refuses while the marker `file` exists, and what to do: a
 * marker with a plan stays until a rerun finishes the switch; one without
 * means nothing of the switch was written, so a rerun or removing it is
 * safe once its run is gone (R9C-F001).
 */
export const legacySwitchRecovery =
	"Pre-3.21 migration: leave the marker intact. In a trusted backup of the original workspace taken after the interruption (not a plan from Git), confirm its journal names the intended Linear team. Use the previous ttt version that started the migration: check ttt --version, then run ttt migrate --to linear there. Verify the journal has finished_at and the marker is gone before upgrading. Without a trusted copy, stop and recover the backup; do not run an unverified plan.";
export function migrationInProgressMessage(file: string): string {
	const marker = readMarkerSync(file);
	if (marker?.switch) return legacySwitchRecovery;
	const itsaplan = marker?.to === "itsaplan";
	const target = itsaplan ? "It's a Plan" : "Linear";
	const command = `ttt migrate --to ${itsaplan ? "itsaplan" : "linear"}`;
	if (marker?.plan_id || marker?.planned) {
		return `A migration to ${target} did not finish its switch (${file}): until it does, work orders, cycle.toon, and the ${itsaplan ? "old source" : "local board"} may name one ticket by two ids, so nothing is written. If no 'ttt migrate' runs, run '${command}' to finish it; do not remove the file.`;
	}
	const here = marker?.pid !== undefined && marker.host === os.hostname();
	if (here && processAlive(marker.pid as number)) {
		return `A migration to ${target} is running (${file}, pid ${marker.pid}), so nothing is written. Wait for it to finish.`;
	}
	return `A migration to ${target} ${here ? `(pid ${marker?.pid}) stopped` : "is running, or stopped,"} before it planned its switch (${file}): nothing of the switch was written, and nothing is written while the file exists. If no 'ttt migrate' runs, rerun '${command}' or remove that file: either is safe.`;
}
