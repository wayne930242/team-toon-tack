#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { decode } from "@toon-format/toon";
import { sourceOf } from "../scripts/lib/adapters/registry.js";
import {
	enterCommand,
	isResolveInit,
	takesLease,
} from "../scripts/lib/command-entry.js";
import { loadDotEnv, resolveLinearApiKey } from "../scripts/lib/env.js";
import { assertPersonalTarget } from "../scripts/lib/init/personal-target.js";
import { checkLegacyPersonal } from "../scripts/lib/legacy-personal.js";
import { prepareLinearAuth } from "../scripts/lib/linear-auth.js";
import {
	fail,
	reportError,
	result,
	startCommand,
} from "../scripts/lib/machine/index.js";
import { verifiedPlan } from "../scripts/lib/migrate/personal-plan.js";
import { readMarkerSync } from "../scripts/lib/migration-marker.js";
import { readProject } from "../scripts/lib/project-settings.js";
import { checkedProject } from "../scripts/lib/project-store.js";
import {
	type Config,
	findAncestorWithTtt,
	getPaths,
} from "../scripts/utils.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

/** package.json: two levels up from dist/bin/cli.js, one from bin/cli.ts */
function readVersion(): string {
	for (const up of [["..", ".."], [".."]]) {
		try {
			return JSON.parse(
				readFileSync(join(__dirname, ...up, "package.json"), "utf-8"),
			).version;
		} catch {
			// Not this layout
		}
	}
	return "unknown";
}

const COMMANDS = [
	"init",
	"sync",
	"claim",
	"work-on",
	"estimate",
	"done",
	"status",
	"show",
	"capabilities",
	"comment",
	"comments",
	"attachments",
	"handoff",
	"declare",
	"pickup",
	"create",
	"assign",
	"edit",
	"cancel",
	"order",
	"migrate",
	"skills",
	"skill",
	"config",
	"label",
	"help",
	"version",
] as const;
type Command = (typeof COMMANDS)[number];

/** Commands that never talk to Linear, so they skip the OAuth token fetch. */
const OFFLINE_COMMANDS: ReadonlySet<string> = new Set([
	"help",
	"version",
	"skills",
	"skill",
	"capabilities",
	"label",
	"--help",
	"-h",
	"--version",
	"-v",
]);

function standaloneWorkspace() {
	try {
		const configured = decode(readFileSync(getPaths().configPath, "utf8"), {
			strict: false,
		}) as unknown as Config;
		const { name, standalone } = sourceOf(configured);
		return standalone && { name, ...standalone };
	} catch {
		// Other commands retain their existing handling of a missing/invalid config.
		return undefined;
	}
}

const STANDALONE_COMMANDS: ReadonlySet<Command> = new Set([
	"show",
	"pickup",
	"claim",
	"work-on",
	"handoff",
	"capabilities",
	"skills",
	"skill",
]);

function printHelp() {
	console.log(`
team-toon-tack (ttt) - Linear/Trello/local task sync & management CLI

USAGE:
  ttt <command> [options]

COMMANDS:
  init       Initialize config files in current directory
  sync       Sync issues from Linear to local cycle.ttt
  claim      Claim ticket(s) and move them to in-progress
  work-on    Alias for claim
  estimate   Store a local human-effort estimate for a task
  done       Mark current task as completed
  status     Show or modify task status
  show       Show issue details or search issues by filters
  comment    Add a comment to an issue
  comments   List recent comments or read one in full by id, last or last~N
  attachments  Download files from a ticket or one comment
  handoff    Leave the ticket's verified state for the next session (preview, then post)
  pickup     Read one ticket and its latest risk declaration at the source
  declare    Re-declare the ticket's functional risk (preview, then post)
  create     Create a new issue
  assign     Reassign an issue to a user
  edit       Edit issue fields (title, description, priority, labels)
  cancel     Cancel an issue
  order      Work orders: carry a train batch of tickets from claim to Done
  migrate    Move a local board into Linear: ttt migrate --to linear
  skills     List the agent skills bundled with this version
  skill      Print a bundled skill: ttt skill <name> [page]
  config     Configure settings (status mappings, filters)
  label      List, create, edit, or bind GitHub and GitLab labels
  capabilities  What this ttt and the workspace's source can do (--toon), offline
  help       Show this help message
  version    Show version

GLOBAL OPTIONS:
  --dir <path>        Config directory (default: nearest ancestor .ttt,
                      searched upward from cwd, stopping at $HOME)
                      Can also set via TOON_DIR environment variable
  -d <path>           Shortcut for --dir; ignored for create/edit/comment
                      (where -d means --description)

EXAMPLES:
  ttt init                      # Initialize .ttt directory
  ttt init -d ./custom          # Initialize in custom directory
  ttt init --source local --team MP -y   # Local board, no account needed
  ttt sync                      # Sync from Linear
  ttt claim                     # Interactive multi-select
  ttt claim MP-123 MP-124       # Claim several tickets at once
  ttt claim next 3              # Claim top 3 pending tasks
  ttt estimate MP-123 6         # Save a 6-hour estimate locally
  ttt done                      # Complete current task
  ttt done -m "Fixed the bug"   # With completion message
  ttt done MP-123 MP-124        # Complete several tickets in one run
  ttt claim MP-123 --order auto # Claim into the project's open work order
  ttt order close app/2026-11-11-a --merged 1a2b3c4   # Batch → Done after merge
  ttt skill managing-linear-tasks   # Agent instructions matching this version
  ttt show MP-123               # Show issue from local data
  ttt show --label frontend     # Search local issues by label
  ttt show --status "In Progress"  # Filter by status

ENVIRONMENT:
  LINEAR_API_KEY    Your Linear API key (Linear source, ttt migrate). Wins over the OAuth vars
  LINEAR_ACCESS_TOKEN
                    A ready Linear OAuth access token (acts as an app: set LINEAR_TTT_USER)
  LINEAR_CLIENT_ID, LINEAR_CLIENT_SECRET
                    Linear OAuth app with client_credentials (own rate limit, actor=app);
                    token cached under ~/.local/state/team-toon-tack/ (LINEAR_OAUTH_TOKEN_CACHE)
  LINEAR_OAUTH_SCOPE  Optional. Scopes for the OAuth app token (default: read,write)
  LINEAR_TTT_USER   User email, key or id that "me" means when authenticated as an app
  TOON_DIR          Optional. Default config directory

More info: https://github.com/wayne930242/team-toon-tack
`);
}

function printVersion() {
	console.log(`team-toon-tack v${readVersion()}`);
	result({ version: readVersion() });
}

/** The name a `--json` envelope gives the run: the command and a known subcommand. */
const SUBCOMMANDS: Readonly<Record<string, readonly string[]>> = {
	order: [
		"open",
		"list",
		"show",
		"set",
		"review",
		"train",
		"seal",
		"drop",
		"rework",
		"return",
		"carry",
		"export",
		"import",
		"reclaim",
		"close",
	],
	config: ["show", "paths", "status", "filters", "teams"],
	label: ["list", "create", "edit", "bind"],
};

function commandName(command: string, args: readonly string[]): string {
	const name = command === "work-on" ? "claim" : command;
	const sub = args[0];
	// Own keys only: a command named like an Object property is unknown
	const subs = Object.hasOwn(SUBCOMMANDS, name) ? SUBCOMMANDS[name] : [];
	return sub !== undefined && subs.includes(sub) ? `${name} ${sub}` : name;
}

// Subcommands where `-d` is a subcommand flag (e.g. --description) — never
// consume `-d` as the global config-dir flag for these. `--dir` always works.
const SHORT_D_RESERVED_FOR_SUBCOMMAND: ReadonlySet<string> = new Set([
	"create",
	"edit",
	"comment",
]);

function parseGlobalArgs(
	command: string,
	args: string[],
): {
	/** Resolved config dir, or null when no explicit override applies and no
	 * ancestor `.ttt` was found - downstream scripts run their own search so
	 * their error message can report the exact range they tried. */
	dir: string | null;
	commandArgs: string[];
} {
	let explicitDir: string | undefined;
	const commandArgs: string[] = [];
	const allowShortD = !SHORT_D_RESERVED_FOR_SUBCOMMAND.has(command);

	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (arg === "--dir" || (allowShortD && arg === "-d")) {
			explicitDir = resolve(args[++i] || ".");
		} else {
			commandArgs.push(arg);
		}
	}

	// --dir wins over everything, then TOON_DIR/LINEAR_TOON_DIR, then an
	// upward search from cwd for the nearest ancestor holding `.ttt`.
	if (explicitDir) return { dir: explicitDir, commandArgs };
	if (process.env.TOON_DIR) {
		return { dir: resolve(process.env.TOON_DIR), commandArgs };
	}
	if (process.env.LINEAR_TOON_DIR) {
		return { dir: resolve(process.env.LINEAR_TOON_DIR), commandArgs };
	}

	// `init` always targets cwd/.ttt: reusing a discovered ancestor would let
	// it silently rewrite a shared monorepo-root config from inside a
	// worktree instead of creating (or reporting) one where the user stands.
	if (command === "init") {
		return { dir: resolve(process.cwd(), ".ttt"), commandArgs };
	}

	const found = findAncestorWithTtt(process.cwd());
	return {
		dir: found.dir !== null ? join(found.dir, ".ttt") : null,
		commandArgs,
	};
}

async function main() {
	// `--json` is global: anywhere on the line, never passed to the command
	const json = process.argv.includes("--json");
	const args = process.argv.slice(2).filter((arg) => arg !== "--json");
	// The interface first: any failure from here on prints its envelope
	startCommand(args[0] ?? "help", { json });

	if (
		args.length === 0 ||
		args[0] === "help" ||
		args[0] === "-h" ||
		args[0] === "--help"
	) {
		startCommand("help", { json });
		printHelp();
		result({
			commands: COMMANDS.filter((c) => c !== "help" && c !== "version"),
		});
		process.exit(0);
	}

	if (args[0] === "version" || args[0] === "-v" || args[0] === "--version") {
		startCommand("version", { json });
		printVersion();
		process.exit(0);
	}

	const command = args[0] as Command;
	const restArgs = args.slice(1);
	const { dir, commandArgs } = parseGlobalArgs(command, restArgs);
	startCommand(commandName(command, commandArgs), {
		json,
		help: commandArgs.includes("--help") || commandArgs.includes("-h"),
	});

	// Set TOON_DIR for scripts to use. When no explicit override applies and
	// the upward search found nothing, leave it unset so the invoked script's
	// own resolution reports the exact range it searched.
	if (dir !== null) {
		process.env.TOON_DIR = dir;
	}

	if (!COMMANDS.includes(command)) {
		fail("usage", `Unknown command: ${command}\nRun 'ttt help' for usage.`, {
			commands: [...COMMANDS],
		});
	}

	const pathsOnly = command === "config" && commandArgs[0] === "paths";
	const help =
		commandArgs.length === 1 &&
		(commandArgs[0] === "--help" || commandArgs[0] === "-h");
	// The scripts use getPaths() even without a .ttt ancestor: a private
	// workspace config can already exist for the fallback cwd/.ttt.
	const standalone = pathsOnly ? undefined : standaloneWorkspace();
	try {
		if (standalone && !help) {
			if (!STANDALONE_COMMANDS.has(command)) {
				fail(
					"refused",
					`ttt ${command} is not supported in a standalone ${standalone.name} workspace.`,
				);
			}
			standalone.requirePersonalConfig();
			if (command === "show" && !commandArgs.includes("--remote"))
				commandArgs.push("--remote");
		}
		// An explicit target mismatch must not even create a lease. This preflight
		// only refuses: personal init rechecks the snapshot it uses under the lease.
		if (
			command === "init" &&
			dir !== null &&
			takesLease(command, commandArgs)
		) {
			const project = readProject(join(dir, "project.toon"));
			if (project) {
				const { parseArgs } = await import("../scripts/lib/init/args.js");
				assertPersonalTarget(parseArgs(commandArgs), project);
			}
		}
		enterCommand(dir, command, commandArgs);
	} catch (error) {
		reportError(error, "Error: ");
		process.exit();
	}

	// Load .ttt/.env (if present) and resolve configured Linear API key env
	// var into LINEAR_API_KEY so downstream code is workspace-aware.
	// Skip the resolver for `init` so the workspace picker sees the raw
	// env — otherwise we'd mirror the previously-saved key over LINEAR_API_KEY
	// and the user's shell-level key would appear to point to the saved
	// workspace.
	if (dir !== null && !pathsOnly && !standalone)
		checkLegacyPersonal(getPaths());
	const offlineResume =
		command === "migrate" && Boolean(verifiedPlan(readMarkerSync()));
	if (dir !== null && !offlineResume && !pathsOnly && !standalone) {
		const paths = getPaths();
		if (
			(command !== "init" && !OFFLINE_COMMANDS.has(command)) ||
			command === "label" ||
			isResolveInit(command, commandArgs)
		) {
			try {
				checkedProject(paths);
			} catch (e) {
				reportError(e);
				process.exit();
			}
		}
		await loadDotEnv(paths.envPath);
		if (command !== "init") {
			await resolveLinearApiKey(paths.localPath);
		}
	}

	// OAuth client credentials: fetch (or reuse the cached) token up front so
	// the synchronous client builders can use it. A failure is kept and
	// reported only when a command actually reaches Linear.
	if (
		!OFFLINE_COMMANDS.has(command) &&
		command !== "init" &&
		!offlineResume &&
		!pathsOnly &&
		!standalone
	) {
		await prepareLinearAuth({ lenient: true });
	}

	// Import and run the appropriate script
	const scriptDir = join(__dirname, "..", "scripts");
	const importScript = (name: string) =>
		import(pathToFileURL(join(scriptDir, name)).href);
	try {
		switch (command) {
			case "init":
				process.argv = ["node", "init.js", ...commandArgs];
				await importScript("init.js");
				break;
			case "sync":
				process.argv = ["node", "sync.js", ...commandArgs];
				await importScript("sync.js");
				break;
			case "claim":
			case "work-on":
				process.argv = ["node", "claim.js", ...commandArgs];
				await importScript("claim.js");
				break;
			case "estimate":
				process.argv = ["node", "estimate.js", ...commandArgs];
				await importScript("estimate.js");
				break;
			case "done":
				process.argv = ["node", "done-job.js", ...commandArgs];
				await importScript("done-job.js");
				break;
			case "status":
				process.argv = ["node", "status.js", ...commandArgs];
				await importScript("status.js");
				break;
			case "pickup":
			case "show":
				process.argv = ["node", `${command}.js`, ...commandArgs];
				await importScript("show.js");
				break;
			case "capabilities":
				process.argv = ["node", "capabilities.js", ...commandArgs];
				await importScript("capabilities.js");
				break;
			case "attachments":
			case "comments":
			case "comment":
				process.argv = ["node", `${command}.js`, ...commandArgs];
				await importScript(`${command}.js`);
				break;
			case "handoff":
				process.argv = ["node", "handoff.js", ...commandArgs];
				await importScript("handoff.js");
				break;
			case "declare":
				process.argv = ["node", "declare.js", ...commandArgs];
				await importScript("declare.js");
				break;
			case "create":
				process.argv = ["node", "create.js", ...commandArgs];
				await importScript("create.js").then((module) => module.create());
				break;
			case "assign":
				process.argv = ["node", "assign.js", ...commandArgs];
				await importScript("assign.js");
				break;
			case "edit":
				process.argv = ["node", "edit.js", ...commandArgs];
				await importScript("edit.js");
				break;
			case "cancel":
				process.argv = ["node", "cancel.js", ...commandArgs];
				await importScript("cancel.js");
				break;
			case "order":
				process.argv = ["node", "order.js", ...commandArgs];
				await importScript("order.js");
				break;
			case "migrate":
				process.argv = ["node", "migrate.js", ...commandArgs];
				await importScript("migrate.js");
				break;
			case "skills":
			case "skill":
				process.argv = ["node", "skill.js", ...commandArgs];
				await importScript("skill.js");
				break;
			case "label":
				process.argv = ["node", "label.js", ...commandArgs];
				await importScript("label.js");
				break;
			case "config":
				process.argv = ["node", "config.js", ...commandArgs];
				await importScript("config.js");
				break;
		}
	} catch (error) {
		reportError(error, "Error: ");
		process.exit();
	}
}

main().catch((error) => {
	reportError(error);
	process.exit();
});
