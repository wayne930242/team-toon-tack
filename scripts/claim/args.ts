/** `ttt claim`'s help, its arguments, and how it picks the tickets to claim. */

import { PRIORITY_LABELS } from "../lib/display.js";
import { fail, result, TttError } from "../lib/machine/index.js";
import { checkbox } from "../lib/machine/prompt.js";
import type { ClaimTarget } from "../lib/order/store.js";
import { parseCommandArgs } from "../lib/strict-args.js";
import type { Task } from "../utils.js";

export const NEXT_ALIASES = ["next", "下一個", "下一個工作"];
export const NO_PENDING_MESSAGE = "✅ 沒有待處理的任務，所有工作已完成或進行中";

export const HELP = `Usage: ttt claim [issue-id...] [options]

Claim ticket(s): move them to in-progress locally and on the remote source.
In remote mode claim reads each ticket at the source first, and the source
decides, not this machine's cycle.toon: one In Progress there and assigned
to you is a re-claim (stored, exit 0, nothing written to the source); one In
Progress there and not assigned to you is refused, and claim exits 8 before
any ticket changes; one in review, done, or canceled there is not claimed,
and claim exits 3 after claiming the others. This narrows, but cannot
close, the window in which two machines both claim a ticket. Then the
source moves first: a ticket it refuses stays as it was, and claim exits 3.
On an unassigned Linear ticket or Trello card, claim sets the status and
assignee together. The first current_user needs a source user ID.
A re-claim reports "already yours" and --json sets data.reclaimed to true.
Alias: ttt work-on

Arguments:
  issue-id    One or more issue IDs (e.g., MP-624 MP-625)
              'next' claims the highest priority pending task
              'next <n>' claims the top <n> pending tasks
              (assigned to you; on a local board with none assigned to
              you, unassigned tasks in a Todo status, left unassigned)
              If omitted, shows interactive multi-select
              An ID missing from local data (e.g. a Backlog ticket outside
              the cycle) is fetched from the source, stored locally, and
              claimed like any other. One already in progress there is
              refused, unless the source assigns it to you: then it is
              stored as your own claim

Options:
  --dry-run            Pick tickets without changing status (preview only)
  --order <id|auto>    Also record the claimed tickets in a work order
                       (see 'ttt order --help'). 'auto' is the project's open
                       order; when the last one was sealed, a new order
                       <project>/<YYYY-MM-DD>-<next letter> is opened
  --project <name>     Project for '--order auto'
                       (default: the directory that holds .ttt)

Examples:
  ttt claim                     # Interactive multi-select
  ttt claim MP-624              # Claim one ticket
  ttt claim MP-624 MP-625       # Claim several tickets at once
  ttt claim next                # Claim highest priority pending task
  ttt claim next 3              # Claim top 3 pending tasks
  ttt claim --dry-run           # Preview without changes
  ttt claim MP-624 --order auto --project app   # Claim into the open work order`;

/** No pending ticket to pick: a success that claims nothing. */
function nothingPending(): never {
	console.log(NO_PENDING_MESSAGE);
	result({ claimed: [], pending: 0 });
	process.exit(0);
}

export async function selectInteractively(
	pendingTasks: Task[],
): Promise<string[]> {
	if (pendingTasks.length === 0) nothingPending();

	const selected = await checkbox({
		message: "選擇要領的票 (空白鍵多選, Enter 確認):",
		choices: pendingTasks.map((task) => ({
			name: `${PRIORITY_LABELS[task.priority] || "⚪"} ${task.id}: ${task.title}`,
			value: task.id,
			description: task.labels.join(", "),
		})),
	});

	if (selected.length === 0) {
		console.log("已取消");
		result({ claimed: [], canceled: true });
		process.exit(0);
	}
	return selected;
}

export function selectNext(
	countArg: string | undefined,
	pendingTasks: Task[],
): string[] {
	const count = countArg ? Number.parseInt(countArg, 10) : 1;
	if (!Number.isInteger(count) || count < 1) {
		fail("usage", `Invalid count: ${countArg}`);
	}
	if (pendingTasks.length === 0) nothingPending();
	const ids = pendingTasks.slice(0, count).map((t) => t.id);
	console.log(`Auto-selected: ${ids.join(", ")}`);
	return ids;
}

export async function resolveIssueIds(
	positional: string[],
	pendingTasks: Task[],
): Promise<string[]> {
	if (positional.length === 0) return selectInteractively(pendingTasks);
	if (NEXT_ALIASES.includes(positional[0])) {
		return selectNext(positional[1], pendingTasks);
	}
	return [...new Set(positional)];
}

export interface ClaimArgs {
	positional: string[];
	dryRun: boolean;
	/** Work order to record the claimed tickets in */
	target?: ClaimTarget;
}

export function parseClaimArgs(args: string[]): ClaimArgs {
	const parsed = parseCommandArgs("claim", args, {
		switches: ["--dry-run"],
		values: ["--order", "--project"],
	});
	const positional = parsed.positionals;
	const dryRun = parsed.has("--dry-run");
	for (const { name, value } of parsed.options) {
		if (value !== undefined && (!value || value.startsWith("-"))) {
			throw new TttError("usage", `${name} requires a value.`);
		}
	}
	const order = parsed.value("--order");
	const project = parsed.value("--project");

	if (project && !order) {
		throw new TttError("usage", "--project is only used with --order.");
	}
	return {
		positional,
		dryRun,
		target: order ? { order, project } : undefined,
	};
}
