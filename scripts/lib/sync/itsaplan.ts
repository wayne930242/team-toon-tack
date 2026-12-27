/**
 * `ttt sync` on It's a Plan: the adapter sync's phases, with the project
 * standing in for the cycle (ttt keeps its tickets by project).
 */
import type { Config, LocalConfig } from "../../utils.js";
import { itsaplanTargetOf } from "../adapters/itsaplan-adapter.js";
import { syncThroughAdapter } from "./adapter.js";
import type { SyncOptions } from "./merge.js";

export async function syncItsaplan(
	config: Config,
	localConfig: LocalConfig,
	options: SyncOptions,
) {
	const target = itsaplanTargetOf(config);
	return syncThroughAdapter(config, localConfig, options, {
		sourceName: "It's a Plan",
		sourceType: "itsaplan",
		noun: { one: "issue", many: "issues" },
		connectionHelp: [
			`Check the API key in the variable local.toon's itsaplan_api_key_env names (default ITSAPLAN_API_KEY), and that it can read project ${target.project} at ${target.baseUrl}.`,
		],
		cycleOf: (_teamId, teamName) => ({
			cycleId: target.project,
			cycleName: teamName ?? target.project,
		}),
	});
}
