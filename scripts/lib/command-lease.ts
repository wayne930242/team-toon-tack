/**
 * Leases of the commands that write tickets, work orders, the source, or
 * the config: `.ttt/leases/<pid>.<random>.toon`, one per running command.
 *
 * A command takes its lease before it reads anything, then checks for a
 * migration's marker and refuses when one exists; `ttt migrate` writes its
 * marker first, then refuses while any live lease exists. Each side writes
 * before it reads what the other wrote, so one of them always sees the
 * other: no command reads the old source and ids before a migration and
 * writes after it (A-F018b). A lease goes when its command exits; one a
 * killed command left behind names a process that is gone and is ignored.
 *
 * Imports nothing from utils.ts, so the command entry can take a lease
 * before the command loads anything.
 */
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { decode, encode } from "@toon-format/toon";
import { processAlive } from "./file-lock.js";

export interface Lease {
	pid: number;
	host: string;
	/** The command and its subcommand, for messages */
	command: string;
	started_at: string;
}

export function leasesDir(baseDir: string): string {
	return path.join(baseDir, "leases");
}

/**
 * Take a lease in `baseDir` (a `.ttt` directory) for `command`. Returns its
 * file, or undefined when `baseDir` does not exist: no workspace, so no
 * migration to guard against, and no directory is made for one.
 */
export function takeLease(
	baseDir: string,
	command: string,
): string | undefined {
	if (!existsSync(baseDir)) return undefined;
	const dir = leasesDir(baseDir);
	mkdirSync(dir, { recursive: true });
	const name = `${process.pid}.${Math.random().toString(36).slice(2)}`;
	const file = path.join(dir, `${name}.toon`);
	const lease: Lease = {
		pid: process.pid,
		host: os.hostname(),
		command,
		started_at: new Date().toISOString(),
	};
	// Whole or not at all: a reader never sees half a lease. Private
	// (0600), as config.toon is
	const temp = `${file}.tmp`;
	writeFileSync(temp, encode(lease), { encoding: "utf8", mode: 0o600 });
	renameSync(temp, file);
	return file;
}

export function releaseLease(file: string | undefined): void {
	if (file) rmSync(file, { force: true });
}

/** A lease whose command still runs: on this host and its process alive. */
function live(lease: Lease): boolean {
	return lease.host !== os.hostname() || processAlive(lease.pid);
}

/**
 * The leases in `baseDir` whose commands still run. One whose process is
 * gone is removed. A lease from another host counts as live: its process
 * cannot be checked from here.
 */
export function liveLeases(baseDir: string): Lease[] {
	const dir = leasesDir(baseDir);
	if (!existsSync(dir)) return [];
	const found: Lease[] = [];
	for (const name of readdirSync(dir)) {
		if (!name.endsWith(".toon")) continue;
		const file = path.join(dir, name);
		let lease: Lease;
		try {
			lease = decode(readFileSync(file, "utf8"), {
				strict: false,
			}) as unknown as Lease;
		} catch {
			// Gone meanwhile: its command exited
			continue;
		}
		if (live(lease)) found.push(lease);
		else rmSync(file, { force: true });
	}
	return found;
}

export function describeLease(lease: Lease): string {
	return `ttt ${lease.command} (pid ${lease.pid}@${lease.host}, since ${lease.started_at})`;
}
