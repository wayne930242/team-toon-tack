/**
 * Done module argument parsing
 */

import { TttError } from "../machine/index.js";
import { parseCommandArgs } from "../strict-args.js";
import type { DoneArgs } from "./types.js";

export function parseArgs(args: string[]): DoneArgs {
	const parsed = parseCommandArgs("done", args, {
		switches: ["--force", ["--from-remote", "-r"]],
		values: [["--message", "-m"], "--commit", "--repo", "--list"],
	});
	const issueIds: string[] = [];
	for (const arg of parsed.positionals) {
		if (!issueIds.some((id) => id.toUpperCase() === arg.toUpperCase())) {
			issueIds.push(arg);
		}
	}
	const message = parsed.value("--message");
	const fromRemote = parsed.has("--from-remote");
	const force = parsed.has("--force");
	const pathValue = (name: string) => {
		const value = parsed.value(name);
		if (value !== undefined && (!value || value.startsWith("-"))) {
			throw new TttError("usage", `${name} requires a value.`);
		}
		return value;
	};
	const commit = pathValue("--commit");
	const repo = pathValue("--repo");
	if (repo && !commit)
		throw new TttError("usage", "--repo only applies with --commit");
	const list = parsed.value("--list");
	if (list !== undefined) {
		if (!list || (list !== "-" && list.startsWith("-")))
			throw new TttError("usage", "--list requires a file, or - for stdin.");
		if (issueIds.length > 0 || message !== undefined || commit) {
			throw new TttError(
				"usage",
				"--list names the tickets itself, each with its own message, commit and repo: give no ticket id, -m, --commit or --repo beside it. Nothing changed.",
			);
		}
	}

	return {
		issueIds,
		message,
		fromRemote,
		commit,
		repo,
		force,
		...(list !== undefined ? { list } : {}),
	};
}

export function printHelp(): void {
	console.log(`Usage: ttt done [issue-id...] [-m message] [--from-remote] [--commit <sha>] [--repo <path>] [--force]
       ttt done --list <file|-> [--force]

Arguments:
  issue-id          One or more issue IDs (e.g., MP-624 MP-625). Optional if only
                    one task is in-progress. With several IDs the options apply
                    to every ticket, each ticket gets a result line, a ticket
                    that is already done is reported and skipped, and the exit
                    code is non-zero when any ticket failed

Options:
  -m, --message     AI summary message describing the fix
  -r, --from-remote Fetch issue directly from Linear (bypasses local data check)
                    Use when issue exists in Linear but not in local sync data.
                    Also completes a ticket that is still Todo without 'ttt claim'
                    (no extra In Progress transition)
  --commit <sha>    Record this commit. Without --commit, no commit is attached.
  --repo <path>     Repository for --commit (default: cwd); requires --commit
  --list <file|->   Close the tickets of a JSON array, from a file or stdin, each
                    with its own commit, repo (default: cwd) and message:
                    [{"id": "MP-1", "commit": "<sha>", "repo": "apps/a", "message": "..."}]
                    Only id is required. Every ticket is read at the source, so
                    none needs a claim. One that fails does not stop the others,
                    and the exit code is non-zero; a malformed list changes nothing
  --force           Complete a ticket a work order on this machine still holds.
                    Without it, such a ticket is refused: the order's writer
                    closes it after the merge with 'ttt order close'

Examples:
  ttt done                         # Complete current in-progress task
  ttt done MP-624                  # Complete specific task
  ttt done -m "Fixed null check"   # With completion message
  ttt done MP-624 -m "Refactored"  # Specific task with message
  ttt done MP-624 MP-625 -m "Merged in v1.2.0"  # Several tickets, one message
  ttt done MP-624 --from-remote    # Complete issue fetched directly from Linear
  ttt done MP-624 --commit 1a2b3c4 # Record an earlier commit, not HEAD
  ttt done MP-624 --commit 1a2b3c4 --repo ~/projects/app
  ttt done --list closes.json      # Several tickets, each its own commit and message`);
}
