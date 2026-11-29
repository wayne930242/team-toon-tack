/**
 * A source that only reads (the registry entry's `readOnly`) refuses every
 * command that would write to it, before the command reads or writes
 * anything, so no write half-works.
 */
import type { Config } from "../utils.js";
import {
	type CapabilityNeed,
	sourceCapabilities,
	sourceOf,
} from "./adapters/registry.js";

/** Exits 1 when the configured source does not take `command`'s writes. */
export function refuseReadOnlySource(config: Config, command: string): void {
	const { readOnly, name } = sourceOf(config);
	if (!readOnly) return;
	console.error(
		`Error: '${command}' writes to ${name}: ${readOnly}. Reads work: ttt sync, ttt show, ttt show --remote.`,
	);
	process.exit(1);
}

const CAPABILITY_WORDS: Record<CapabilityNeed, string> = {
	claims: "has no In Progress status",
	reviews: "has no review status",
	cancels: "cannot cancel a ticket",
	priorities: "has no priority field",
};

/**
 * Exits 1 when the configured source lacks `capability`, naming what turns
 * it on, before `command` reads or writes the source.
 */
export function refuseWithout(
	config: Config,
	capability: CapabilityNeed,
	command: string,
): void {
	if (sourceCapabilities(config)[capability]) return;
	const source = sourceOf(config);
	const why =
		source.missingCapability?.(capability, config) ??
		`${source.name} ${CAPABILITY_WORDS[capability]}`;
	console.error(`Error: '${command}' is refused: ${why}.`);
	process.exit(1);
}
