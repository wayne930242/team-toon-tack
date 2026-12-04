/**
 * A command that needs a capability the source lacks (a forge without a
 * mapped label has no In Progress) refuses before it reads or writes the
 * source, so no write half-works.
 */
import type { Config } from "../utils.js";
import {
	type CapabilityNeed,
	sourceCapabilities,
	sourceOf,
} from "./adapters/registry.js";
import { TttError } from "./machine/index.js";

const CAPABILITY_WORDS: Record<CapabilityNeed, string> = {
	claims: "has no In Progress status",
	reviews: "has no review status",
	cancels: "cannot cancel a ticket",
	priorities: "has no priority field",
	parents: "has no parent tickets",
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
	throw new TttError("refused", `Error: '${command}' is refused: ${why}.`, {
		capability,
		source: source.name,
	});
}
