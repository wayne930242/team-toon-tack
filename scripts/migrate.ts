#!/usr/bin/env bun
/**
 * ttt migrate --to linear - move the local board into a Linear team
 */
import type { LinearClient } from "@linear/sdk";
import { createLinearClient } from "./lib/linear-auth.js";
import { reportError, result, TttError } from "./lib/machine/index.js";
import {
	MigrateBusyError,
	MigrateError,
	mappingPath,
	migrateToLinear,
} from "./lib/migrate/linear.js";
import { readMarker } from "./lib/migration-marker.js";
import { getPaths, loadConfig, loadLocalConfig } from "./utils.js";

const HELP = `Usage: ttt migrate --to linear [--team <key>] [--dry-run]

Move the local board (.ttt/local) into a Linear team: every issue with its
state, labels, priority, estimate, assignee, parent, comments, and
blocks/related relations. Labels missing in Linear are created; users are
matched by email, then by name (no match, or a name several Linear users
share: unassigned). The plan names what does not go over: estimates off
the team's scale, cycles, and the creator and started/completed/canceled
dates, which Linear sets itself.

Options:
  --to linear       Target source (only linear for now)
  --team <key>      Linear team key, name, or id (needed when the API key
                    sees more than one team)
  --dry-run         Show the plan; write nothing to Linear or .ttt

Work orders under .ttt/orders and the tasks in cycle.toon switch to the
Linear ids with the config, so 'ttt order' acts on the migrated issues.

Each step is recorded in .ttt/local/migration-linear.toon before it is sent,
with the id Linear will store, so a failed or interrupted run can be rerun:
it continues where it stopped, never creates an issue twice, and sends
issues edited since they were created as updates. config.toon switches to
Linear only after everything succeeded; the board stays as the record of
what was migrated. A run writes .ttt/migration.toon before it reads
anything and refuses to start while a command that writes runs (each holds
a lease in .ttt/leases/); while that file exists, every command that writes
tickets, work orders, the board, or the config refuses, init included. The
file holds the switch's plan once it is made, and rerunning this command
finishes the switch from it. A run holds .ttt/local/migration.lock, so a
second run started meanwhile is refused.
Needs Linear credentials (LINEAR_API_KEY or OAuth).

Examples:
  ttt migrate --to linear --dry-run
  ttt migrate --to linear --team ENG`;

interface MigrateArgs {
	to?: string;
	team?: string;
	dryRun: boolean;
}

function parseArgs(args: string[]): MigrateArgs {
	const parsed: MigrateArgs = { dryRun: false };
	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (arg === "--dry-run") {
			parsed.dryRun = true;
		} else if (arg === "--to" || arg === "--team") {
			const value = args[++i];
			if (!value || value.startsWith("-")) {
				throw new TttError("usage", `${arg} requires a value.`);
			}
			if (arg === "--to") parsed.to = value;
			else parsed.team = value;
		} else if (arg.startsWith("--to=")) {
			parsed.to = arg.slice("--to=".length);
		} else if (arg.startsWith("--team=")) {
			parsed.team = arg.slice("--team=".length);
		} else {
			throw new TttError("usage", `Unknown argument: ${arg}`);
		}
	}
	return parsed;
}

async function migrate(): Promise<void> {
	const args = process.argv.slice(2);
	if (args.includes("--help") || args.includes("-h")) {
		console.log(HELP);
		return;
	}
	const parsed = parseArgs(args);
	if (parsed.to !== "linear") {
		throw new TttError(
			"usage",
			parsed.to
				? `Cannot migrate to "${parsed.to}": only --to linear is supported.`
				: "Name the target: ttt migrate --to linear",
		);
	}

	const paths = getPaths();
	const steps: string[] = [];
	try {
		await migrateToLinear({
			team: parsed.team,
			dryRun: parsed.dryRun,
			log: (line) => {
				steps.push(line);
				console.log(line);
			},
			configPath: paths.configPath,
			localPath: paths.localPath,
			cyclePath: paths.cyclePath,
			// Read only once the run's marker keeps writing commands out
			open: async () => {
				const config = await loadConfig();
				const localConfig = await loadLocalConfig();
				let client: LinearClient;
				try {
					client = createLinearClient();
				} catch (error) {
					throw new MigrateError((error as Error).message, "auth");
				}
				return { client, config, localConfig };
			},
		});
	} catch (error) {
		if (!parsed.dryRun && !(error instanceof MigrateBusyError)) {
			console.error(
				(await readMarker())?.plan_id
					? "The switch to Linear is unfinished: commands that write refuse until a rerun of the same command finishes it. Nothing is lost."
					: "The source is still local. Nothing is lost: rerun the same command to continue where it stopped.",
			);
		}
		throw error;
	}

	if (!parsed.dryRun) {
		console.log(
			`\n✅ Migrated. config.toon now points at Linear; the mapping is in ${mappingPath()}.`,
		);
		console.log("Next: ttt sync");
	}
	result({
		to: parsed.to,
		team: parsed.team ?? null,
		dryRun: parsed.dryRun,
		migrated: !parsed.dryRun,
		mapping: parsed.dryRun ? null : mappingPath(),
		steps,
	});
}

migrate().catch((error) => reportError(error, "Error: "));
