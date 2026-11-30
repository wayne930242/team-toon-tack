---
name: ttt:sync
description: Sync Linear issues to local cycle data
arguments:
  - name: issue-id
    description: Optional specific issue ID to sync (e.g., MP-624)
    required: false
  - name: flags
    description: "Additional flags: --all (all statuses), --update (push local changes to the source)"
    required: false
---

<law>
YOU MUST execute the `ttt sync` command using the Bash tool.
DO NOT simulate, summarize, or skip the command.
DO NOT manually edit cycle.toon or any .ttt/ files.
The CLI handles all syncing logic — your job is to run it and report the output.
</law>

# /ttt:sync — Sync Issues

## Execution

Build the command from arguments and run it:

```bash
ttt sync {{ issue-id }} {{ flags }}
```

### Argument Resolution

| Input | Command |
|-------|---------|
| (none) | `ttt sync` |
| `MP-624` | `ttt sync MP-624` |
| `--all` | `ttt sync --all` |
| `--update` | `ttt sync --update` |
| `MP-624 --all` | `ttt sync MP-624 --all` |

## Full CLI Reference

```
Usage: ttt sync [issue-id] [--all] [--update]

Sync issues from Linear to local cycle.ttt file. With the local source
(ttt init --source local) there is nothing to sync: commands write the board.

Arguments:
  issue-id    Optional. Sync only this specific issue (e.g., MP-624; on
              Trello the card's shortLink, e.g., aB3dE5fG). A ticket the
              source does not have (exit 7), or a failed lookup (exit 5
              or 6), changes nothing; a malformed id, or a second one,
              exits 2 before any request. Codes: docs/machine-interface.md. With --update, only this ticket is pushed.

Options:
  --all       Sync all issues regardless of status (default: only Todo/In Progress)
  --update    Push local status changes to the source first (for local mode
              users): in-progress to the in-progress status, in-review to
              the testing status, completed to the done status. A ticket
              the source refuses keeps its local status; the rest still go
              and the sync exits 3. Without it, sync never writes to the
              source.
```

## After Execution

Report to the user:
- Number of tasks synced
- Current cycle name
- Any errors encountered

## Error Handling

| Error | Solution |
|-------|----------|
| `LINEAR_API_KEY not set` | Ask user to set `LINEAR_API_KEY` environment variable |
| `No cycle data found` | Cycle may not exist in Linear; ask user to verify |
| `No config found` | Run `ttt init` first |
| Network error | Retry once, then report to user |
| Exit 3 after `Not pushed to ...` | The source refused those tickets; their local status is kept. Fix the cause and rerun `ttt sync --update` |
| Nonzero exit, `cycle.toon` unchanged | The sync failed (5 auth, 6 network) or the ticket is not at the source (7); read the message, fix, rerun. Codes: docs/machine-interface.md |
| `Unknown source type` | Fix `source.type` in `config.toon` (linear, trello, local) |
