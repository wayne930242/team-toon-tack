/**
 * Adapter factory for creating task source adapters
 */

import type { Config } from "../../utils.js";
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
 * unknown source type throws
 */
export function createAdapter(config: Config): TaskSourceAdapter {
	return sourceOf(config).createAdapter(config);
}

/**
 * Check if the given source type is valid
 */
export function isValidSourceType(type: string): type is TaskSourceType {
	return isSourceType(type);
}
