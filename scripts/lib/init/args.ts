/**
 * Command line argument parsing for init
 */

import { isValidSourceType } from "../adapters/index.js";
import {
	DEFAULT_SOURCE_TYPE,
	SOURCES,
	unknownSourceMessage,
} from "../adapters/registry.js";
import type { InitOptions, TaskSourceType } from "./types.js";

/** `--source <type>`: an unknown or missing type stops init. */
function sourceArg(value: string | undefined): TaskSourceType {
	if (value && isValidSourceType(value)) return value;
	console.error(
		value
			? `Error: ${unknownSourceMessage(value)}`
			: `Error: --source needs a type: ${Object.keys(SOURCES).join(", ")}.`,
	);
	process.exit(1);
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
	"--in-review-label": "inReviewLabel",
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
		process.exit(1);
	}
	(options as Record<string, unknown>)[field] = value;
}

export function parseArgs(args: string[]): InitOptions {
	const options: InitOptions = { interactive: true };

	for (let i = 0; i < args.length; i++) {
		const arg = args[i];

		// Handle --key=value format
		if (arg.includes("=")) {
			const [key, value] = arg.split("=", 2);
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
			case "--in-progress-label":
			case "--in-review-label":
				setForgeOption(options, arg, args[++i]);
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

LOCAL SOURCE (a work board in .ttt/local, no Linear/Trello login):
  -u, --user <name>     Your name (default: your OS user name)
  --email <addr>        Your email (default: <name>@local)
  --members <names>     Other team members, comma-separated
  --team-name <name>    Team display name (default: the key)
  --statuses <list>     Workflow in order, "Name" or "Name:type"; types are
                        backlog, unstarted, started, completed, canceled
                        (default: Backlog, Todo, In Progress, In Review,
                        Done, Canceled)
  Re-running init keeps the board's issues, numbering, and statuses.

GITHUB SOURCE (statuses from labels the repo already has; ttt never creates one):
  --repo <owner/name>   The one repository whose issues this workspace takes
  --host <host>         GitHub host (default: github.com)
  --key <KEY>           Ticket key, tickets are KEY-<number> (default: the
                        repo name upper-cased, e.g. SKALD)
  --in-progress-label <name>   Existing label standing for In Progress
  --in-review-label <name>     Existing label standing for In Review
  -u, --user <login>    Your GitHub login (default: gh's logged-in user)
  Auth is the logged-in GitHub CLI ('gh auth login --hostname <host>');
  ttt never reads the token. Init never creates labels.

GITLAB SOURCE (preview; plain issues of one project, statuses from its labels):
  --project <path>      The project path, nested groups too (group/sub/name)
  --host <host>         GitLab host (default: gitlab.com)
  --key <KEY>           Ticket key (default: the project name upper-cased)
  --in-progress-label <name>   Existing label standing for In Progress
  --in-review-label <name>     Existing label standing for In Review
  --canceled-label <name>      Existing label a canceled issue carries (a
                        closed GitLab issue has no close reason; cancel
                        needs this label)
  -u, --user <login>    Your GitLab username (default: glab's logged-in user)
  Auth is the logged-in GitLab CLI ('glab auth login --hostname <host>'),
  whose token needs the api scope; ttt never reads it. Whether an issue keeps
  several assignees is read from the plan; edit source.gitlab.multi_assignee
  if it is wrong.
  -y, --yes             Non-interactive mode (use defaults/provided args)
  -h, --help            Show this help message

EXAMPLES:
  ttt init                           # Interactive Linear setup
  ttt init --source=trello           # Interactive Trello setup
  ttt init --source local --team MP -y   # Local board, issues MP-1, MP-2, ...
  ttt init --source github --repo wayne930242/skald -y   # GitHub issues, SKALD-<n>
  ttt init --source gitlab --project group/sub/skald -y  # GitLab issues, SKALD-<n>
  ttt init --user alice@example.com --labels "Frontend,Backend"
  ttt init -k lin_api_xxx -y
`);
}
