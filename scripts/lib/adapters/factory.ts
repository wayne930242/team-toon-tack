/**
 * Adapter factory for creating task source adapters
 */

import type { Config } from "../../utils.js";
import { LinearAdapter } from "./linear-adapter.js";
import { LocalAdapter } from "./local-adapter.js";
import { sourceTypeOf } from "./registry.js";
import { TrelloAdapter } from "./trello-adapter.js";
import type { TaskSourceAdapter, TaskSourceType } from "./types.js";

/**
 * Get the source type from config, defaulting to "linear" for backwards compatibility
 */
export function getSourceType(config: Config): TaskSourceType {
	return sourceTypeOf(config);
}

/**
 * Create an adapter instance based on the source type in config
 */
export function createAdapter(config: Config): TaskSourceAdapter {
	const sourceType = getSourceType(config);

	switch (sourceType) {
		case "linear":
			return new LinearAdapter();

		case "trello": {
			const apiKey =
				config.source?.trello?.apiKey || process.env.TRELLO_API_KEY;
			const token = config.source?.trello?.token || process.env.TRELLO_TOKEN;

			if (!apiKey || !token) {
				console.error("Error: Trello credentials not configured.");
				console.error(
					"Set TRELLO_API_KEY and TRELLO_TOKEN environment variables,",
				);
				console.error("or run 'ttt init --source=trello' to configure.");
				process.exit(1);
			}

			return new TrelloAdapter(apiKey, token);
		}

		case "local":
			return new LocalAdapter(config);

		default:
			console.error(`Error: Unknown source type "${sourceType}"`);
			process.exit(1);
	}
}

/**
 * Check if the given source type is valid
 */
export function isValidSourceType(type: string): type is TaskSourceType {
	return type === "linear" || type === "trello" || type === "local";
}
