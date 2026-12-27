---
name: ttt:done
description: Mark one or more tasks as completed
arguments:
  - name: issue-id
    description: Issue ID if multiple tasks in progress (e.g., MP-624); several IDs complete them in one run
    required: false
  - name: message
    description: Completion message summarizing what was done
    required: false
  - name: from-remote
    description: Fetch issue from Linear (bypass local data check)
    required: false
  - name: commit
    description: Commit to attach; omit for a message without a commit
    required: false
  - name: repo
    description: Git repository to read the commit from (default - cwd)
    required: false
---

<law>
YOU MUST execute the `ttt done` command using the Bash tool.
DO NOT manually edit cycle.toon or Linear status by other means.
DO NOT skip this command — it updates both local and remote status, posts a completion comment, and syncs state.
</law>

# /ttt:done — Complete a Task

## Execution

```bash
ttt done {{ issue-id }} {{ "-m \"" + message + "\"" if message }} {{ "--from-remote" if from-remote }} {{ "--commit " + commit if commit }} {{ "--repo " + repo if repo }}
```

### Common Examples

```bash
ttt done                                # Complete current in-progress task
ttt done MP-624                         # Complete specific task
ttt done -m "Fixed null check"          # With completion message
ttt done MP-624 -m "Refactored auth"    # Specific task with message
ttt done MP-624 MP-625 -m "Merged"      # Several tasks, options shared by all
ttt done MP-624 --from-remote           # Issue not in local data, or still Todo (no claim needed)
ttt done MP-624 --commit 1a2b3c4        # Record an earlier commit, not HEAD
```

## Full CLI Reference

```
Usage: ttt done [issue-id...] [-m message] [--from-remote] [--commit <sha>] [--repo <path>]

Arguments:
  issue-id              Optional. Issue ID if multiple tasks in-progress.
                        Several IDs complete each ticket with the same options

Options:
  -m, --message         Completion message describing what was done
  -r, --from-remote     Fetch issue from Linear (bypass local data check;
                        also completes a Todo ticket without `ttt claim`)
  --commit <sha>        Attach this commit; no commit is attached by default
  --repo <path>         Git repository to read the commit from (default: cwd)
  --list <file|->       Close the tickets of a JSON array, each with its own options:
                        [{"id": "MP-1", "commit": "<sha>", "repo": "<path>", "message": "..."}]
```

## Several Tickets

With several IDs each ticket gets a result line (`✅ done`, `⏭️ already done`, `❌ failed`).
An ID that is unknown or not in progress stops the run before any ticket moves.
One failing ticket does not stop the rest, and the exit code is non-zero when any failed.
A ticket that is already done (under `strict_review`: already at the testing status) is skipped, so the same command can be rerun after a partial failure.
When each ticket has its own commit or message, use `ttt done --list <file|->`: no ticket needs a claim, and one failure of any kind leaves the others to close.
For a train batch tracked in a work order, close it with `/ttt:order` (`ttt order close`) instead.

## Before Running

Ensure:
1. If the ticket has a commit to record, pass its SHA with `--commit`
2. Code quality checks passed (lint, type-check) if applicable

## What It Does

Based on configured completion mode:

| Mode | Task Status | Parent Status |
|------|-------------|---------------|
| `simple` | → Done | → Done |
| `strict_review` | → Testing | → QA Testing |
| `upstream_strict` | → Done | → Testing (no valid parent: task goes straight to Testing) |
| `upstream_not_strict` | → Done | → Testing (no fallback) |

Additionally:
- Posts the completion message to Linear when one is supplied
- Includes commit details only when `--commit` is supplied
- Syncs task back from Linear to update local status

## Error Handling

| Error | Solution |
|-------|----------|
| `No in-progress task` | Specify issue-id explicitly |
| `Multiple in-progress` | Specify issue-id to disambiguate |
| `Issue not found` | Use `--from-remote` flag |
| `❌ MP-x failed` in a batch | Fix the cause and rerun the same command; done tickets are skipped |
| `不在進行中狀態` (task is Todo) | `ttt claim <id>` first, or `ttt done <id> --from-remote` |
| `Cannot read commit` | Check the supplied `--commit` and `--repo`, or omit `--commit` if the ticket has none |
| `is canceled at Linear` (exit 3) | Leave it, or if its work did land, `ttt status <id> --set todo` and close it again |
| `the completion comment is missing` (exit 3) | The status moved but the comment did not land; rerun the same command, which posts it once |
