import { sourceOf } from "./lib/adapters/registry.js";
import { recordSync } from "./lib/bound/commands.js";
import { bindingFor, bindStore } from "./lib/local/binding.js";
import { boardStore } from "./lib/local/store.js";
import { fail, reportError, result } from "./lib/machine/index.js";
import { parseCommandArgs } from "./lib/strict-args.js";
import { lastPush } from "./lib/sync/push.js";
import { resolveTicketInput } from "./lib/ticket-input.js";
import {
	getPaths,
	getSourceType,
	loadConfig,
	loadCycleData,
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
  issue-id    Optional. Sync only this specific issue (e.g., MP-624; on
              Trello the card's shortLink, e.g., aB3dE5fG; on GitHub 42,
              '#42', SKALD-42, owner/repo#42, or the issue URL, and on
              GitLab group/project#42; a pull or merge request is
              refused). A ticket the
              source does not have (exit 7), or a failed lookup, exits
              nonzero and changes nothing; a malformed id, or a second
              one, exits 2 before any request. With --update, only this
              ticket is pushed.

Options:
  --all       Sync all issues regardless of status (default: only Todo/In Progress)
  --update    Push local status changes to the source first (for local mode
              users): in-progress to the in-progress status, in-review to
              the testing status, completed to the done status. Each
              ticket is read at the source first and that read decides: a
              ticket closed there (done, canceled) is not reopened. A
              ticket the source refuses keeps its local status; the rest
              still go and the sync exits 3. Without it, sync never writes
              to the source.

What it does:
  - On Linear, expect seconds for a small cycle; large cycles or many image
    downloads can take minutes. Progress is printed to stderr.
  - Fetches active cycle from Linear
  - Downloads issues with Todo/In Progress status (or all with --all)
  - Filters by current_user assignee (all users if none configured)
  - Filters by label if configured
  - Remote mode: takes each ticket's status from the source
  - Local mode: keeps a local change that waits for --update until the
    source shows it applied or closes the ticket, and any other local
    status until the source moves the ticket
  - Keeps tickets in progress or in review here while they are open at
    the source, even when they left the filter; so too a ticket whose push
    failed, or a local change --update has not pushed yet, even with a
    label in exclude_labels
  - Keeps what another command wrote while the sync ran (a claim, an
    estimate), in any field
  - Updates config with new cycle info
  - Records the tickets in the work store (shared with sb's pool): each
    ticket read refreshes its record, a closed one ends it, a reopened one
    reopens it, and a Todo ticket of yours or nobody's gets one. A full
    sync also reads at the source up to 20 tickets the store still holds
    open that the sync did not read (last read over 6 hours ago), so one
    closed outside the filter ends too

Examples:
  ttt sync              # Sync Todo/In Progress issues
  ttt sync --all        # Sync all issues regardless of status
  ttt sync MP-624       # Sync only this specific issue
  ttt sync --update     # Push local changes to Linear, then sync`);
		process.exit(0);
	}

	// Only sync's own options, and one ticket id at most: anything else is a
	// usage error before any read or write, never a full sync
	const parsed = parseCommandArgs("sync", args, {
		switches: ["--update", "--all"],
		maxPositionals: 1,
	});
	const { positionals } = parsed;
	const shouldUpdate = parsed.has("--update");
	const syncAll = parsed.has("--all");

	const config = await loadConfig();
	const localConfig = await loadLocalConfig();
	const { outputPath } = getPaths();
	const source = sourceOf(config);

	// The positional is a ticket id of this source, or a usage error
	const singleArg = positionals[0];
	if (singleArg !== undefined && !source.singleIssueId.test(singleArg)) {
		fail(
			"usage",
			`"${singleArg}" is not a ticket id of this source (e.g. MP-123). Nothing synced.`,
			{ input: singleArg },
		);
	}
	const singleIssueId =
		singleArg === undefined ? undefined : resolveTicketInput(config, singleArg);

	// How the source syncs (the registry's wiring); the local board is its
	// own source and has none
	if (!source.loadSync) {
		// The local board in the work store is the source itself; commands
		// write it and cycle.toon together, so there is no remote to pull from
		console.log(
			"Source is the local board (the work store): nothing to sync. Commands update the board directly; 'ttt show --remote' lists the whole board.",
		);
		result({
			source: getSourceType(config),
			synced: false,
			reason: "local-board",
		});
		return;
	}
	const syncer = await source.loadSync();
	const reads = await syncer(config, localConfig, {
		shouldUpdate,
		syncAll,
		singleIssueId,
		outputPath,
	});
	// The work store learns the workspace's remote. Linear's team keys come
	// from Linear, so its sync binds the store itself and this knows none
	const want = bindingFor(config, localConfig);
	if (want) await bindStore(boardStore(), want);
	// Then the records of the tickets read (work-store spec §9 row 4)
	const store = await recordSync(config, localConfig, reads, !singleIssueId);
	const data = await loadCycleData();
	const tickets = (data?.tasks ?? []).filter(
		(t) => !singleIssueId || t.id === singleIssueId,
	);
	result({
		source: getSourceType(config),
		synced: true,
		all: syncAll,
		single: singleIssueId ?? null,
		cycle: data
			? { id: data.cycleId, name: data.cycleName, updatedAt: data.updatedAt }
			: null,
		count: tickets.length,
		tickets: tickets.map((t) => ({
			id: t.id,
			title: t.title,
			status: t.status,
			localStatus: t.localStatus,
		})),
		store: store ?? null,
		push: shouldUpdate
			? {
					pushed: lastPush?.pushed ?? 0,
					failed: lastPush?.failed ?? [],
					reviewed: lastPush?.reviewed ?? [],
				}
			: null,
	});
}

sync().catch(reportError);
