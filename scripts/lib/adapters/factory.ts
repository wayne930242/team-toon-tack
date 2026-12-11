/**
 * Adapter factory for creating task source adapters
 */

import type { Config } from "../../utils.js";
import { withLocalBoard } from "./local-routing.js";
import { isSourceType, sourceOf, sourceTypeOf } from "./registry.js";
import type { TaskSourceAdapter, TaskSourceType } from "./types.js";

/**
 * Get the source type from config, defaulting to "linear" for backwards compatibility
 */
export function getSourceType(config: Config): TaskSourceType {
	return sourceTypeOf(config);
}

/**
 * Create the adapter of the source in config (the registry's wiring); an
 * unknown source type throws. A remote source's adapter also reaches the
 * local board beside it (local-routing.ts).
 */
export function createAdapter(config: Config): TaskSourceAdapter {
	const source = sourceOf(config);
	const adapter = source.createAdapter(config);
	return source.capabilitiesOf(config).localBoard
		? adapter
		: withLocalBoard(adapter, config);
}

/**
 * Check if the given source type is valid
 */
export function isValidSourceType(type: string): type is TaskSourceType {
	return isSourceType(type);
}
