---- MODULE OrderTransfer ----
\* Who may write a work order: two machines' copies of one order and the
\* blocks exported between them (scripts/order.ts cmdExport/cmdImport/
\* cmdReclaim, lib/order/model.ts handOff/reclaim/adoptImported,
\* lib/order/store.ts saveImported), and, with PrBody, the one block a pull
\* or merge request description holds (scripts/order/pr.ts export --to-pr,
\* import --from-pr, lib/order/pr-store.ts). A write stands for any order change
\* (set, review, seal, drop, return, close); each carries its own id so a
\* lost one can be named.
EXTENDS Naturals, FiniteSets

CONSTANTS
  PlainImport,   \* BOOLEAN: a block exported without --handoff can be imported (today: yes, with a warning)
  SelfImport,    \* BOOLEAN: a machine imports a block it exported itself (e.g. from the MR description)
  Reclaims,      \* BOOLEAN: reclaim is used
  Force,         \* BOOLEAN: import --force is used
  PrBody,        \* BOOLEAN: every transfer goes through one PR description, which holds
                 \* one block: export --to-pr replaces it, import --from-pr reads it
  MaxWrites,     \* writes in a run
  MaxExports,    \* exports in a run
  Fixes,         \* {} today; "W1": import refuses a block that was not handed off (unless --force);
                 \* "W2": a handed-off copy is replaced only by a strictly newer block;
                 \* "P1": export --to-pr refuses from a copy that is not writable, and
                 \* over a PR block newer than the copy
  Mutations      \* {} normally; wrong code to show a rule is checked:
                 \* "import-ignores-handoff", "import-ignores-rev"

Copies == {"A", "B"}   \* A: the coordinator's box, B: the integrator's machine

VARIABLES
  present,    \* the copy exists on that machine
  handedOff,  \* the copy is read-only (handed_off set)
  rev,        \* its revision
  content,    \* the writes it holds
  blocks,     \* exported blocks, still around in MR descriptions and notes
  nextWrite,  \* id of the next write
  exports,    \* exports made
  lostWrite,  \* an import replaced a copy and dropped writes it held
  pr          \* the block in the PR description, or NoBlock

vars == <<present, handedOff, rev, content, blocks, nextWrite, exports, lostWrite, pr>>

NoBlock == [from |-> "none", rev |-> 0, handedOff |-> FALSE, content |-> {}]

Writable(c) == present[c] /\ ~handedOff[c]

TypeOK ==
  /\ present \in [Copies -> BOOLEAN]
  /\ handedOff \in [Copies -> BOOLEAN]
  /\ rev \in [Copies -> Nat]
  /\ content \in [Copies -> SUBSET (1..MaxWrites)]
  /\ lostWrite \in BOOLEAN

Init ==
  /\ present = [c \in Copies |-> c = "A"]
  /\ handedOff = [c \in Copies |-> FALSE]
  /\ rev = [c \in Copies |-> 0]
  /\ content = [c \in Copies |-> {}]
  /\ blocks = {}
  /\ nextWrite = 1
  /\ exports = 0
  /\ lostWrite = FALSE
  /\ pr = NoBlock

\* Any change to the order on a writable copy (updateOrder: rev + 1).
Write(c) ==
  /\ Writable(c) /\ nextWrite <= MaxWrites
  /\ content' = [content EXCEPT ![c] = @ \cup {nextWrite}]
  /\ rev' = [rev EXCEPT ![c] = @ + 1]
  /\ nextWrite' = nextWrite + 1
  /\ UNCHANGED <<present, handedOff, blocks, exports, lostWrite, pr>>

\* ttt order export --handoff: this copy turns read-only; the block says so.
ExportHandoff(c) ==
  /\ ~PrBody /\ Writable(c) /\ exports < MaxExports
  /\ handedOff' = [handedOff EXCEPT ![c] = TRUE]
  /\ rev' = [rev EXCEPT ![c] = @ + 1]
  /\ blocks' = blocks \cup {[from |-> c, rev |-> rev[c] + 1, handedOff |-> TRUE, content |-> content[c]]}
  /\ exports' = exports + 1
  /\ UNCHANGED <<present, content, nextWrite, lostWrite, pr>>

\* ttt order export: a copy of the order for an MR description; this copy stays as it is.
ExportPlain(c) ==
  /\ ~PrBody /\ PlainImport /\ present[c] /\ exports < MaxExports
  /\ blocks' = blocks \cup {[from |-> c, rev |-> rev[c], handedOff |-> handedOff[c], content |-> content[c]]}
  /\ exports' = exports + 1
  /\ UNCHANGED <<present, handedOff, rev, content, nextWrite, lostWrite, pr>>

\* adoptImported without --force: a local copy is replaced only when it was
\* handed off and the block is not older; the imported copy is writable here.
\* Any block may come in, the sender's own included (an MR description).
\* W1: a block that was not handed off is refused. W2: a block no newer than
\* the handed-off copy (its own handoff export) is refused.
ImportAllowed(c, b) ==
  /\ (SelfImport \/ b.from # c)
  /\ ("W1" \in Fixes => b.handedOff)
  /\ present[c] => /\ (handedOff[c] \/ "import-ignores-handoff" \in Mutations)
                   /\ (IF "W2" \in Fixes THEN b.rev > rev[c] ELSE b.rev >= rev[c])
                      \/ "import-ignores-rev" \in Mutations

Adopt(c, b) ==
  /\ present' = [present EXCEPT ![c] = TRUE]
  /\ handedOff' = [handedOff EXCEPT ![c] = FALSE]
  /\ rev' = [rev EXCEPT ![c] = IF present[c] /\ rev[c] > b.rev THEN rev[c] + 1 ELSE b.rev + 1]
  /\ content' = [content EXCEPT ![c] = b.content]
  /\ lostWrite' = (lostWrite \/ (present[c] /\ ~(content[c] \subseteq b.content)))
  /\ UNCHANGED <<blocks, nextWrite, exports, pr>>

Import(c, b) ==
  /\ b \in blocks
  /\ ImportAllowed(c, b)
  /\ Adopt(c, b)

\* ttt order import --force: replaces whatever copy is here.
ImportForced(c, b) ==
  /\ Force /\ b \in blocks /\ (SelfImport \/ b.from # c)
  /\ ~ImportAllowed(c, b)
  /\ Adopt(c, b)

\* The set of blocks changes as the run goes, so TLC cannot split a choice of
\* one into named steps; these name them.
ImportBlock(c) == \E b \in blocks : Import(c, b)
ImportBlockForced(c) == \E b \in blocks : ImportForced(c, b)

\* export --to-pr: P1 refuses from a copy that is not writable, and over a
\* PR block newer than the copy. Without P1 any copy here may replace it.
PrExportAllowed(c) ==
  /\ present[c] /\ exports < MaxExports
  /\ ("P1" \in Fixes => Writable(c) /\ pr.rev <= rev[c])

\* export --handoff --to-pr: handOff needs a writable copy (today's rule).
PrExportHandoff(c) ==
  /\ PrBody /\ Writable(c) /\ PrExportAllowed(c)
  /\ handedOff' = [handedOff EXCEPT ![c] = TRUE]
  /\ rev' = [rev EXCEPT ![c] = @ + 1]
  /\ pr' = [from |-> c, rev |-> rev[c] + 1, handedOff |-> TRUE, content |-> content[c]]
  /\ exports' = exports + 1
  /\ UNCHANGED <<present, content, blocks, nextWrite, lostWrite>>

\* export --to-pr: the copy as it is; a handed-off copy's block says so.
PrExportPlain(c) ==
  /\ PrBody /\ PlainImport /\ PrExportAllowed(c)
  /\ pr' = [from |-> c, rev |-> rev[c], handedOff |-> handedOff[c], content |-> content[c]]
  /\ exports' = exports + 1
  /\ UNCHANGED <<present, handedOff, rev, content, blocks, nextWrite, lostWrite>>

\* import --from-pr: the same checks as any import (W1, W2).
PrImport(c) ==
  /\ PrBody /\ pr # NoBlock /\ ImportAllowed(c, pr)
  /\ Adopt(c, pr)

PrImportForced(c) ==
  /\ PrBody /\ Force /\ pr # NoBlock /\ (SelfImport \/ pr.from # c)
  /\ ~ImportAllowed(c, pr)
  /\ Adopt(c, pr)

\* ttt order reclaim: a handed-off copy turns writable again.
Reclaim(c) ==
  /\ Reclaims /\ present[c] /\ handedOff[c]
  /\ handedOff' = [handedOff EXCEPT ![c] = FALSE]
  /\ rev' = [rev EXCEPT ![c] = @ + 1]
  /\ UNCHANGED <<present, content, blocks, nextWrite, exports, lostWrite, pr>>

Next ==
  \/ \E c \in Copies : Write(c)
  \/ \E c \in Copies : ExportHandoff(c)
  \/ \E c \in Copies : ExportPlain(c)
  \/ \E c \in Copies : Reclaim(c)
  \/ \E c \in Copies : ImportBlock(c)
  \/ \E c \in Copies : ImportBlockForced(c)
  \/ \E c \in Copies : PrExportHandoff(c)
  \/ \E c \in Copies : PrExportPlain(c)
  \/ \E c \in Copies : PrImport(c)
  \/ \E c \in Copies : PrImportForced(c)

Spec == Init /\ [][Next]_vars

\* Agreed (docs/work-orders.md: "Only one side writes the order at a time.")
SingleWriter == Cardinality({c \in Copies : Writable(c)}) <= 1

\* Agreed (docs: "Importing an order never overwrites a writable local copy
\* without --force and never accepts an older revision"). An import never
\* drops a write the replaced copy held.
NoLostWrite == ~lostWrite

\* Agreed (docs/work-orders.md: "the receiver runs import --from-pr"). Once
\* every copy is read-only, the PR holds a block some machine may import:
\* a handoff written to the PR is never replaced by one nobody can take.
TakeoverPossible ==
  (PrBody /\ \A c \in Copies : ~Writable(c))
    => (pr # NoBlock /\ \E c \in Copies : ImportAllowed(c, pr))

Bounded == \A c \in Copies : rev[c] <= 8
====
