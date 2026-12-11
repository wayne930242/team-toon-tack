---
description: Local board (source local, no account) in the work store, ttt migrate --to-store from a ttt 3 board, local records beside a remote source, and moving the board into Linear with ttt migrate.
---

# Local board and ttt migrate

A workspace whose `ttt capabilities` reports the local source keeps its issues in the work store, with no Linear or Trello account and no API key.
The work store is `<configHome>/projects/<key>/work/` (`ttt config paths` shows the personal folder that holds it): one record per issue, shared by every worktree of the project and by sb's pool.
`ttt sync` on a local board prints "nothing to sync" and exits 0.

## ttt 3 boards: `ttt migrate --to-store`

ttt 4 refuses every local-board command while `.ttt/local` holds a ttt 3 board, and the refusal names the command:

```bash
ttt migrate --to-store
```

Each issue keeps its id (`GAM-1` stays `GAM-1`) and the next one continues the numbering, unless sb's pool made the store first: then the store keeps its prefix (`L-50`) and each board id stays a former id that still names its record.
Comments, assignees, blocked-by relations, estimates, priorities, labels and the board's statuses go over; `.ttt/local` is renamed `.ttt/local.migrated`.
A rerun after a failure creates only the issues not yet in the store.

## Working on the board

Every command from the main page works the same way: `create`, `show`, `claim`, `status`, `assign`, `edit`, `cancel`, `comment`, `done`, `estimate`, and work orders (`ttt order`).
What differs:

- IDs are `<team key>-<n>` (`MP-1`), the store's alias prefix and counter, never reused. `mp-1`, `1`, `local:MP-1`, a former id, and the record's uid (`p_…`) name it too.
- `--json` output names each ticket's `link`: `item:<uid>` for a local record, the token sb uses.
- `ttt show --remote` reads the whole board, not only `cycle.toon`.
- `ttt claim next` hands out only records the store calls claimable: never a Backlog one, one waiting on another record or blocked until a later time, one assigned to someone else, or one an sb session, a device, or another person holds. Your own come first; with none assigned to you, it takes unassigned ones. The claim records you as the holder.
- The status shown follows the record's state: after sb claims a "Todo" record it shows the board's started status, and after sb returns it, the todo status.
- A move the store has no single step for (Backlog → In Progress, Done → In Progress or Canceled, In Progress → Backlog) runs as one write of several steps: a refused step writes nothing, and the error names it. Todo or Backlog → Done is one step.
- Work sb offers to named sessions is not on the board: no ttt command shows, claims, changes or cancels it. A wait on it shows as "other work".
- A record an sb session or another device holds can only be canceled through ttt (`ttt cancel`); sb tells its holder. Editing, assigning, or finishing it is refused.
- `ttt claim` takes a ticket for you, so one assigned to someone else is refused; `ttt status --set in-progress` starts a ticket for its assignee.
- A done or canceled record's title, description, priority and estimate take no edits until it is reopened (`ttt status <id> --set todo`); labels still change.
- Reassigning a started ticket (`ttt assign <id> -a bob`) hands the claim to the new assignee; unassigning it is refused.
- Story points are the board's `estimate`: `ttt create --estimate 3`, `ttt edit MP-1 --estimate 5`. `ttt estimate MP-1 6` is still your own hours, kept in `cycle.toon`.
- Relations: `ttt edit MP-2 --blocks MP-3`, `--blocked-by`, `--related`. A parent is set with `ttt create --parent MP-1`.
- Completion is `simple`: `ttt done` moves the ticket to the done status; there is no strict review or upstream mode.

```bash
ttt init --source local --team MP --user "Alice" --labels "Bug,Feature" -y
ttt create -t "Fix login" -p 2 -l Bug --estimate 3
ttt claim next
ttt done -m "Fixed"
```

Change the board only through `ttt`.
Each write holds the record's lock and passes the store's ownership check; a record file edited by hand is skipped with a warning, never written over.

## Local records beside a remote source

Every workspace has a work store, and sb's pool posts records there. In a Linear, GitHub, GitLab or Trello workspace, `local:<alias>`, a record's uid, or an alias the store hands out (`L-3`, never a ticket key) names a local record, and `show`, `comment`, `assign`, `edit` and `cancel` act on it. Claim, done and handoff of a local record under a remote source are not available yet.
`ttt init` and `ttt sync` write the store's binding (the team and QA teams, repo, project or board) and remote keys; a local prefix equal to a remote key moves to `L`, the records are renumbered, and the old ids stay reachable as `local:<id>`.

The store also holds a record for each remote ticket ttt hands over, bound to it, so sb sees tickets without calling the tracker. `ttt sync` refreshes, ends or reopens them and gives your or unassigned Todo tickets one; `ttt claim` records you as holder (an sb session's or device's claim stays theirs); `ttt done`, `ttt order close` and `ttt cancel` end it; `ttt handoff --release` returns your claim. To turn a local record into a ticket, run `ttt create --item <alias>`: the record is bound to the new ticket and keeps its uid and waiters. A close or handoff of a ticket whose record is bound to another source is refused before anything changes.

## Moving the board into Linear

Run this only when the user asks to move the board to Linear: it creates issues in a shared workspace.

```bash
export LINEAR_API_KEY="lin_api_..."
ttt migrate --to linear --dry-run          # the plan; writes nothing
ttt migrate --to linear --team ENG         # do it
ttt sync
```

1. Read the dry-run plan and show the user what does not go over as it is:
   - users with no Linear match, or whose name several Linear users share (their issues go in unassigned; an email in `config.toon` users picks one);
   - estimates off the team's scale (left out);
   - cycles, the creator, and the started, completed, and canceled dates (Linear sets those itself);
   - relations skipped because an issue left the board;
   - work orders that will switch to the Linear IDs.
2. Run it with the same `--team`.
3. On failure the source stays local and nothing is lost: fix what the error names and rerun the same command. A rerun continues where the last one stopped, never creates an issue twice, and sends issues edited since they were created as updates.
   While a run is going, or after one stopped (`.ttt/migration.toon` exists), every command that writes tickets, orders, the board, or the config, `ttt init` included, refuses until you rerun the same command, which finishes the switch from the plan in that file.
   A run stopped by Ctrl+C or SIGTERM before it planned its switch removes the file itself. When the refusal says nothing of the switch was written, the file holds no plan: rerunning or removing it is safe.
4. "Another ttt migrate is running": wait for it. Remove `migration.lock` in the personal folder only when no `ttt migrate` runs on this machine.
   "Commands that write are running": migrate starts only when none runs. Wait for the ones it names, then rerun. A lease in `.ttt/leases/` whose process is gone is ignored; remove one only when the command it names runs nowhere.
5. After success, the workspace uses Linear, and `cycle.toon` and every order under `.ttt/orders` name the Linear IDs. Use those IDs from now on. `migration-linear.toon` in the personal folder maps old IDs to new ones. The live records stay in the store, bound to their Linear issues; done and canceled ones stay local-only until the store's sweep archives them.

An order still working a ticket that is no longer on the board refuses the migration: drop that ticket first (`ttt order drop <order> <ticket> --reason ...`).

## Common Rationalizations

| Excuse | Reality |
|--------|---------|
| "I'll fix the record file by hand, it's just JSON" | A record that fails the store's check is skipped by every listing and refused by every write. Use `ttt edit`, `ttt status`, `ttt comment`. |
| "ttt refuses `.ttt/local`; I'll delete the folder" | It holds the only copy of a ttt 3 board. Run `ttt migrate --to-store`. |
| "The order still says MP-5, I'll keep using MP-5 after the migration" | After the switch `MP-5` is looked up in Linear and may be another team's issue. Use the ID the order and `cycle.toon` now hold. |
| "Migrate failed halfway; I'll delete the mapping file and start over" | The mapping is what keeps a rerun from creating every issue twice. Rerun the same command. |
| "The lock is in the way; I'll delete it" | A second run at the same time duplicates the board in Linear. Delete it only when no migrate runs. |
| "Commands refuse because of `.ttt/migration.toon`; I'll delete it" | Unless the refusal says nothing of the switch was written, orders and `cycle.toon` may already hold the Linear IDs while the source is still the board, so a command would act on the wrong ticket. Rerun `ttt migrate --to linear`; it removes the file when the switch is done. |
