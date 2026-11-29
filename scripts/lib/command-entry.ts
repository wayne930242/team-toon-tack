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

/**
 * True unless the command only reads: show, skill, a status without
 * `--set`, a config show, an order list or show, and help and version.
 * `migrate` takes none: it guards itself with its marker.
 */
export function takesLease(command: string, args: readonly string[]): boolean {
	switch (command) {
		case "show":
		case "skills":
		case "skill":
		case "help":
		case "version":
		case "migrate":
			return false;
		case "status":
			return args.includes("--set") || args.includes("-s");
		case "config":
			return args[0] !== undefined && args[0] !== "show";
		case "order":
			return !(
				args[0] === undefined ||
				["list", "show", "help", "--help", "-h"].includes(args[0])
			);
		default:
			return true;
	}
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
	const lease = takeLease(baseDir, args[0] ? `${command} ${args[0]}` : command);
	if (!lease) return;
	process.on("exit", () => releaseLease(lease));
	const marker = markerPath(baseDir);
	if (existsSync(marker)) {
		throw new MigrationInProgressError(migrationInProgressMessage(marker));
	}
}
