#!/usr/bin/env bun
/**
 * ttt init - Initialize configuration files
 * Entry point that delegates to source-specific initialization
 */

import { confirm } from "@inquirer/prompts";
import { SOURCES } from "./lib/adapters/registry.js";
import { isResolveInit } from "./lib/command-entry.js";
import {
	type InitPaths,
	parseArgs,
	printHelp,
	selectTaskSource,
} from "./lib/init/index.js";
import { fileExists, getPaths } from "./utils.js";

async function init() {
	const args = process.argv.slice(2);

	// Handle help flag early
	if (args.includes("--help") || args.includes("-h")) {
		printHelp();
		process.exit(0);
	}

	const options = parseArgs(args);
	if (isResolveInit("init", args)) {
		const { resolveTrello } = await import("./lib/init/trello-selection.js");
		console.log(JSON.stringify(await resolveTrello(options)));
		return;
	}
	// `init` always targets cwd/.ttt, never a discovered ancestor - see
	// getPaths' doc comment.
	const paths = getPaths({ search: false });

	// Convert paths to InitPaths format
	const initPaths: InitPaths = {
		baseDir: paths.baseDir,
		configPath: paths.configPath,
		localPath: paths.localPath,
		cyclePath: paths.cyclePath,
		outputPath: paths.outputPath,
		envPath: paths.envPath,
	};

	const log = options.json ? console.error : console.log;
	log("🚀 Team Toon Tack Initialization\n");

	// Check existing files
	const configExists = await fileExists(paths.configPath);
	const localExists = await fileExists(paths.localPath);

	if ((configExists || localExists) && !options.force) {
		log("Existing configuration found:");
		if (configExists) log(`  ✓ ${paths.configPath}`);
		if (localExists) log(`  ✓ ${paths.localPath}`);

		if (options.interactive) {
			const proceed = await confirm({
				message: "Update existing configuration?",
				default: true,
			});
			if (!proceed) {
				console.log("Cancelled.");
				process.exit(0);
			}
		} else {
			log("Use --force to overwrite existing files.");
			process.exit(1);
		}
	}

	// Select task source
	const source = await selectTaskSource(options);

	if (
		(options.json ||
			options.createLabels ||
			options.labelColor !== undefined ||
			options.labelDescription !== undefined) &&
		source !== "github" &&
		source !== "gitlab"
	)
		throw new Error(
			"--json and label creation options require --source github or --source gitlab.",
		);

	// Each source has its own init flow (the registry's wiring)
	const flow = await SOURCES[source].loadInit();
	await flow(options, initPaths);
}

init().catch((error) => {
	console.error(error instanceof Error ? error.message : error);
	process.exitCode = 1;
});
