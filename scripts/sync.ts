import { sourceOf } from "./lib/adapters/registry.js";
import { type SyncOptions, syncLinear } from "./lib/sync/linear.js";
import { syncTrello } from "./lib/sync/trello.js";
import {
	type Config,
	getPaths,
	type LocalConfig,
	loadConfig,
	loadLocalConfig,
	type TaskSourceType,
} from "./utils.js";

/** How each source syncs; the local board is its own source and has none. */
const SYNCERS: Record<
	TaskSourceType,
	| ((
			config: Config,
			localConfig: LocalConfig,
			options: SyncOptions,
	  ) => Promise<void>)
	| null
> = {
	linear: syncLinear,
	trello: syncTrello,
	local: null,
};

async function sync() {
	const args = process.argv.slice(2);

	// Handle help flag
	if (args.includes("--help") || args.includes("-h")) {
		console.log(`Usage: ttt sync [issue-id] [--all] [--update]

Sync issues from Linear to local cycle.ttt file. With the local source
(ttt init --source local) there is nothing to sync: commands write the board.

Arguments:
  issue-id    Optional. Sync only this specific issue (e.g., MP-624; on
              Trello the card's shortLink, e.g., aB3dE5fG). A ticket the
              source does not have, or a failed lookup, exits 1 and
              changes nothing. With --update, only this ticket is pushed.

Options:
  --all       Sync all issues regardless of status (default: only Todo/In Progress)
  --update    Push local status changes to the source first (for local mode
              users): in-progress to the in-progress status, in-review to
              the testing status, completed to the done status. A ticket
              the source refuses keeps its local status; the rest still go
              and the sync exits 1. Without it, sync never writes to the
              source.

What it does:
  - Fetches active cycle from Linear
  - Downloads issues with Todo/In Progress status (or all with --all)
  - Filters by current_user assignee (all users if none configured)
  - Filters by label if configured
  - Remote mode: takes each ticket's status from the source
  - Local mode: keeps a local status until the source moves the ticket
  - Keeps tickets in progress or in review here while they are open at
    the source, even when they left the filter
  - Updates config with new cycle info

Examples:
  ttt sync              # Sync Todo/In Progress issues
  ttt sync --all        # Sync all issues regardless of status
  ttt sync MP-624       # Sync only this specific issue
  ttt sync --update     # Push local changes to Linear, then sync`);
		process.exit(0);
	}

	// Check for flags
	const shouldUpdate = args.includes("--update");
	const syncAll = args.includes("--all");

	const config = await loadConfig();
	const localConfig = await loadLocalConfig();
	const { outputPath } = getPaths();
	const source = sourceOf(config);

	// Parse issue ID argument (if provided)
	const singleIssueId = args.find(
		(arg) => !arg.startsWith("-") && source.singleIssueId.test(arg),
	);

	const syncer = SYNCERS[source.type];
	if (!syncer) {
		// The board under .ttt/local is the source itself; commands write it
		// and cycle.toon together, so there is no remote to pull from
		console.log(
			"Source is the local board (.ttt/local): nothing to sync. Commands update the board directly; 'ttt show --remote' lists the whole board.",
		);
		return;
	}
	await syncer(config, localConfig, {
		shouldUpdate,
		syncAll,
		singleIssueId,
		outputPath,
	});
}

sync().catch((error) => {
	console.error(error instanceof Error ? error.message : error);
	process.exitCode = 1;
});
