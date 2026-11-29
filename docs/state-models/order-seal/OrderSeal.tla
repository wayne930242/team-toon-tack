---- MODULE OrderSeal ----
\* One writable work order from claim to close, with its tickets' recorded
\* heads, reviews, and the gated head (lib/order/model.ts addTickets,
\* setTicket, markInReview, sealOrder, dropTicket, returnTickets,
\* reworkTicket, recordMerge, markTicketDone, closeIfComplete). Source
\* status changes are left out: OrderClose models them.
\*
\* code[t] is the ticket branch's real head; head[t] is what the order
\* records; the train merges what the gate checked at seal.
EXTENDS Naturals

CONSTANTS
  T,          \* tickets, e.g. {"t1", "t2"}
  Pushes,     \* BOOLEAN: a worker can push a fix commit after the review
  Fixes,      \* {} today; "S1" set --head/--review on a sealed order reopens it;
              \* "S2" drop/return on a sealed order reopens it; "S3" seal refuses a ticket
              \* whose review is missing or stale; "S4" a merged order refuses set and drop
  Mutations   \* {} normally; "rework-keeps-seal": rework leaves a sealed order sealed

None == "none"
Heads == {"h0", "h1"}
States == {"none", "in-progress", "in-review", "dropped", "returned", "done"}
Unsealed == [t \in T |-> None]

VARIABLES
  state,       \* each ticket's state in the order ("none": not in it)
  code,        \* the ticket branch's head
  head,        \* the head the order records (None before set --head)
  reviewHead,  \* the head the review verdict was recorded on (None: no review)
  stage,
  gated,       \* per ticket at seal: the head the gate checked, or "out"; all None when not sealed
  merged       \* per ticket: the head the merge carried, or "out"; all None before close --merged

vars == <<state, code, head, reviewHead, stage, gated, merged>>

TypeOK ==
  /\ state \in [T -> States]
  /\ code \in [T -> Heads]
  /\ head \in [T -> Heads \cup {None}]
  /\ reviewHead \in [T -> Heads \cup {None}]
  /\ stage \in {"open", "sealed", "merged", "closed"}

Init ==
  /\ state = [t \in T |-> "none"]
  /\ code = [t \in T |-> "h0"]
  /\ head = [t \in T |-> None]
  /\ reviewHead = [t \in T |-> None]
  /\ stage = "open"
  /\ gated = Unsealed
  /\ merged = Unsealed

Writable == stage # "closed"
\* S4: once the merge is recorded, the tickets' records are fixed; a ticket
\* that was not in the merge still leaves with return.
Settable == Writable /\ ~("S4" \in Fixes /\ stage = "merged")
Reopen ==
  /\ stage' = IF stage = "sealed" THEN "open" ELSE stage
  /\ gated' = IF stage = "sealed" THEN Unsealed ELSE gated

\* ttt claim --order: open orders only; a dropped or returned ticket comes back.
Claim(t) ==
  /\ stage = "open" /\ state[t] \in {"none", "dropped", "returned"}
  /\ state' = [state EXCEPT ![t] = "in-progress"]
  /\ UNCHANGED <<code, head, reviewHead, stage, gated, merged>>

\* A worker pushes a fix commit to the ticket branch.
Push(t) ==
  /\ Pushes /\ code[t] = "h0" /\ state[t] \in {"in-progress", "in-review"}
  /\ code' = [code EXCEPT ![t] = "h1"]
  /\ UNCHANGED <<state, head, reviewHead, stage, gated, merged>>

\* ttt order set <t> --head: any stage but closed (setTicket checks only
\* assertWritable). S1: on a sealed order it reopens the order.
SetHead(t) ==
  /\ Settable /\ state[t] \in {"in-progress", "in-review"} /\ head[t] # code[t]
  /\ head' = [head EXCEPT ![t] = code[t]]
  /\ IF "S1" \in Fixes THEN Reopen ELSE UNCHANGED <<stage, gated>>
  /\ UNCHANGED <<state, code, reviewHead, merged>>

\* ttt order set <t> --review: binds the verdict to the recorded head.
SetReview(t) ==
  /\ Settable /\ state[t] \in {"in-progress", "in-review"}
  /\ head[t] # None /\ reviewHead[t] # head[t]
  /\ reviewHead' = [reviewHead EXCEPT ![t] = head[t]]
  /\ IF "S1" \in Fixes THEN Reopen ELSE UNCHANGED <<stage, gated>>
  /\ UNCHANGED <<state, code, head, merged>>

\* ttt order review <t>
Review(t) ==
  /\ Writable /\ stage # "merged" /\ state[t] = "in-progress"
  /\ state' = [state EXCEPT ![t] = "in-review"]
  /\ UNCHANGED <<code, head, reviewHead, stage, gated, merged>>

Stale(t) == reviewHead[t] # head[t]

\* ttt order seal --gated-head: nothing in progress, something in review.
\* Today a stale review only prints a warning (order.ts cmdSeal). S3: refuse.
Seal ==
  /\ stage \in {"open", "sealed"}
  /\ \A t \in T : state[t] # "in-progress"
  /\ \E t \in T : state[t] = "in-review"
  /\ "S3" \in Fixes => \A t \in T : state[t] = "in-review" => ~Stale(t)
  /\ stage' = "sealed"
  /\ gated' = [t \in T |-> IF state[t] = "in-review" THEN head[t] ELSE "out"]
  /\ UNCHANGED <<state, code, head, reviewHead, merged>>

\* ttt order drop / return: any stage but closed; the seal stays. S2: reopen.
Drop(t) ==
  /\ Settable /\ state[t] \in {"in-progress", "in-review"}
  /\ state' = [state EXCEPT ![t] = "dropped"]
  /\ IF "S2" \in Fixes THEN Reopen ELSE UNCHANGED <<stage, gated>>
  /\ UNCHANGED <<code, head, reviewHead, merged>>

Return(t) ==
  /\ Writable /\ state[t] \in {"in-progress", "in-review"}
  /\ state' = [state EXCEPT ![t] = "returned"]
  /\ IF "S2" \in Fixes THEN Reopen ELSE UNCHANGED <<stage, gated>>
  /\ UNCHANGED <<code, head, reviewHead, merged>>

\* ttt order rework: an in-review ticket goes back to work; a sealed order reopens.
Rework(t) ==
  /\ stage \in {"open", "sealed"} /\ state[t] = "in-review"
  /\ state' = [state EXCEPT ![t] = "in-progress"]
  /\ IF "rework-keeps-seal" \in Mutations THEN UNCHANGED <<stage, gated>> ELSE Reopen
  /\ UNCHANGED <<code, head, reviewHead, merged>>

\* ttt order close --merged: the train merged what the gate checked.
Merge ==
  /\ stage = "sealed"
  /\ stage' = "merged"
  /\ merged' = gated
  /\ UNCHANGED <<state, code, head, reviewHead, gated>>

\* close completes each in-review ticket at the source, then marks it done.
CloseTicket(t) ==
  /\ stage = "merged" /\ state[t] = "in-review"
  /\ state' = [state EXCEPT ![t] = "done"]
  /\ UNCHANGED <<code, head, reviewHead, stage, gated, merged>>

Finish ==
  /\ stage = "merged" /\ \A t \in T : state[t] \notin {"in-progress", "in-review"}
  /\ stage' = "closed"
  /\ UNCHANGED <<state, code, head, reviewHead, gated, merged>>

Next ==
  \/ \E t \in T : Claim(t)
  \/ \E t \in T : Push(t)
  \/ \E t \in T : SetHead(t)
  \/ \E t \in T : SetReview(t)
  \/ \E t \in T : Review(t)
  \/ Seal
  \/ \E t \in T : Drop(t)
  \/ \E t \in T : Return(t)
  \/ \E t \in T : Rework(t)
  \/ Merge
  \/ \E t \in T : CloseTicket(t)
  \/ Finish

Spec == Init /\ [][Next]_vars

\* Agreed (docs: seal "requires every ticket to be in review, dropped, or
\* returned"). A sealed order holds no ticket in progress.
SealedBatchReviewed == stage = "sealed" => \A t \in T : state[t] # "in-progress"

\* Agreed 2026-11-29 (S1). While sealed, every ticket in review still has the head the gate checked.
SealMatchesHeads ==
  stage = "sealed" => \A t \in T : state[t] = "in-review" => gated[t] = head[t]

\* Agreed 2026-11-29 (S2). While sealed, the gate checked exactly the tickets in review.
SealMatchesBatch ==
  stage = "sealed" => \A t \in T : (gated[t] # "out") = (state[t] = "in-review")

\* Agreed 2026-11-29 (S3: seal refuses, where main warned). From the seal on, every ticket in review or
\* done was reviewed on the head the order records.
ReviewFreshAfterSeal ==
  stage \in {"sealed", "merged", "closed"} =>
    \A t \in T : state[t] \in {"in-review", "done"} => ~Stale(t)

\* Agreed 2026-11-29 (S4). A ticket closed by the order is Done for the head the merge
\* carried, and the merge carried code only of tickets it closes (or that
\* the writer returned as not in the merge, as docs/work-orders.md has it).
MergeMatchesTickets ==
  stage \in {"merged", "closed"} =>
    \A t \in T :
      /\ state[t] = "done" => merged[t] = head[t]
      /\ merged[t] # "out" => state[t] \in {"in-review", "done", "returned"}
====
