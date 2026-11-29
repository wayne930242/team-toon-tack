import { syncLinear } from "./lib/sync/linear.js";
import { syncTrello } from "./lib/sync/trello.js";
import {
	getPaths,
	getSourceType,
	loadConfig,
	loadLocalConfig,
} from "./utils.js";

async function sync() {
	const args = process.argv.slice(2);

	// Handle help flag
	if (args.includes("--help") || args.includes("-h")) {
		console.log(`Usage: ttt sync [issue-id] [--all] [--update]

Sync issues from Linear to local cycle.ttt file. With the local source
(ttt init --source local) there is nothing to sync: commands write the board.

Arguments:
  issue-id    Optional. Sync only this specific issue (e.g., MP-624)

Options:
  --all       Sync all issues regardless of status (default: only Todo/In Progress)
  --update    Push local status changes to Linear (for local mode users)
              This updates Linear with your local in-progress/completed statuses

What it does:
  - Fetches active cycle from Linear
  - Downloads issues with Todo/In Progress status (or all with --all)
  - Filters by current_user assignee (all users if none configured)
  - Filters by label if configured
  - Preserves local status for existing tasks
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

	// Parse issue ID argument (if provided)
	const singleIssueId = args.find(
		(arg) => !arg.startsWith("-") && arg.match(/^[A-Z]+-\d+$/i),
	);

	const config = await loadConfig();
	const localConfig = await loadLocalConfig();
	const { outputPath } = getPaths();

	// Check source type and branch
	const sourceType = getSourceType(config);
	if (sourceType === "local") {
		// The board under .ttt/local is the source itself; commands write it
		// and cycle.toon together, so there is no remote to pull from
		console.log(
			"Source is the local board (.ttt/local): nothing to sync. Commands update the board directly; 'ttt show --remote' lists the whole board.",
		);
		return;
	}
	if (sourceType === "trello") {
		await syncTrello(config, localConfig, {
			shouldUpdate,
			syncAll,
			singleIssueId,
			outputPath,
		});
		return;
	}

	await syncLinear(config, localConfig, {
		shouldUpdate,
		syncAll,
		singleIssueId,
		outputPath,
	});
}

sync().catch(console.error);
