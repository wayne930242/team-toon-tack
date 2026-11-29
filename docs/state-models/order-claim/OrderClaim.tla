---- MODULE OrderClaim ----
\* ttt claim t1 --order <id> next to another session of the same writer that
\* seals that order (scripts/claim.ts claim, lib/order/store.ts
\* checkClaimTarget, addClaimedTickets). claim checks the order, moves the
\* ticket at the source and in cycle.toon, and only then adds it to the order
\* under the project lock, checking again.
EXTENDS Naturals

CONSTANTS
  Sealer,   \* BOOLEAN: another session seals the order while the claim runs
  Fixes,    \* {} today; "O1": add the ticket to the order (under the lock) before the source write
  Mutations \* {} normally; "ok-without-add": claim reports success when the add was refused

VARIABLES
  stage,     \* the order: "open" | "sealed"
  inOrder,   \* t1 is in the order
  remote,    \* t1 at the source: "Todo" | "InProgress"
  pc,        \* the claim: "idle" | "checked" | "pushed" | "added" | "exited"
  outcome    \* what the claim reported: "none" | "ok" | "refused" ; with
             \* touched: whether it had moved t1 at the source by then
  , touched

vars == <<stage, inOrder, remote, pc, outcome, touched>>

Init ==
  /\ stage = "open" /\ inOrder = FALSE /\ remote = "Todo"
  /\ pc = "idle" /\ outcome = "none" /\ touched = FALSE

\* checkClaimTarget: refuse before anything when the order cannot take it.
Check ==
  /\ pc = "idle"
  /\ IF stage = "open"
       THEN /\ pc' = "checked" /\ UNCHANGED outcome
       ELSE /\ pc' = "exited" /\ outcome' = "refused"
  /\ UNCHANGED <<stage, inOrder, remote, touched>>

\* applyClaims: In Progress at the source (and in cycle.toon).
Push ==
  /\ pc = IF "O1" \in Fixes THEN "added" ELSE "checked"
  /\ remote' = "InProgress" /\ touched' = TRUE
  /\ pc' = IF "O1" \in Fixes THEN "exited" ELSE "pushed"
  /\ outcome' = IF "O1" \in Fixes THEN "ok" ELSE outcome
  /\ UNCHANGED <<stage, inOrder>>

\* addClaimedTickets under the project lock: assertAcceptsTickets again.
Add ==
  /\ pc = IF "O1" \in Fixes THEN "checked" ELSE "pushed"
  /\ IF stage = "open"
       THEN /\ inOrder' = TRUE
            /\ pc' = IF "O1" \in Fixes THEN "added" ELSE "exited"
            /\ outcome' = IF "O1" \in Fixes THEN outcome ELSE "ok"
       ELSE /\ pc' = "exited" /\ UNCHANGED inOrder
            /\ outcome' = IF "ok-without-add" \in Mutations THEN "ok" ELSE "refused"
  /\ UNCHANGED <<stage, remote, touched>>

\* The other session: ttt order seal (another ticket is in review).
Seal ==
  /\ Sealer /\ stage = "open"
  /\ stage' = "sealed"
  /\ UNCHANGED <<inOrder, remote, pc, outcome, touched>>

Next == Check \/ Push \/ Add \/ Seal

Spec == Init /\ [][Next]_vars

\* Agreed (docs/work-orders.md: "An explicit claim into an order that cannot
\* take the ticket fails before anything is claimed.")
RefusedClaimTouchesNothing == outcome = "refused" => ~touched

\* Agreed. A claim that reports success put the ticket in the order.
ClaimedIntoOrder == outcome = "ok" => inOrder
====
