# Work orders

[繁體中文](./work-orders.zh-TW.md) | English · [Back to the README](../README.md#ttt-order)

A work order keeps one train batch's tickets and evidence together from claim to Done.
The coordinator claims tickets and records what workers report; the integrator takes over at handoff and closes the batch after merge.
Only one side writes the order at a time.

## Storage and identity

Orders live in `.ttt/orders/<project>/<code>.toon` on the writer's machine; never commit them.
Writes use a temporary file and rename it into place, and a per-project lock serializes writes.
The default project is the directory that holds `.ttt`.
`TTT_ACTOR` supplies the writer's name in `owner` and the log; otherwise it is `<current_user>@<hostname>`.

## Stages and ticket states

The stages are `open` → `sealed` → `merged` → `closed`.
A project can have only one open order; `ttt claim --order auto` uses it or opens the next one after a seal.
Without an explicit ID, the order ID is `<project>/<YYYY-MM-DD>-<next letter>`.
An explicit claim into an order that cannot take the ticket fails before anything is claimed.
The ticket joins the order before the source moves; a ticket the source refuses leaves the order again.

Ticket states are `in-progress`, `in-review`, `dropped`, `returned`, and `done`.
A dropped or returned ticket does not block sealing or closing, is never completed by `close`, and can go into another order.
A ticket rides only one order per project at a time: `claim`, `carry`, and adoption by `review` reject a second order until the first drops or returns the ticket.

## Review, seal, and rework

`review` moves the ticket to the testing status without changing the assignee and records `in-review` in the order.
It uses `--status` if specified, otherwise `status_transitions.testing`, then `dev_testing_status`.
An open order can adopt a ticket it does not yet hold, subject to the one-order rule; Done and Canceled tickets are left where they are.

Posting a handoff with `--risk` or a `declare` comment updates the writable local orders holding that ticket. If the worker reported outside ttt, copy the declaration verbatim with `ttt order set <order> <ticket> --risk "<line>"`. Export and import carry it with the ticket; close records it in the merge comment, checking the ticket for a later declaration.

`set --review` binds the verdict to the current ticket head in `review_head`.
When `set --head` changes the head without a new review, `show` reports `stale: reviewed <old>, head now <new>`.
A verdict recorded before the ticket had a head, or an older record without `review_head`, is bound to no head: `show` reports `stale: review not recorded for a head, head now <head>`, or `..., no head` while the ticket has none. Test runs retain the SHAs they ran on.

`seal` stops new tickets from entering and requires every ticket to be in review, dropped, or returned.
Each ticket in review needs a head and a review recorded on that head; `seal --force` seals over a missing head or a missing or stale review.
Sealing again records a new gated head.
On a sealed order, `set --head` or `--review`, `drop`, and `return` reopen the order and clear its gated head, as `rework` does; gate and seal it again.
A merged order refuses `set` and `drop`; return a ticket the merge did not carry.
`rework` moves an in-review ticket back to `in-progress` in the order and at the source without changing the assignee.
A sealed order reopens and its gated head is cleared; record the new head and evidence with `set`, run `review`, and seal again.

```bash
ttt order rework app/2026-11-11-a MP-1 --reason 'gate red'
ttt order set app/2026-11-11-a MP-1 --head 2b3c4d5 --review 'P0/P1=0'
ttt order review app/2026-11-11-a MP-1
ttt order seal app/2026-11-11-a --gated-head 6e7f8a9
```

## Drop, return, and carry

`drop` leaves the source status unchanged.
`drop --notice` prints a fenced `toon ttt-return` notice to stdout and the human-readable message to stderr, so the receiving side can use the notice with `carry --text`.

The writer, usually the integrator, uses `return` to hand tickets back to the coordinator.
It keeps each ticket's full record, adds who returned it, when, and why, and moves it back to in-progress at the source without changing its assignee.
It prints a fenced `toon ttt-return` notice and is safe to repeat.
On a closed order, nothing changes and `--reason` is optional; the notice includes requested tickets already dropped or returned, excluding those already carried onward.

The coordinator uses `carry` to add the ticket as `in-progress` in another open order, preserving its branch, MR, head, review, and test runs and adding a `carried_from` record.
With `--to auto`, it uses or opens the order for `--project`, defaulting to the source order's project.
History comes from `--from`, the newest local order of the project holding the ticket if no source is specified, or the notice or order block supplied with `--text`.
An order this machine can still write marks the source ticket dropped with reason `carried to <order>`.
If the source is not writable here, the ticket must first be dropped or returned; a ticket still in progress or in review in a handed-off order cannot be carried.
`carry` does not change source statuses.

```bash
ttt order return app/2026-11-11-a MP-2 --reason 'waits for MP-9' > notice.md
ttt order carry MP-2 --to auto --project app --text notice.md
```

## Handoff, import, and reclaim

`export` prints a fenced order block for an MR description or a handoff note.
Export refreshes active tickets’ risk declarations at the source, including comments posted from another checkout. To export the recorded values without reading the tracker, pass `--cached-risk`. An already handed-off or closed copy keeps its snapshot.

`export --handoff` makes the local copy read-only; the receiver uses `import` to take over as writer.
Only a block exported with `--handoff` imports: a plain export leaves its sender writing too.
A writable local copy is never overwritten, and a copy this machine handed off takes only the receiver's later handoff, never its own block back or a block older than the handoff.
`--force` skips these checks.
Use `--id` to select a particular order from the input.

Importing a return notice records it on the local copy, even if handed off, without changing who writes it.
A later import of the order keeps such a return when the imported copy does not know it, and refuses when that ticket is done in the imported copy.
Keeping it changes the batch, so a sealed imported copy reopens and loses its gated head, as a `return` on it would; gate and seal it again.
When the input contains both an order block and a return notice, use `--order` or `--returns` to select which to import.
Write commands refuse on a handed-off copy: import the returned order, or use `reclaim` if it was returned without an export.

## Orders on pull and merge requests

On a GitHub or GitLab workspace the order can travel in the train's pull or merge request description of the workspace's repo.
`export <id> --handoff --to-pr <n>` hands the copy off, writes the block between `<!-- ttt-order:start -->` and `<!-- ttt-order:end -->`, keeps the rest of the description byte for byte, and reads it back; a description without the markers gets them appended after its text.
`import --from-pr <n>` reads only between the markers, with the same checks as any import.
`<n>` is `42`, `#42` or `!42`, `<repo>#42`, or the pull or merge request URL; an issue, another repo, or another host is refused.
`export --to-pr` without `--handoff` keeps the PR's block current while this copy stays the writer.

`export --to-pr` refuses from a handed-off copy, and over the PR's block of another order or of a newer revision, so a stale copy never replaces the handoff the receiver waits for.
If the description cannot be written after the handoff, the command exits nonzero: take the copy back with `reclaim` and export again.
Other sources refuse `--to-pr` and `--from-pr`; paste the printed block instead.

```bash
ttt order export app/2026-11-11-a --handoff --to-pr 900   # coordinator
ttt order import --from-pr 900                           # integrator
```

## Who closes a ticket

When the car's tickets ride a work order, the order's current writer closes them after the merge (`ttt order close`), and the coordinator only confirms on the notice that they are closed. A ticket outside any order is closed by the coordinator. The todo panel and the board never close tickets.

`ttt done` refuses a ticket that an order on this machine still holds in progress or in review while the order is not closed, a handed-off copy included, and names the order's close. It also refuses while an order file cannot be read, and names the file. `--force` completes it anyway, with a warning.
On the integrator's "landed" notice, the coordinator confirms with `ttt show <ticket> --remote` that the order closed it.

## Close after merge

Run `close --merged <sha>` after the train has merged; `--dry-run` previews without writing.
Each in-review ticket uses the same completion handler as `ttt done`, so the configured `completion_mode` and parent-issue updates apply.
Each completed ticket gets one comment with its MR, the merge commit, the version when supplied, and the order ID.
Dropped and returned tickets are untouched.
With `status_source: local`, close completes the tickets at the source too. A ticket still in Todo or In Progress at the source closes when the source shows what `cycle.toon` last saw, since the review was never pushed; one the source moved back since, for example after `sync --update` pushed its review, is refused as in remote mode. `sync --update` records in `cycle.toon` when it pushed a ticket's review, so the refusal holds after a plain `sync` copies the send-back into `cycle.toon`; a later local `order review` or `rework` clears that record, since its review has not been pushed.
One close of an order runs at a time: a second run waits for the first, up to five minutes, then skips the tickets it finished.

A ticket canceled at the source or moved out of review since the seal prevents closing until it is dropped or sent back to review.
Close requires the Done status; a ticket that the completion mode leaves at testing fails and keeps the order `merged` rather than `closed`.
This happens with `strict_review`, or with `upstream_strict` when there is no parent and the ticket itself goes to testing.
Rerun after resolving the failures; tickets already done are skipped and not commented on twice.

## Command arguments

| Subcommand | Arguments |
| --- | --- |
| `open` | `[<project>/<code>] [--project <p>] [--reviewer <name>]` |
| `list` | `[--project <p>] [--all]` |
| `show` | `<id> [--toon]` |
| `set` | `<id> <ticket> [--branch <b>] [--mr <mr>] [--head <sha>] [--review <verdict>] [--risk <line>] [--tests "<cmd> [@ <sha>] [= <result>]"]...` |
| `review` | `<id> <ticket>... [--status <name>]` |
| `train` | `<id> [--branch <b>] [--mr <mr>]` |
| `seal` | `<id> --gated-head <sha> [--force]` |
| `drop` | `<id> <ticket> --reason <text> [--notice]` |
| `rework` | `<id> <ticket> --reason <text>` |
| `return` | `<id> <ticket>... --reason <text>` (reason optional on closed orders) |
| `carry` | `<ticket>... --to <id\|auto> [--project <p>] [--from <id> \| --text <file\|->]` |
| `export` | `<id> [--handoff] [--to-pr <n>] [--cached-risk]` |
| `import` | `<file\|-> \| --from-pr <n> [--id <id>] [--force] [--returns \| --order]` |
| `reclaim` | `<id>` |
| `close` | `<id> --merged <sha> [--version <v>] [--dry-run]` |

`list --all` includes closed orders; `show --toon` prints the stored TOON.
`set` records ticket metadata, while `train` records the integration branch and its MR.
Each `set --tests` appends one test run; the SHA defaults to the ticket's head and the result defaults to `pass`.
For the coordinator-to-integrator example, see [`ttt order`](../README.md#ttt-order).
