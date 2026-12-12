/**
 * Command line argument parsing for init
 */

import { isTokenEnvName } from "../adapters/forge/auth.js";
import { labelColor } from "../adapters/forge/labels.js";
import { isValidSourceType } from "../adapters/index.js";
import { itsaplanBaseUrl } from "../adapters/itsaplan-client.js";
import {
	DEFAULT_SOURCE_TYPE,
	SOURCES,
	unknownSourceMessage,
} from "../adapters/registry.js";
import { canPrompt, exitAs, isJsonMode, TttError } from "../machine/index.js";
import type { InitOptions, TaskSourceType } from "./types.js";

/** `--source <type>`: an unknown or missing type stops init. */
function sourceArg(value: string | undefined): TaskSourceType {
	if (value && isValidSourceType(value)) return value;
	console.error(
		value
			? `Error: ${unknownSourceMessage(value)}`
			: `Error: --source needs a type: ${Object.keys(SOURCES).join(", ")}.`,
	);
	exitAs("usage");
}

/** Options only the local source reads. */
function setLocalOption(
	options: InitOptions,
	flag: string,
	value: string | undefined,
): void {
	if (value === undefined) return;
	switch (flag) {
		case "--team-name":
			options.teamName = value;
			break;
		case "--email":
			options.email = value;
			break;
		case "--members":
			options.members = value
				.split(",")
				.map((m) => m.trim())
				.filter(Boolean);
			break;
		case "--statuses":
			options.statuses = value;
			break;
	}
}

/** Options only the forge sources (GitHub, GitLab) read. */
const FORGE_FLAGS: Record<string, keyof InitOptions> = {
	"--repo": "repo",
	"--project": "project",
	"--canceled-label": "canceledLabel",
	"--host": "host",
	"--key": "key",
	"--in-progress-label": "inProgressLabel",
	"--label-color": "labelColor",
	"--label-description": "labelDescription",
	"--in-review-label": "inReviewLabel",
	"--auth": "auth",
	"--token-env": "tokenEnv",
	"--app-slug": "appSlug",
};

function setForgeOption(
	options: InitOptions,
	flag: string,
	value: string | undefined,
): void {
	const field = FORGE_FLAGS[flag];
	if (!field) return;
	if (value === undefined || value.startsWith("-")) {
		console.error(`Error: ${flag} needs a value.`);
		exitAs("usage");
	}
	// Neither value is ever echoed: a token pasted here by mistake must not
	// reach the terminal, a log, or a CI transcript
	if (flag === "--auth" && value !== "cli" && value !== "token") {
		console.error("Error: --auth takes cli or token.");
		exitAs("usage");
	}
	if (flag === "--token-env" && !isTokenEnvName(value)) {
		console.error(
			"Error: --token-env takes the UPPER_CASE name of the variable holding the token (e.g. GH_TOKEN), never a token.",
		);
		exitAs("usage");
	}
	if (flag === "--app-slug" && !/^[a-z0-9][a-z0-9-]*$/i.test(value)) {
		console.error(
			"Error: --app-slug takes the GitHub App's slug (letters, digits, dashes), as in https://github.com/apps/<slug>.",
		);
		exitAs("usage");
	}
	if (
		["--in-progress-label", "--in-review-label", "--canceled-label"].includes(
			flag,
		) &&
		!value.trim()
	)
		throw new TttError("usage", `${flag} needs a nonempty label name.`);
	(options as Record<string, unknown>)[field] =
		flag === "--label-color" ? labelColor(value) : value;
}

/** Options only the It's a Plan source reads (with --project). */
const ITSAPLAN_FLAGS: Record<string, keyof InitOptions> = {
	"--base-url": "baseUrl",
	"--api-key-env": "apiKeyEnv",
	"--web-url": "webUrl",
};

function setItsaplanOption(
	options: InitOptions,
	flag: string,
	value: string | undefined,
): void {
	const field = ITSAPLAN_FLAGS[flag];
	if (!field) return;
	if (value === undefined || value.startsWith("-") || !value.trim()) {
		throw new TttError("usage", `${flag} needs a value.`);
	}
	// Never echoed: a key pasted here by mistake must not reach any output
	if (flag === "--api-key-env" && !isTokenEnvName(value)) {
		throw new TttError(
			"usage",
			"--api-key-env takes the UPPER_CASE name of the variable holding the API key (e.g. ITSAPLAN_API_KEY), never the key.",
		);
	}
	// URLs in the stored form, so a trailing slash still matches the target
	(options as Record<string, unknown>)[field] =
		flag === "--api-key-env" ? value.trim() : itsaplanBaseUrl(value);
}

function trelloId(value: string | undefined, flag: string): string {
	if (!value || value.startsWith("--"))
		throw new TttError("usage", `${flag} needs an ID.`);
	return value;
}

export function parseArgs(args: string[]): InitOptions {
	const options: InitOptions = { interactive: true };

	for (let i = 0; i < args.length; i++) {
		const arg = args[i];

		// Handle --key=value format
		if (arg.includes("=")) {
			const split = arg.indexOf("=");
			const key = arg.slice(0, split),
				value = arg.slice(split + 1);
			switch (key) {
				case "--source":
				case "-s":
					options.source = sourceArg(value);
					break;
				case "--api-key":
				case "-k":
					options.apiKey = value;
					break;
				case "--trello-key":
					options.trelloApiKey = value;
					break;
				case "--trello-token":
					options.trelloToken = value;
					break;
				case "--team-id":
					options.teamId = trelloId(value, key);
					break;
				case "--user-id":
					options.userId = trelloId(value, key);
					break;
				case "--user":
				case "-u":
					options.user = value;
					break;
				case "--team":
				case "-t":
					options.team = value;
					break;
				case "--labels":
				case "-l":
					options.labels = value.split(",").map((l) => l.trim());
					break;
				default:
					setLocalOption(options, key, value);
					setForgeOption(options, key, value);
					setItsaplanOption(options, key, value);
			}
			continue;
		}

		// Handle --key value format
		switch (arg) {
			case "--source":
			case "-s": {
				options.source = sourceArg(args[++i]);
				break;
			}
			case "--api-key":
			case "-k":
				options.apiKey = args[++i];
				break;
			case "--trello-key":
				options.trelloApiKey = args[++i];
				break;
			case "--trello-token":
				options.trelloToken = args[++i];
				break;
			case "--team-id":
				options.teamId = trelloId(args[++i], arg);
				break;
			case "--user-id":
				options.userId = trelloId(args[++i], arg);
				break;
			case "--user":
			case "-u":
				options.user = args[++i];
				break;
			case "--team":
			case "-t":
				options.team = args[++i];
				break;
			case "--labels":
			case "-l": {
				const labelArg = args[++i];
				options.labels = labelArg?.split(",").map((l) => l.trim());
				break;
			}
			case "--team-name":
			case "--email":
			case "--members":
			case "--statuses":
				setLocalOption(options, arg, args[++i]);
				break;
			case "--repo":
			case "--project":
			case "--canceled-label":
			case "--host":
			case "--key":
			case "--label-color":
			case "--label-description":
			case "--in-progress-label":
			case "--in-review-label":
			case "--auth":
			case "--token-env":
			case "--app-slug":
				setForgeOption(options, arg, args[++i]);
				break;
			case "--base-url":
			case "--api-key-env":
			case "--web-url":
				setItsaplanOption(options, arg, args[++i]);
				break;
			case "--share-project":
			case "--no-share-project":
				if (
					options.shareProject !== undefined &&
					options.shareProject !== (arg === "--share-project")
				)
					throw new TttError(
						"usage",
						"Choose only one of --share-project and --no-share-project.",
					);
				options.shareProject = arg === "--share-project";
				break;
			case "--create-labels":
				options.createLabels = true;
				break;
			case "--resolve":
				options.resolve = true;
				options.interactive = false;
				break;
			case "--json":
				options.json = true;
				options.interactive = false;
				break;
			case "--force":
			case "-f":
				options.force = true;
				break;
			case "--yes":
			case "-y":
				options.interactive = false;
				break;
			case "--help":
			case "-h":
				printHelp();
				process.exit(0);
		}
	}

	if (options.teamId !== undefined && options.team !== undefined)
		throw new TttError("usage", "--team and --team-id are mutually exclusive.");
	if (options.userId !== undefined && options.user !== undefined)
		throw new TttError("usage", "--user and --user-id are mutually exclusive.");
	if (
		(options.teamId !== undefined || options.userId !== undefined) &&
		options.source !== "trello"
	)
		throw new TttError(
			"usage",
			"--team-id and --user-id require --source trello.",
		);

	// Without a terminal nothing can answer a prompt: run as with -y, so a
	// missing flag fails naming it instead of hanging
	if (!canPrompt()) options.interactive = false;
	// The global --json (bin/cli.ts takes it off the line) is init's --json
	if (isJsonMode()) options.json = true;
	return options;
}

export function printHelp(): void {
	console.log(`
ttt init - Initialize configuration files

USAGE:
  ttt init [OPTIONS]

OPTIONS:
  -s, --source <type>   Task source: ${Object.keys(SOURCES)
		.map((type) => `"${type}"`)
		.join(", ")} (default: "${DEFAULT_SOURCE_TYPE}")
  -k, --api-key <key>   Linear API key (or set LINEAR_API_KEY env)
  --trello-key <key>    Trello API key (or set TRELLO_API_KEY env)
  --trello-token <tok>  Trello token (or set TRELLO_TOKEN env)
  -u, --user <email>    Your email/username
  -t, --team <name>     Team/Board name to sync (local: the team key, e.g. MP)
  -l, --labels <names>  Label filters, comma-separated (e.g., "Frontend,Backend")
                        (local: the board's labels)
  -f, --force           Overwrite existing config files
  --share-project       Make .ttt/project.toon available to commit (never stages it)
  --no-share-project    Keep project settings local (default without a terminal)

TRELLO SOURCE:
  Non-interactive init requires one board and one member, by name or ID.
  --team-id=<id>        Exact, case-sensitive board ID instead of --team.
  --user-id=<id>        Exact, case-sensitive member ID instead of --user.
  --resolve --json      Read only: print the matched board and member, without
                        creating a workspace. Requires --source trello.

LOCAL SOURCE (a work board in the work store, no Linear/Trello login):
  -u, --user <name>     Your name (default: your OS user name)
  --email <addr>        Your email (default: <name>@local)
  --members <names>     Other team members, comma-separated
  --team-name <name>    Team display name (default: the key)
  --statuses <list>     Workflow in order, "Name" or "Name:type"; types are
                        backlog, unstarted, started, completed, canceled
                        (default: Backlog, Todo, In Progress, In Review,
                        Done, Canceled)
  Re-running init keeps the board's issues, numbering, and statuses.

GITHUB SOURCE (statuses from repository labels):
  --repo <owner/name>   The one repository whose issues this workspace takes
  --host <host>         GitHub host (default: github.com)
  --key <KEY>           Ticket key, tickets are KEY-<number> (default: the
                        repo name upper-cased, e.g. SKALD)
  --in-progress-label <name>   Label standing for In Progress
  --in-review-label <name>     Label standing for In Review
  -u, --user <login>    Your GitHub login (default: the authenticated login)
  --app-slug <slug>     The GitHub App whose installation token ttt runs as:
                        handoff blocks its bot (<slug>[bot]) posts are trusted
  Without --repo, the repo of 'git remote get-url origin' on that host.

GITLAB SOURCE (plain issues of one project, statuses from its labels):
  --project <path>      The project path, nested groups too (group/sub/name)
  --host <host>         GitLab host (default: gitlab.com)
  --key <KEY>           Ticket key (default: the project name upper-cased)
  --in-progress-label <name>   Label standing for In Progress
  --in-review-label <name>     Label standing for In Review
  --canceled-label <name>      Existing label a canceled issue carries (a
                        closed GitLab issue has no close reason; cancel
                        needs this label)
  -u, --user <login>    Your GitLab username (default: the authenticated login)
  Without --project, the project of 'git remote get-url origin' on that host.
  The token needs the api scope. Whether an issue keeps several assignees is
  read from the plan; edit source.gitlab.multi_assignee if it is wrong.

IT'S A PLAN SOURCE (one project's issues; its columns are the statuses):
  --base-url <url>      The REST API root, https (e.g. https://plan.example.com/api);
                        with a shared project.toon, -y needs it to match there
  --project <ref>       The project's ref, <team>.<KEY> (e.g. acme.MKT)
  --api-key-env <NAME>  The variable holding your API key (default:
                        ITSAPLAN_API_KEY), in the environment or .ttt/.env;
                        ttt takes no key flag and never writes the key
  --web-url <url>       The web app's origin, for issue links (optional)
  -u, --user <email>    Your member email or username (default: the key's user)
  Todo, In Progress, Done and testing come from the columns' state types.

FORGE LABELS AND OUTPUT (GitHub, GitLab):
  --create-labels         Create missing in-progress and in-review labels; bind
                          existing ones. Defaults: status: in progress, status: in review.
  --label-color <hex>     Color for new labels only (default: #ededed).
  --label-description <d> Description for new labels only (default: the status).
  --json                  Non-interactive; print one JSON result to stdout.

FORGE AUTH (GitHub, GitLab; there is no flag that takes a token value):
  --auth cli            The logged-in CLI ('gh auth login --hostname <host>',
                        'glab auth login --hostname <host>'); ttt never reads
                        the token (default)
  --auth token          A bearer token (personal, fine-grained, app, project,
                        or OAuth) read from an environment variable or
                        .ttt/.env at each request, never written or printed
  --token-env <NAME>    That variable (default: GH_TOKEN, GITLAB_TOKEN)

HEADLESS: with -y, or when stdin is not a terminal, init never prompts and
fails naming each flag it still needs.
  -y, --yes             Non-interactive mode (use defaults/provided args)
  -h, --help            Show this help message

EXAMPLES:
  ttt init                           # Interactive Linear setup
  ttt init --source=trello           # Interactive Trello setup
  ttt init --source local --team MP -y   # Local board, issues MP-1, MP-2, ...
  ttt init --source github --repo wayne930242/skald -y   # GitHub issues, SKALD-<n>
  ttt init --source gitlab --project group/sub/skald -y  # GitLab issues, SKALD-<n>
  ttt init --source itsaplan --base-url https://plan.example.com/api --project acme.MKT -y
  ttt init --user alice@example.com --labels "Frontend,Backend"
  ttt init -k lin_api_xxx -y
`);
}
