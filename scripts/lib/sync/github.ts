/**
 * `ttt sync` on GitHub: the sync's phases (run.ts) through the adapter, with the repo standing in
 * for the cycle (GitHub has none in this release).
 */
import type { Config, LocalConfig } from "../../utils.js";
import { githubRepoOf } from "../adapters/registry.js";
import { syncThroughAdapter } from "./adapter.js";
import type { SyncOptions } from "./merge.js";

export async function syncGitHub(
	config: Config,
	localConfig: LocalConfig,
	options: SyncOptions,
) {
	const repo = githubRepoOf(config);
	return syncThroughAdapter(config, localConfig, options, {
		noun: { one: "issue", many: "issues" },
		connectionHelp: `Check 'gh auth status --hostname ${repo.host}' and that this login can read ${repo.project}.`,
		cycleOf: () => ({ cycleId: repo.project, cycleName: repo.project }),
	});
}
