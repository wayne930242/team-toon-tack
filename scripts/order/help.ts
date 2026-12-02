/** `ttt order --help`. */
export const HELP = `Usage: ttt order <command> [options]

A work order is one file per train batch: .ttt/orders/<project>/<code>.toon.
It carries the batch's tickets from claim to Done. One side writes it at a
time: the coordinator who claims, then the integrator who merges.

Ticket states: in-progress, in-review, dropped (left out by the writer),
returned (handed back to the coordinator), done. A dropped or returned ticket
is never completed by close, and another order may take it.

Commands:
  open [<project>/<code>] [--project <p>] [--reviewer <name>]
        Open an order. Without an id: <project>/<YYYY-MM-DD>-<next letter>.
        A project holds one open order at a time.
  list [--project <p>] [--all]
        List orders (closed ones only with --all).
  show <id> [--toon]
        Show an order; --toon prints the stored TOON.
  set <id> <ticket> [--branch <b>] [--mr <mr>] [--head <sha>]
        [--review <verdict>] [--risk <declaration>] [--tests "<cmd> [@ <sha>] [= <result>]"]...
        Record a ticket's branch, MR, head, review verdict, and test runs.
        Each --tests appends one run; the sha defaults to the ticket's
        head, the result to "pass". A review is bound to the head it was
        recorded on: when --head moves without a new --review, show marks
        the review stale (reviewed <old>, head now <new>). On a sealed
        order, --head or --review opens it again and clears its gated
        head. A merged order refuses set.
  review <id> <ticket>... [--status <name>]
        Move tickets to the testing status (assignee unchanged) and mark
        them in-review. An open order adopts a ticket it does not hold yet,
        unless another order of the project holds it. Done or Canceled
        tickets are left where they are.
  train <id> [--branch <b>] [--mr <mr>]
        Record the train branch and its merge request.
  seal <id> --gated-head <sha> [--force]
        Fix the batch: no more tickets. Every ticket must be in review,
        dropped, or returned, and each one in review needs a review
        verdict recorded on its current head ('set --review'); --force
        seals over a missing or stale one. Sealing again records a new
        gated head.
        A later set --head/--review, drop, rework, or return opens the
        order again and clears the gated head: gate and seal it anew.
  drop <id> <ticket> --reason <text> [--notice]
        Leave a ticket out of the batch; its remote status is not touched.
        A sealed order opens again; a merged order refuses drop (return
        the ticket instead).
        --notice also prints a return notice block for the ticket on stdout
        (the message goes to stderr), for the side that will carry it on.
  rework <id> <ticket> --reason <text>
        Send an in-review ticket back to work inside its order: in-progress
        here and at the source (assignee unchanged). A sealed order opens
        again and its gated head is cleared, so it must be sealed anew.
  return <id> <ticket>... --reason <text>
        Writer (normally the integrator): hand tickets back to their
        coordinator. Each is marked returned with who/when/why and keeps its
        record; its remote status goes back to in-progress (assignee
        unchanged); a ticket canceled at the source stays canceled. Prints
        a return notice block for the coordinator. Close skips returned
        tickets. A sealed order opens again; a merged one stays merged.
        Safe to repeat.
        On a closed order nothing changes and --reason is optional: tickets
        that were dropped or returned (not ones carried on) are printed as a
        notice, so carry --text takes them with their history.
  carry <ticket>... --to <id|auto> [--project <p>] [--from <id> | --text <file|->]
        Coordinator: take tickets into another open order with their branch,
        MR, head, review, and test runs, plus a carried_from record. auto is
        the open order of --project (default: the source's project). The
        history comes from a local order (--from, else the newest order of
        the project that holds the ticket) or from a return notice or order
        block in --text. A source this machine writes marks them dropped
        ("carried to <order>"). A ticket must have left its source (returned
        or dropped) unless this machine writes the source. Remote statuses
        are not touched.
  export <id> [--handoff] [--to-pr <n>] [--cached-risk]
        Refresh active tickets' declarations before exporting the writer's
        copy. --cached-risk uses the recorded declarations without a lookup.
        Print the order as a fenced block for an MR description or a slip.
        --handoff makes this copy read-only: the receiver writes from now on.
        --to-pr (GitHub, GitLab) also writes the block into that pull or
        merge request's description, between <!-- ttt-order:start --> and
        <!-- ttt-order:end -->, keeping the rest. Refused from a handed-off
        copy, and over the PR's block of another order or a newer revision.
  import <file|-> | --from-pr <n> [--id <id>] [--force] [--returns | --order]
        Read the block out of any text and become the order's writer.
        Only a block exported with --handoff imports; a copy this machine
        handed off takes only the receiver's later handoff, not its own
        block back or an older one. --force skips both checks.
        A return notice is recorded on your copy instead, even a handed-off
        one, and does not change who writes. When the text holds both, pick
        with --returns or --order. --from-pr reads the order between the
        description's markers.
  reclaim <id>
        Take a handed-off order back when it was returned without an export.
  close <id> --merged <sha> [--version <v>] [--dry-run]
        After the train merged: complete every in-review ticket through the
        configured completion mode, and comment MR, merge commit, version,
        and order id on each. Dropped and returned tickets are untouched.
        With status_source: local too, close completes the tickets at the
        source. One close of an order runs at a time; safe to rerun.

Claiming into an order:
  ttt claim MP-1 MP-2 --order auto [--project <p>]
        The project's open order, or a new one when the last was sealed.
  ttt claim MP-3 --order app/2026-11-11-a

Typical flow:
  coordinator   ttt claim MP-1 --order auto --project app
                ttt order set app/2026-11-11-a MP-1 --mr '!812' --head 1a2b3c4 \\
                    --review "P0/P1=0" --tests "bun test scripts/x = pass"
                ttt order review app/2026-11-11-a MP-1
                ttt order train app/2026-11-11-a --branch agent-train/2026-11-11-a --mr '!900'
                ttt order seal app/2026-11-11-a --gated-head 5d6e7f8
                ttt order export app/2026-11-11-a --handoff --to-pr 900
  integrator    ttt order import --from-pr 900
                ttt order close app/2026-11-11-a --merged 9a8b7c6 --version v1.2.0

A ticket pulled out of the train:
  integrator    ttt order return app/2026-11-11-a MP-2 --reason "waits for MP-9" > notice.md
  coordinator   ttt order carry MP-2 --to auto --project app --text notice.md
A ticket fixed during integration:
  writer        ttt order rework app/2026-11-11-a MP-1 --reason "gate red"
                ttt order set app/2026-11-11-a MP-1 --head 2b3c4d5 --review "P0/P1=0" ...
                ttt order review app/2026-11-11-a MP-1
                ttt order seal app/2026-11-11-a --gated-head 6e7f8a9

The default project is the directory that holds .ttt. The writer's name is
TTT_ACTOR, else <current_user>@<hostname>.`;
