#!/usr/bin/env bun
/**
 * ttt migrate --to-store - move a ttt 3 board from .ttt/local into the work store
 * ttt migrate --to linear - move the local board into a Linear team
 * ttt migrate --to itsaplan - move the local board or a Linear team into an
 * It's a Plan project
 */
import os from "node:os";
import type { LinearClient } from "@linear/sdk";
import type { WorkRecord } from "@weihung1017/work-store";
import { isTokenEnvName } from "./lib/adapters/forge/auth.js";
import { createAdapter } from "./lib/adapters/index.js";
import { itsaplanClient } from "./lib/adapters/itsaplan-adapter.js";
import {
	DEFAULT_ITSAPLAN_KEY_ENV,
	itsaplanBaseUrl,
} from "./lib/adapters/itsaplan-client.js";
import { writeTickets } from "./lib/cycle-cache.js";
import { createLinearClient } from "./lib/linear-auth.js";
import { bindingFor, bindStore } from "./lib/local/binding.js";
import { migrateToStore } from "./lib/local/migrate-store.js";
import { boardStore } from "./lib/local/store.js";
import { reportError, result, TttError } from "./lib/machine/index.js";
import {
	itsaplanJournalPath,
	migrateToItsaplan,
} from "./lib/migrate/itsaplan.js";
import {
	MigrateBusyError,
	MigrateError,
	mappingPath,
	migrateToLinear,
} from "./lib/migrate/linear.js";
import { readMarker } from "./lib/migration-marker.js";
import { getPaths, loadConfig, loadLocalConfig } from "./utils.js";

const HELP = `Usage: ttt migrate --to-store
       ttt migrate --to linear [--team <key>] [--dry-run]
       ttt migrate --to itsaplan --base-url <url> --project <ref> [--api-key-env <NAME>] [--web-url <url>] [--dry-run]

--to-store (ttt 4): move a ttt 3 board from .ttt/local into the work store
(<configHome>/projects/<key>/work, shared by every worktree and by sb's
pool), one record per issue. Each issue keeps its id (GAM-1 stays GAM-1);
in a store sb's pool made first, the store keeps its own prefix and the
board's ids become former ids that still name their records. Comments,
assignees, blocked-by relations, estimates, priorities, and the board's
statuses and labels go over; .ttt/local is renamed .ttt/local.migrated.
ttt 4 refuses to run against an unmigrated .ttt/local. A rerun after a
failure creates only the issues not yet in the store.

--to linear: move the local board into a Linear team: every issue with its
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

Each step is recorded in migration-linear.toon (in the personal folder,
beside the work store) before it is sent,
with the id Linear will store, so a failed or interrupted run can be rerun:
it continues where it stopped, never creates an issue twice, and sends
issues edited since they were created as updates. config.toon switches to
Linear only after everything succeeded; the board stays as the record of
what was migrated. A run writes .ttt/migration.toon before it reads
anything and refuses to start while a command that writes runs (each holds
a lease in .ttt/leases/); while that file exists, every command that writes
tickets, work orders, the board, or the config refuses, init included. The
file holds the switch's plan once it is made, and rerunning this command
finishes the switch from it. A run holds migration.lock in the personal
folder, so a second run started meanwhile is refused. After the switch,
the board's live records are bound to their Linear issues.
Needs Linear credentials (LINEAR_API_KEY or OAuth).

To It's a Plan (--to itsaplan), from a workspace on the local board or on
Linear: every issue of the configured team with its status (a column of
the same name, else the first of the same type), labels (created if
missing), priority, estimate, assignee (matched by email, then by a name
only one member has), parent, comments (author and date in the text), and,
from the local board, blocks/related relations. Each description ends with
"Migrated from <id> by ttt.", which lets a rerun find an issue an
interrupted run created. If a rerun cannot confirm which issue was created,
it stops and gives instructions for reconciling the journal instead of
sending the create again. Cycles, creators and dates do not go over.

  --base-url <url>      The It's a Plan REST API root (https)
  --project <ref>       The project's ref, <team>.<KEY> (e.g. acme.MKT)
  --api-key-env <NAME>  The variable holding the API key (default
                        ITSAPLAN_API_KEY), in the environment or .ttt/.env
  --web-url <url>       The web app's origin, for issue links

The journal is kept in your personal directory
(migration-itsaplan.toon); the marker, the leases and the switch of
cycle.toon, the work orders, local.toon and config.toon work as above. The
source is left as it is.

Examples:
  ttt migrate --to-store
  ttt migrate --to linear --dry-run
  ttt migrate --to linear --team ENG
  ttt migrate --to itsaplan --base-url https://plan.example.com/api --project acme.MKT --dry-run`;

interface MigrateArgs {
	to?: string;
	team?: string;
	baseUrl?: string;
	project?: string;
	apiKeyEnv?: string;
	webUrl?: string;
	dryRun: boolean;
}

const VALUE_FLAGS: Record<string, keyof MigrateArgs> = {
	"--to": "to",
	"--team": "team",
	"--base-url": "baseUrl",
	"--project": "project",
	"--api-key-env": "apiKeyEnv",
	"--web-url": "webUrl",
};

function parseArgs(args: string[]): MigrateArgs {
	const parsed: MigrateArgs = { dryRun: false };
	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (arg === "--dry-run") {
			parsed.dryRun = true;
			continue;
		}
		if (arg === "--to-store") {
			parsed.to = "store";
			continue;
		}
		const eq = arg.indexOf("=");
		const flag = eq > 0 ? arg.slice(0, eq) : arg;
		const field = VALUE_FLAGS[flag];
		if (!field) throw new TttError("usage", `Unknown argument: ${arg}`);
		const value = eq > 0 ? arg.slice(eq + 1) : args[++i];
		if (!value || value.startsWith("-")) {
			throw new TttError("usage", `${flag} requires a value.`);
		}
		(parsed as unknown as Record<string, string>)[field] = value;
	}
	return parsed;
}

/** `ttt migrate --to itsaplan`: checks its options, then runs. */
async function migrateItsaplan(parsed: MigrateArgs): Promise<void> {
	if (parsed.team) {
		throw new TttError(
			"usage",
			"--team picks a Linear team; It's a Plan takes --project <ref>.",
		);
	}
	if (!parsed.baseUrl || !parsed.project) {
		throw new TttError(
			"usage",
			"ttt migrate --to itsaplan needs --base-url <url> and --project <team.KEY>.",
		);
	}
	// Never echoed: a key pasted here by mistake must not reach any output
	if (parsed.apiKeyEnv && !isTokenEnvName(parsed.apiKeyEnv)) {
		throw new TttError(
			"usage",
			"--api-key-env takes the UPPER_CASE name of the variable holding the API key, never the key.",
		);
	}
	const baseUrl = itsaplanBaseUrl(parsed.baseUrl);
	const webUrl = parsed.webUrl ? itsaplanBaseUrl(parsed.webUrl) : undefined;
	const keyEnv = parsed.apiKeyEnv ?? DEFAULT_ITSAPLAN_KEY_ENV;
	const paths = getPaths();
	const steps: string[] = [];
	try {
		await migrateToItsaplan({
			baseUrl,
			project: parsed.project,
			keyEnv,
			webUrl,
			dryRun: parsed.dryRun,
			log: (line) => {
				steps.push(line);
				console.log(line);
			},
			configPath: paths.configPath,
			localPath: paths.localPath,
			open: async () => {
				const config = await loadConfig();
				const localConfig = await loadLocalConfig();
				return {
					config,
					localConfig,
					source: createAdapter(config),
					client: itsaplanClient(baseUrl, keyEnv, paths.envPath),
				};
			},
		});
	} catch (error) {
		if (!parsed.dryRun && !(error instanceof MigrateBusyError)) {
			console.error(
				(await readMarker())?.planned
					? "The switch to It's a Plan is unfinished: commands that write refuse until a rerun of the same command finishes it. Nothing is lost."
					: "The workspace still uses its old source. Nothing is lost from the source; address the error below before rerunning the same command.",
			);
		}
		throw error;
	}
	if (!parsed.dryRun) {
		console.log(
			`\n✅ Migrated. config.toon now points at It's a Plan project ${parsed.project}; the journal is in ${itsaplanJournalPath()}.`,
		);
		console.log("Next: ttt sync");
	}
	result({
		to: "itsaplan",
		project: parsed.project,
		dryRun: parsed.dryRun,
		migrated: !parsed.dryRun,
		journal: parsed.dryRun ? null : itsaplanJournalPath(),
		steps,
	});
}

async function migrate(): Promise<void> {
	const args = process.argv.slice(2);
	if (args.includes("--help") || args.includes("-h")) {
		console.log(HELP);
		return;
	}
	const parsed = parseArgs(args);
	if (parsed.to === "store") {
		if (parsed.dryRun || parsed.team) {
			throw new TttError("usage", "--to-store takes no --dry-run or --team.");
		}
		return migrateBoardToStore();
	}
	if (parsed.to === "itsaplan") return migrateItsaplan(parsed);
	if (parsed.to !== "linear") {
		throw new TttError(
			"usage",
			parsed.to
				? `Cannot migrate to "${parsed.to}": use --to-store, --to linear or --to itsaplan.`
				: "Name the target: ttt migrate --to-store, --to linear, or --to itsaplan",
		);
	}
	for (const flag of ["baseUrl", "project", "apiKeyEnv", "webUrl"] as const) {
		if (parsed[flag]) {
			throw new TttError(
				"usage",
				"--base-url, --project, --api-key-env and --web-url go with --to itsaplan.",
			);
		}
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

const labelsOf = (r: WorkRecord): string[] => {
	const labels = (r.ext?.ttt as Record<string, unknown> | undefined)?.labels;
	return Array.isArray(labels) ? labels.map(String) : [];
};

/** `--to-store`: the ttt 3 board into the work store, then cycle.toon's links. */
async function migrateBoardToStore(): Promise<void> {
	const config = await loadConfig();
	const localConfig = await loadLocalConfig();
	const keys = Array.isArray(localConfig.current_user)
		? localConfig.current_user
		: [localConfig.current_user];
	const user =
		keys.map((k) => (k ? config.users?.[k]?.id : undefined)).find(Boolean) ??
		process.env.TTT_ACTOR ??
		os.userInfo().username;
	const want = bindingFor(config, localConfig);
	const { baseDir } = getPaths();
	const summary = await migrateToStore({
		baseDir,
		user,
		...(want?.remoteKeys.length ? { remoteKeys: want.remoteKeys } : {}),
		log: (line) => console.log(line),
	});
	if (want) await bindStore(boardStore(baseDir), want);
	// cycle.toon names each migrated ticket by its record: its link, and its
	// new alias where the store kept its own prefix
	const store = boardStore(baseDir);
	const records = await store.records();
	await writeTickets("migrate", (current) => ({
		tickets: (current?.tasks ?? []).flatMap((task) => {
			const alias = summary.aliases[task.id];
			const record = alias && records.find((r) => r.alias === alias);
			if (!record) return [];
			return [
				{
					id: task.id,
					fields: {
						id: record.alias,
						sourceId: record.alias,
						linearId: record.alias,
						link: `item:${record.uid}`,
						// ttt 3 could leave labels as the string "[]"
						labels: labelsOf(record),
					},
				},
			];
		}),
	}));
	console.log(
		`\n✅ Migrated ${summary.migrated.length} issue(s) into the work store (${summary.store}); next id ${summary.prefix}-${summary.next}. The old board is at ${summary.movedTo}.`,
	);
	if (summary.skipped.length > 0) {
		console.log(
			`Already in the store from an earlier run: ${summary.skipped.join(", ")}.`,
		);
	}
	result({ to: "store", ...summary });
}

migrate().catch((error) => reportError(error, "Error: "));
