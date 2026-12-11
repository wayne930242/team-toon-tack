/**
 * Ticket arguments, read the one way every command reads them: through the
 * configured source's `parseTicketInput` (lib/adapters/registry.ts).
 */
import type { Config } from "../utils.js";
import { localTicketOf } from "./adapters/local-routing.js";
import { sourceOf } from "./adapters/registry.js";
import type { TicketInput } from "./adapters/types.js";
import { fail } from "./machine/index.js";

/**
 * What `input` names in this workspace, or why it names no ticket here. In
 * a remote workspace a local record of the work store is named
 * `local:<alias>` (local-routing.ts).
 */
export function parseTicketId(config: Config, input: string): TicketInput {
	const source = sourceOf(config);
	if (!source.capabilitiesOf(config).localBoard) {
		const local = localTicketOf(input);
		if (local) return { ok: true, id: local };
	}
	return source.parseTicketInput(input, config);
}

/**
 * The ticket id `input` names. An input the source refuses (another repo,
 * a pull request) exits 1 before the command reads or writes anything.
 */
export function resolveTicketInput(config: Config, input: string): string {
	const parsed = parseTicketId(config, input);
	if (!parsed.ok) {
		fail("usage", `Error: ${parsed.reason}`, { input });
	}
	return parsed.id;
}

/** Each of `inputs` resolved, in order, once each. */
export function resolveTicketInputs(
	config: Config,
	inputs: string[],
): string[] {
	return [...new Set(inputs.map((input) => resolveTicketInput(config, input)))];
}
