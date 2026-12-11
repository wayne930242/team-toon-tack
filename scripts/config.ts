#!/usr/bin/env bun
import path from "node:path";
import { configureFilters } from "./config/filters.js";
import { showConfig } from "./config/show.js";
import { configureStatus } from "./config/status.js";
import { configureTeams } from "./config/teams.js";
import { sourceCapabilities } from "./lib/adapters/registry.js";
import {
	fail,
	isJsonMode,
	legacyResult,
	reportError,
} from "./lib/machine/index.js";
import {
	getPaths,
	getSourceName,
	loadConfig,
	loadLocalConfig,
} from "./utils.js";

/** Subcommands that configure Linear teams and workflow states. */
const LINEAR_SUBCOMMANDS = ["status", "filters", "teams"];

async function config() {
	const args = process.argv.slice(2);

	if (args.includes("--help") || args.includes("-h")) {
		console.log(`Usage: ttt config [subcommand]

Subcommands:
  show      Show current configuration
  paths     Print resolved workspace and personal file paths (--json)
  status    Configure status mappings (todo, in_progress, done, testing)
  filters   Configure filters (label, exclude_labels)
  teams     Configure team selection

Examples:
  ttt config                # Show current config
  ttt config show           # Show current config
  ttt config status         # Configure status mappings
  ttt config filters        # Configure filter settings
  ttt config teams          # Configure team selection`);
		process.exit(0);
	}

	const subcommand = args[0] || "show";
	if (subcommand === "paths") {
		const p = getPaths();
		const files = {
			project: p.projectPath,
			config: p.configPath,
			local: p.localPath,
			env: p.envPath,
			cache: path.join(p.baseDir, "cache.toon"),
			cycle: p.cyclePath,
			// The work store: the local board and sb's pool records
			store: path.join(p.personal, "work"),
		};
		// pi-team-work reads this flat object: --json keeps its shape
		if (args.includes("--json") || isJsonMode()) legacyResult(files);
		else
			for (const [name, file] of Object.entries(files))
				console.log(`${name}: ${file}`);
		return;
	}
	const configData = await loadConfig();
	const localConfig = await loadLocalConfig();

	if (
		LINEAR_SUBCOMMANDS.includes(subcommand) &&
		!sourceCapabilities(configData).linearConfig
	) {
		fail(
			"refused",
			`'ttt config ${subcommand}' configures Linear teams and workflow states; ${getSourceName(configData)} has none. Edit config.toon and local.toon, or rerun 'ttt init'.`,
		);
	}

	switch (subcommand) {
		case "show":
			showConfig(configData, localConfig);
			break;
		case "status":
			await configureStatus(configData, localConfig);
			break;
		case "filters":
			await configureFilters(configData, localConfig);
			break;
		case "teams":
			await configureTeams(configData, localConfig);
			break;
		default:
			fail("usage", `Unknown subcommand: ${subcommand}`);
	}
}

config().catch(reportError);
