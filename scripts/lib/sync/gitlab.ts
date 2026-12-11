/**
 * `ttt sync` on GitLab: the adapter sync's phases, with the project
 * standing in for the cycle (milestones are not cycles in this release).
 */
import type { Config, LocalConfig } from "../../utils.js";
import { gitlabProjectOf } from "../adapters/registry.js";
import { syncThroughAdapter } from "./adapter.js";
import type { SyncOptions } from "./merge.js";

export async function syncGitLab(
	config: Config,
	localConfig: LocalConfig,
	options: SyncOptions,
) {
	const project = gitlabProjectOf(config);
	return syncThroughAdapter(config, localConfig, options, {
		sourceName: "GitLab",
		sourceType: "gitlab",
		noun: { one: "issue", many: "issues" },
		connectionHelp: [
			`Check 'glab auth status --hostname ${project.host}' and that this login can read ${project.project}.`,
		],
		cycleOf: () => ({
			cycleId: project.project,
			cycleName: project.project,
		}),
	});
}
