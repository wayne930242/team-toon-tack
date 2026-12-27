---
name: managing-linear-tasks
description: Drive Linear/Trello or local-board task work through the ttt CLI (sync, claim, record, complete), move a local board into Linear, and carry a train batch of tickets in a work order.
---

## 執行方式

在 Codex 與 Claude Code 中，使用可用的 shell 工具執行 `ttt` CLI。
任務資料以 CLI 的查詢結果為準；透過 CLI 更新 `.ttt/` 內的設定與狀態。
使用者要求完成任務時，執行 `ttt done -m "摘要"`。
Claude Code 也提供 `/ttt:*` slash commands，對應下方相同的 CLI 操作。


# Task Manager (Linear/Trello)

Manage developer task workflows using the `ttt` CLI.

## Command Router

依使用者意圖選擇下列 `ttt` CLI 指令：

| User Intent | Command | Example |
|-------------|---------|---------|
| Sync/fetch issues | `ttt sync` | "sync my issues", "pull from Linear" |
| Show/search issues | `ttt show` | "show MP-624", "list my tasks", "what issues do I have" |
| Claim ticket(s) → in-progress | `ttt claim` | "領票", "work on next", "start MP-624", "claim MP-624 MP-625" |
| Create a new issue | `ttt create` | "create issue", "open a ticket", "new task" |
| Reassign an issue | `ttt assign` | "assign MP-624 to john", "reassign to jane" |
| Edit issue fields | `ttt edit` | "rename MP-624", "change priority", "update labels" |
| Cancel an issue | `ttt cancel` | "cancel MP-624", "abandon this task" |
| Record an estimate | `ttt estimate` | "estimate MP-624 as 6h", "save 2.5h estimate" |
| Check/change status | `ttt status` | "what's my current task", "set MP-624 to blocked" |
| Add a comment | `ttt comment` | "comment on MP-624", "add note to task" |
| Read comments | `ttt comments <ticket> [--toon]` | Index; page back with `--before <comment-id> -n 10`, or read one with `--show <comment-id\|last\|last~N>` |
| Download attachments | `ttt attachments <ticket> --out <dir> [--toon]` | Add `--comment <id>` for one comment, or use `ttt comments <ticket> --show last --attachments <dir> --toon` for text and files together. |
| Hand a ticket to another session | `ttt handoff` | "交接", "hand off SKALD-42", "leave a handoff" |
| Complete task(s) | `ttt done` | "done", "mark complete", "finish task", "close MP-624 MP-625" |
| Track a train batch | `ttt order` | "開工單", "seal the order", "hand off the train", "close the batch after merge" |
| Move a local board to Linear | `ttt migrate` | "migrate to Linear", "搬到 Linear", "move the local board" |

**意圖符合時，透過 shell 工具執行對應的 `ttt` CLI 指令。**

## Quick Reference

```bash
ttt sync                    # Sync Todo/In Progress issues
ttt sync --all              # Sync all statuses
ttt sync MP-624             # Sync specific issue
ttt show                    # List all local issues
ttt show MP-624             # Show issue details
ttt show --user me          # My issues
ttt show --remote --user any --priority urgent,high  # Include others and unassigned
ttt show --remote --query "print layout"  # Titles and descriptions at Linear, GitHub or GitLab, closed ones too; add filters or --limit as needed
ttt show --remote --status Backlog --creator me  # Backlog tickets I created (any cycle)
ttt show --remote --status Backlog --user me     # Backlog tickets assigned to me
ttt claim next              # Claim highest priority pending task
ttt claim next 3            # Claim top 3 pending tasks
ttt claim MP-624 MP-625     # Batch claim (alias: ttt work-on)
ttt claim MP-700            # Not in local data (e.g. Backlog)? Fetched from remote, then claimed
ttt create                  # Create new issue (interactive)
ttt create -t "Title" -p 2  # Quick create with flags
ttt assign MP-624 -a john   # Reassign issue
ttt edit MP-624 -t "New"    # Edit title (or -d/-p/-l)
ttt cancel MP-624           # Cancel an issue
ttt estimate MP-624 6       # Save a 6-hour human estimate
ttt status                  # Current in-progress task
ttt status MP-624 --set +1  # Advance status
ttt comment MP-624 -m "msg" # Add comment to issue
ttt comment -m "msg"        # Comment on current task
ttt done -m "summary"       # Complete with message
ttt done MP-624 --commit <sha> [--repo <path>]  # Attach this commit; omit --commit for a message-only close
ttt done MP-624 --from-remote  # Complete a Todo ticket without claiming it first
ttt done MP-624 MP-625 -m "summary"  # Complete several tickets; done ones are skipped, exit non-zero if any failed
ttt done --list closes.json # Several tickets, each its own commit: [{"id","commit","repo","message"}]; none needs a claim
                            # exit 0 with -m means the completion comment is at the source; "comment is missing" → rerun the same command
ttt claim MP-624 --order auto --project app  # Claim into the project's open work order
ttt order close app/2026-11-11-a --merged <sha> --version v1.2.0  # After the merge: whole batch → Done
ttt migrate --to linear --dry-run  # Local board only: plan the move into Linear (see the local page)
ttt skills                  # Skills bundled with this ttt version; print one with: ttt skill <name> [page]
```

## Prerequisites

- **Linear**: `LINEAR_API_KEY` env var set
- **Trello**: `TRELLO_API_KEY` + `TRELLO_TOKEN` env vars set
- **Local board** (`local` in `ttt capabilities`): no key; print `ttt skill managing-linear-tasks local` before working on it or moving it to Linear
- **GitHub** (`source.type: github`) and **GitLab** (`source.type: gitlab`, preview): `gh auth login` or `glab auth login`; print `ttt skill managing-linear-tasks forges` before working on either (ticket ids, label statuses, claim refusals)
- `.ttt/` directory initialized (`ttt init`)

## Handing a ticket to another session

When another session (possibly on another machine) will finish a ticket, print `ttt skill managing-linear-tasks handoff` and follow it: preview with `ttt handoff ... --dry-run`, show the user, and post only after the user confirms.

## Standard Workflow

```
ttt sync → ttt claim next → ttt estimate <id> <hours> → [implement] → git commit → ttt comment -m "notes" → ttt done -m "..."
```

## Batch Work on a Train (Work Order)

When several tickets ride one integration branch and close together after its merge, claim them with `--order` and skip the per-ticket `ttt done`: closing a ticket before its train merged reports work as done that is not on the integration branch yet.
One side writes the order at a time, so workers report and the coordinator records.

Before working an order, print the page for your side and follow it:

- `ttt skill managing-linear-tasks orders-coordinator`: you claim tickets, record worker reports, and build the train.
- `ttt skill managing-linear-tasks orders-integrator`: you receive the train, merge it, and close its tickets.

```
Coordinator: ttt claim <ids> --order auto --project <p>
             ttt order set <order> <id> --branch --mr --head --review --tests   (per worker report)
             ttt order review <order> <ids>            → testing status, assignee kept
             ttt order train <order> --branch --mr
             ttt order seal <order> --gated-head <sha> → no more tickets; the next claim opens a new order
             ttt order export <order> --handoff        → block into the train MR; local copy read-only
Integrator:  ttt order import <file|->                 → becomes the writer
             ttt order return <order> <ids> --reason   → tickets leave the train; notice block to the coordinator
             ttt order close <order> --merged <sha> [--version v] [--dry-run]
Coordinator: ttt order carry <ids> --to auto --project <p> --text <notice>   → next order, history kept
Writer:      ttt order rework <order> <id> --reason    → in-review back to in-progress; a sealed order reopens
```

`ttt order close` runs each in-review ticket through the configured completion mode, comments MR, merge commit, version, and order id on it, and is safe to rerun after a failure.
Dropped and returned tickets are never completed and do not keep the order open.
`ttt order --help` lists every command.

## File Structure

```
.ttt/
├── project.toon    # Shared project settings, if enabled
├── cache.toon      # Label cache (ignored)
├── cycle.toon      # Current cycle tasks + local estimates (auto-generated)
├── orders/         # Work orders: <project>/<code>.toon (never commit, never edit by hand)
├── local/          # Local board: board.toon, issues/<ID>.toon (local source only; never edit by hand)
└── output/         # Downloaded attachments
```

`ttt config paths --json` locates the personal `config.toon`, `local.toon` and optional `.env` in the user's config directory. Legacy workspaces may still use repo-local files; use the reported paths rather than guessing.

## Troubleshooting

| Problem | Solution |
|---------|----------|
| No cycle data | `ttt sync` |
| Issue not found locally | `ttt show <id> --remote` or `ttt sync <id>` (`ttt status` auto-fetches from remote) |
| API key not set | Set `LINEAR_API_KEY` or `TRELLO_API_KEY` + `TRELLO_TOKEN` |
| Stale data | `ttt sync` to refresh |
| Order is read-only (handed off) | Import the returned copy, or `ttt order reclaim <order>`; a return notice imports without either |
| Ticket pulled out of a train | Integrator: `ttt order return`; coordinator: `ttt order carry ... --text <notice>` (keeps branch, MR, head, review, tests) |
| Ticket in review needs a fix | `ttt order rework <order> <id> --reason ...`, then `set`, `review`, and `seal` again |
| Order takes no more tickets (sealed) | `ttt claim <id> --order auto` opens the next order |
| `claim` exits 8 (3 when it is in review, done, or canceled): "is already <status> at the source" | Someone else holds it, or it moved on. Pick another ticket; `ttt sync <id>` refreshes your copy |
| `claim` or `status --set` exits 3: "未更新" | The source refused the change; nothing changed here. Fix the cause (status names, auth) and rerun |
| `sync` exits nonzero | Nothing changed in `cycle.toon`; fix the cause in the message and rerun |

## Common Rationalizations

| Excuse | Reality |
|--------|---------|
| "I'll edit `cycle.toon` directly, faster" | `cycle.toon` is auto-generated. Manual edits get overwritten on next `ttt sync`. Always go through the CLI. |
| "I remember this issue ID, no need to sync" | Remote status, assignee, priority may have changed. Run `ttt sync` or `ttt show <id> --remote` first. |
| "I'll create the issue in the Linear/Trello UI instead" | Bypassing `ttt create` leaves the new issue outside local cycle data. Use the CLI so it gets tracked. |
| "The MR is open, so I'll `ttt done` each train ticket now" | The ticket is done when its train merges. Record it in the order (`ttt order review`) and let `ttt order close` complete the batch. |
| "It left the train, I'll just `ttt claim --order auto` it again" | A fresh claim starts an empty record: branch, MR, head, review, and test runs are lost. `ttt order carry` takes them along. |
| "Task is obvious, skip `ttt done`" | `ttt done` syncs local + remote status, posts the completion message, and reads a Git commit only with `--commit`. Skipping leaves state inconsistent. |
| "I know what the task needs without reading it" | Fabricated assumptions produce wrong work. Run `ttt show <id>` before starting. |
| "Fetch issue details via Linear MCP / web UI" | The CLI is authoritative and token-efficient. Use `ttt show` / `ttt sync`, not alternate data paths. |

## Flowchart — Intent Routing

```dot
digraph ttt_router {
    rankdir=LR;

    user [label="User mentions\nLinear/Trello", shape=doublecircle];
    classify [label="Classify intent", shape=diamond];

    sync     [label="ttt sync",    shape=box];
    show     [label="ttt show",    shape=box];
    claim    [label="ttt claim",   shape=box];
    create   [label="ttt create",  shape=box];
    assign   [label="ttt assign",  shape=box];
    edit     [label="ttt edit",    shape=box];
    cancel   [label="ttt cancel",  shape=box];
    estimate [label="ttt estimate", shape=box];
    status   [label="ttt status",  shape=box];
    comment  [label="ttt comment", shape=box];
    done     [label="ttt done",    shape=box];
    order    [label="ttt order",   shape=box];
    migrate  [label="ttt migrate", shape=box];

    user -> classify;
    classify -> sync     [label="fetch / pull"];
    classify -> show     [label="show / list"];
    classify -> claim    [label="claim / start / next"];
    classify -> create   [label="create / new"];
    classify -> assign   [label="assign / reassign"];
    classify -> edit     [label="rename / change field"];
    classify -> cancel   [label="cancel / abandon"];
    classify -> estimate [label="estimate / Nh"];
    classify -> status   [label="current / set status"];
    classify -> comment  [label="comment / note"];
    classify -> done     [label="done / complete"];
    classify -> order    [label="train batch / work order"];
    classify -> migrate  [label="local board → Linear"];
}
```
