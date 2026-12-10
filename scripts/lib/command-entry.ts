/**
 * The entry every `ttt` command passes before it reads anything: a command
 * that writes tickets, work orders, the source, or the config takes a lease
 * (lib/command-lease.ts), then refuses while a migration's marker exists.
 * `ttt migrate` writes its marker, then refuses while a lease exists, so no
 * writing command spans a migration (A-F018b), `init` included (A-F019).
 *
 * A command reads only when this says so; any other command, including one
 * added later, takes a lease.
 */
import { existsSync } from "node:fs";
import { releaseLease, takeLease } from "./command-lease.js";
import {
	MigrationInProgressError,
	markerPath,
	migrationInProgressMessage,
} from "./migration-marker.js";

/** This exact marker always routes init to resolution or an error, never to setup. */
export function isResolveInit(command: string, args: readonly string[]) {
	return command === "init" && args.includes("--resolve");
}

/**
 * True unless the command only reads: show, capabilities, skill, a status without
 * `--set`, a config show, an order list or show, help and version, and any
 * command asked for its help (`--help` or `-h` anywhere: every command then
 * prints its help and writes nothing). `migrate` takes none: it guards
 * itself with its marker.
 */
export function takesLease(command: string, args: readonly string[]): boolean {
	if (
		args.includes("--help") ||
		args.includes("-h") ||
		isResolveInit(command, args)
	)
		return false;
	switch (command) {
		case "attachments":
		case "comments":
		case "pickup":
		case "show":
		case "capabilities":
		case "skills":
		case "skill":
		case "help":
		case "version":
		case "migrate":
			return false;
		case "status":
			return args.includes("--set") || args.includes("-s");
		case "config":
			return args[0] !== undefined && args[0] !== "show" && args[0] !== "paths";
		case "label":
			return args[0] !== "list";
		case "order":
			return !(
				args[0] === undefined ||
				["list", "show", "help", "--help", "-h"].includes(args[0])
			);
		default:
			return true;
	}
}

/** Subcommands a lease may name; any other argument stays out of it. */
const SUBCOMMANDS: Readonly<Record<string, readonly string[]>> = {
	order: [
		"open",
		"set",
		"review",
		"train",
		"seal",
		"drop",
		"rework",
		"return",
		"carry",
		"export",
		"import",
		"reclaim",
		"close",
	],
	config: ["status", "filters", "teams"],
	label: ["create", "edit", "bind"],
};

/**
 * What a lease records of the command: its name, and its subcommand when
 * it is a known one. Never an argument's value, which may be a key
 * (`init --api-key=...`) a migrate refusal would print (R9C-F002).
 */
export function leaseName(command: string, args: readonly string[]): string {
	const sub = args[0];
	return sub !== undefined && SUBCOMMANDS[command]?.includes(sub)
		? `${command} ${sub}`
		: command;
}

/**
 * Pass the entry for `command` in the `.ttt` at `baseDir`: take its lease,
 * released when the process exits, then refuse while a migration's marker
 * exists. No `.ttt` there yet: nothing to migrate, so no lease.
 */
export function enterCommand(
	baseDir: string | null,
	command: string,
	args: readonly string[],
): void {
	if (baseDir === null || !takesLease(command, args)) return;
	const lease = takeLease(baseDir, leaseName(command, args));
	if (!lease) return;
	process.on("exit", () => releaseLease(lease));
	const marker = markerPath(baseDir);
	if (existsSync(marker)) {
		throw new MigrationInProgressError(migrationInProgressMessage(marker));
	}
}
