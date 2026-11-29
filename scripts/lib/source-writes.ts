/**
 * A source that only reads (the registry entry's `readOnly`) refuses every
 * command that would write to it, before the command reads or writes
 * anything, so no write half-works.
 */
import type { Config } from "../utils.js";
import { sourceOf } from "./adapters/registry.js";

/** Exits 1 when the configured source does not take `command`'s writes. */
export function refuseReadOnlySource(config: Config, command: string): void {
	const { readOnly, name } = sourceOf(config);
	if (!readOnly) return;
	console.error(
		`Error: '${command}' writes to ${name}: ${readOnly}. Reads work: ttt sync, ttt show, ttt show --remote.`,
	);
	process.exit(1);
}
