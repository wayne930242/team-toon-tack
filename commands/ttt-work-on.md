---
name: ttt:work-on
description: Claim Linear/Trello ticket(s) and work on them
arguments:
  - name: issue-ids
    description: "One or more issue IDs (e.g., MP-624 MP-625), or 'next' / 'next <n>' for auto-select. Defaults to 'next'."
    required: false
  - name: dry-run
    description: Preview selection without changing status
    required: false
  - name: order
    description: "Work order to record the claimed tickets in: an order id, or 'auto' for the project's open order"
    required: false
  - name: project
    description: Project for order 'auto' (default - the directory that holds .ttt)
    required: false
---

<law>
YOU MUST execute the `ttt claim` command using the Bash tool.
DO NOT manually edit cycle.toon or change task status by other means.
After each task is completed, YOU MUST execute `/ttt:done -m "summary"`. This is MANDATORY.
</law>

# /ttt:work-on — Claim a Ticket and Work on It

`ttt claim` is the command; `ttt work-on` is its alias. Claiming moves the ticket
to in-progress locally and on the remote source.

## Execution

```bash
ttt claim {{ issue-ids | default: "next" }} {{ "--dry-run" if dry-run }} {{ "--order " + order if order }} {{ "--project " + project if project }}
```

### Argument Resolution

| Input | Command |
|-------|---------|
| (none) | `ttt claim next` |
| `next` | `ttt claim next` |
| `next 3` | `ttt claim next 3` |
| `MP-624` | `ttt claim MP-624` |
| `MP-624 MP-625` | `ttt claim MP-624 MP-625` |
| `--dry-run` | `ttt claim next --dry-run` |
| `MP-624 --dry-run` | `ttt claim MP-624 --dry-run` |
| `MP-624 MP-625` in a train batch | `ttt claim MP-624 MP-625 --order auto --project <name>` |

## Full CLI Reference

```
Usage: ttt claim [issue-id...] [options]

Claim ticket(s): move them to in-progress locally and on the remote source.
Alias: ttt work-on

Arguments:
  issue-id    One or more issue IDs (e.g., MP-624 MP-625)
              'next' claims the highest priority pending task
              'next <n>' claims the top <n> pending tasks
              If omitted, shows interactive multi-select
              An ID missing from local data (e.g. a Backlog ticket outside
              the cycle) is fetched from the source, stored locally, and
              claimed like any other

Options:
  --dry-run            Pick tickets without changing status (preview only)
  --order <id|auto>    Also record the claimed tickets in a work order
                       (see 'ttt order --help'). 'auto' is the project's open
                       order; when the last one was sealed, a new order
                       <project>/<YYYY-MM-DD>-<next letter> is opened
  --project <name>     Project for '--order auto'
                       (default: the directory that holds .ttt)
```

Tickets that are already completed, in review, or blocked are reported and
skipped without stopping the rest of the batch. An ID found neither locally nor
at the source aborts before anything is claimed. Find Backlog tickets first with
`ttt show --remote --status Backlog --creator me` (or `--user me`), then claim by ID.

## After Claiming — Delegate the Implementation

This command claims the tickets. The implementation workflow belongs to the user.

**Use the user's own workflow whenever one exists** — routing or laws in their root `CLAUDE.md`, the project `CLAUDE.md`, or a `work-on` / `start-work` skill. Follow it as written and add nothing.

**Only when none exists**, run this minimal loop:

- Branch using the repo's existing naming convention.
- State a short plan before coding; for unclear scope or 3+ files, settle the scope with the user first.
- Write the failing test first, then the minimal code to pass it.
- Run lint / type / test and report the real output before claiming completion.
- Offer `/ttt:write-work-on-skill` to capture this project's commands as a reusable skill.

When several tickets were claimed at once, carry them one at a time and close
each with `/ttt:done -m "summary"` before starting the next.

## Batch Work on a Train

When the tickets ride one integration branch and are closed together after its
merge, claim them with `--order` and do not run `/ttt:done` per ticket. The work
order then carries them to Done: see `/ttt:order`.

## Error Handling

| Error | Solution |
|-------|----------|
| `No cycle data found` | Run `ttt sync` first |
| `No eligible tasks` | All tasks assigned or in-review; run `ttt sync` to refresh |
| `Issue not found` | Run `ttt sync <id>` to fetch it |
| `Order ... takes no more tickets` | The order is sealed; use `--order auto` to claim into the next one |
| `already in order ...` | The ticket rides another order; drop it there first (`ttt order drop`) |
| `is already <status> at the source; not claimed` | Someone else holds it; pick another ticket. The check narrows, but cannot close, the window in which two machines both claim it |
| `未更新` (exit 3; 5 or 6 when auth or the network failed) | The source refused the change and nothing changed here; fix the cause and rerun |
