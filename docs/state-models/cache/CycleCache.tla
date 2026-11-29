---- MODULE CycleCache ----
\* cycle.toon as a cache of the source: two ttt processes on one machine that
\* share it (two agent sessions under one .ttt), a second machine with its own
\* stale copy, and the sync filter that decides what stays cached
\* (scripts/lib/cycle-cache.ts saveCycleData, claim.ts, sync.ts, lib/status-helpers.ts).
\* Source "forge" is the claim protocol of GitHub and GitLab (lib/adapters/forge/claim.ts):
\* the status is a label, so a claim reads the issue, adds the label and its
\* claimer as an assignee, then reads it again; G1 refuses the claim when the
\* second read shows another new assignee. With SingleAssignee (GitLab Free)
\* the assignee write replaces the assignees (assignee_ids keeps one); G3
\* refuses before writing over another assignee. The model takes the
\* assignee write's read of the assignees and its PUT as one step.
\* Shape "claim-release" is ttt handoff --release (lib/handoff/release.ts):
\* p1 claims t1 and, once it holds, releases it; p2 claims t1 later. H1: the
\* release takes off only the releaser's assignment, reads the issue again,
\* and takes the in-progress label off only when nobody else is assigned.
\*
\* Each process runs one command once. A command reads cycle.toon when it
\* starts and writes the whole file when it ends; between the two it talks to
\* the source, which is where another process can come between.
EXTENDS Naturals, FiniteSets

CONSTANTS
  Shape,         \* which processes run: "claim" | "two-claims" | "claim-sync" | "claim-syncone" | "claim-release"
  Mode,          \* "remote" | "local" (status_source)
  Source,        \* "linear" | "trello" | "forge"
  Second,        \* BOOLEAN: a second machine claims t1 from its own stale cache
  Others,        \* BOOLEAN: someone moves t1 at the source once (to review)
  PreAssigned,   \* BOOLEAN: on a forge, t1 is already assigned to machine 2's user
  SingleAssignee, \* BOOLEAN: on a forge, an issue keeps one assignee, and the claim's write replaces it (GitLab Free)
  Fixes          \* fixes switched on; all of them is the code since fix/audit-2026-11-29 (G1: feat/github-write, G3: feat/gitlab-issues, H1: feat/handoff), {} is main d313895

T == {"t1", "t2"}
\* What each process on machine 1 runs: ttt claim t1, ttt claim t2, a full
\* ttt sync, or ttt sync t1; or ttt claim t1 then ttt handoff t1 --release,
\* and a later ttt claim t1.
Roles ==
  CASE Shape = "claim"         -> [p \in {"p1"} |-> "claim1"]
    [] Shape = "two-claims"    -> [p \in {"p1", "p2"} |-> IF p = "p1" THEN "claim1" ELSE "claim2"]
    [] Shape = "claim-sync"    -> [p \in {"p1", "p2"} |-> IF p = "p1" THEN "claim1" ELSE "sync"]
    [] Shape = "claim-syncone" -> [p \in {"p1", "p2"} |-> IF p = "p1" THEN "claim1" ELSE "syncone"]
    [] Shape = "claim-release" -> [p \in {"p1", "p2"} |-> IF p = "p1" THEN "claimrel" ELSE "claim1"]
P == DOMAIN Roles
\* Everyone who may claim: machine 1's processes and machine 2
Claimers == P \cup {"m2"}
\* The claim protocol applies: a forge, and the source is written
Forge == Source = "forge" /\ Mode = "remote"
Statuses == {"Todo", "InProgress", "Review", "Done"}
Locals == {"absent", "pending", "in-progress", "in-review"}
\* Default filter: status_transitions.todo + in_progress (getSyncStatuses)
InFilter(r) == r \in {"Todo", "InProgress"}

MapRemote(r) ==
  CASE r = "Todo" -> "pending"
    [] r = "InProgress" -> "in-progress"
    [] r = "Review" -> "in-review"
    [] r = "Done" -> "absent"

\* resolveLocalStatus for a ticket the filter returned
Resolve(existing, r) ==
  LET rl == MapRemote(r) IN
  IF existing = "absent" THEN rl
  ELSE IF rl = "in-review" THEN rl
  ELSE IF rl = "in-progress" /\ existing = "pending" THEN rl
  ELSE IF existing = "in-review" THEN rl
  ELSE existing

\* What a full sync stores for one ticket. Today a ticket outside the filter
\* is dropped with its local fields (sync.ts:568-593, finalTasks = tasks).
\* C3: an open ticket that holds local work stays, refreshed from the source.
Pulled(existing, r) ==
  IF InFilter(r) THEN Resolve(existing, r)
  ELSE IF "C3" \in Fixes /\ existing \in {"in-progress", "in-review"} /\ r # "Done"
    THEN MapRemote(r)
  ELSE "absent"

VARIABLES
  cache,      \* cycle.toon on machine 1
  remote,     \* status at the source
  pc,         \* per process: "idle" | "read" | "checked" | "fetched" | "done"
  snap,       \* per process: cycle.toon as it read it
  fetched,    \* per process: the source as sync fetched it
  chk,        \* per process: the ticket's source status as claim's check read it
  cache2,     \* machine 2's cycle.toon entry for t1
  holders,    \* per ticket: agents whose claim of it exited 0
  lost,       \* a write put back a stale copy of a ticket another command changed
  droppedWork, \* a sync dropped a ticket in progress or in review here, still open at the source
  deletedOnFailure, \* a failed lookup removed a ticket from cycle.toon
  moved,      \* the other actor has moved t1
  asg,        \* per ticket: its assignees at the source (forge)
  a0,         \* per claimer: the assignees its first read saw (forge)
  pc2,        \* machine 2's claim on a forge: "idle" | "checked" | "wrote" | "done"
  chk2        \* t1's source status as machine 2's first read saw it

vars == <<cache, remote, pc, snap, fetched, chk, cache2, holders, lost, droppedWork, deletedOnFailure, moved, asg, a0, pc2, chk2>>
forgeVars == <<asg, a0, pc2, chk2>>

TypeOK ==
  /\ cache \in [T -> Locals]
  /\ remote \in [T -> Statuses]
  /\ pc \in [P -> {"idle", "read", "checked", "wrote", "fetched", "held", "done"}]
  /\ holders \in [T -> SUBSET (P \cup {"m2"})]
  /\ lost \in BOOLEAN /\ droppedWork \in BOOLEAN /\ deletedOnFailure \in BOOLEAN
  /\ asg \in [T -> SUBSET Claimers]
  /\ a0 \in [Claimers -> SUBSET Claimers]
  /\ pc2 \in {"idle", "checked", "wrote", "done"}

Init ==
  /\ cache = [t \in T |-> "pending"]
  /\ remote = [t \in T |-> "Todo"]
  /\ pc = [p \in P |-> "idle"]
  /\ snap = [p \in P |-> [t \in T |-> "pending"]]
  /\ fetched = [p \in P |-> [t \in T |-> "Todo"]]
  /\ chk = [p \in P |-> "Todo"]
  /\ cache2 = "pending"
  /\ holders = [t \in T |-> {}]
  /\ lost = FALSE
  /\ droppedWork = FALSE
  /\ deletedOnFailure = FALSE
  /\ moved = FALSE
  /\ asg = [t \in T |-> IF PreAssigned /\ t = "t1" THEN {"m2"} ELSE {}]
  /\ a0 = [c \in Claimers |-> {}]
  /\ pc2 = "idle"
  /\ chk2 = "Todo"

ClaimTicket(p) == IF Roles[p] \in {"claim1", "claimrel"} THEN "t1" ELSE "t2"
Claims == {"claim1", "claim2", "claimrel"}

\* Every command starts by loading cycle.toon.
Start(p) ==
  /\ pc[p] = "idle"
  /\ pc' = [pc EXCEPT ![p] = "read"]
  /\ snap' = [snap EXCEPT ![p] = cache]
  /\ UNCHANGED <<cache, remote, fetched, chk, cache2, holders, lost, droppedWork, deletedOnFailure, moved, forgeVars>>

\* What this process writes back is built on what it read (today) or, with
\* C1, on cycle.toon as it is when the write takes a lock and re-reads it.
Base(p) == IF "C1" \in Fixes THEN cache ELSE snap[p]

\* ttt claim, first request: read the ticket at the source (C2 only; today
\* claim asks for the workflow states, which says nothing about the ticket).
ClaimCheck(p) ==
  LET t == ClaimTicket(p) IN
  /\ Roles[p] \in Claims /\ pc[p] = "read"
  /\ pc' = [pc EXCEPT ![p] = "checked"]
  /\ chk' = [chk EXCEPT ![p] = remote[t]]
  /\ a0' = [a0 EXCEPT ![p] = asg[t]]
  /\ UNCHANGED <<cache, remote, snap, fetched, cache2, holders, lost, droppedWork, deletedOnFailure, moved, asg, pc2, chk2>>

\* The assignees after claimer c's assignee write: c added to them, or on a
\* single-assignee forge c alone.
Assigned(c, t) == IF SingleAssignee THEN {c} ELSE asg[t] \cup {c}

\* G3: on a single-assignee forge, the claim refuses before it would write
\* over another assignee (read at the assignee write).
OverOther(c, t) == SingleAssignee /\ "G3" \in Fixes /\ asg[t] \ {c} # {}

\* ttt claim, then: push In Progress (remote mode) and write cycle.toon.
\* C2: refuse a ticket the check saw In Progress already. On a forge the
\* push adds the label and the claimer; ClaimVerify decides the claim.
ClaimWrite(p) ==
  LET t == ClaimTicket(p)
      refuse == \/ snap[p][t] # "pending"
                \/ "C2" \in Fixes /\ Mode = "remote" /\ chk[p] = "InProgress"
                \/ Forge /\ OverOther(p, t)
      new == [Base(p) EXCEPT ![t] = "in-progress"]
      correct == [cache EXCEPT ![t] = "in-progress"]
  IN /\ Roles[p] \in Claims /\ pc[p] = "checked"
     /\ IF refuse
          THEN /\ pc' = [pc EXCEPT ![p] = "done"]
               /\ UNCHANGED <<cache, remote, holders, lost, asg>>
          ELSE IF Forge
          THEN /\ pc' = [pc EXCEPT ![p] = "wrote"]
               /\ remote' = [remote EXCEPT ![t] = "InProgress"]
               /\ asg' = [asg EXCEPT ![t] = Assigned(p, t)]
               /\ UNCHANGED <<cache, holders, lost>>
          ELSE /\ pc' = [pc EXCEPT ![p] = "done"]
               /\ cache' = new
               /\ remote' = IF Mode = "remote" THEN [remote EXCEPT ![t] = "InProgress"] ELSE remote
               /\ holders' = [holders EXCEPT ![t] = @ \cup {p}]
               /\ lost' = (lost \/ new # correct)
               /\ UNCHANGED asg
  /\ UNCHANGED <<snap, fetched, cache2, chk, droppedWork, deletedOnFailure, moved, a0, pc2, chk2>>

\* Whether a forge claim's second read lets it hold: G1 refuses it when an
\* assignee appeared that neither the first read saw nor is the claimer.
\* A claimer assigned before its first read adds nothing and is no newcomer
\* to the other: G1 cannot see that claim (PreAssigned).
Holds(c, t) == "G1" \notin Fixes \/ asg[t] \subseteq (a0[c] \cup {c})

\* A contested claim takes back only an assignment it added.
Withdraw(c, t) == IF c \in a0[c] THEN asg[t] ELSE asg[t] \ {c}

\* ttt claim on a forge, last: read the issue again; hold the claim and
\* write cycle.toon, or take the claimer's assignment back (contested).
ClaimVerify(p) ==
  LET t == ClaimTicket(p)
      new == [Base(p) EXCEPT ![t] = "in-progress"]
      correct == [cache EXCEPT ![t] = "in-progress"]
  IN /\ pc[p] = "wrote"
     /\ pc' = [pc EXCEPT ![p] = IF Roles[p] = "claimrel" /\ Holds(p, t) THEN "held" ELSE "done"]
     /\ IF Holds(p, t)
          THEN /\ cache' = new
               /\ holders' = [holders EXCEPT ![t] = @ \cup {p}]
               /\ lost' = (lost \/ new # correct)
               /\ UNCHANGED asg
          ELSE /\ asg' = [asg EXCEPT ![t] = Withdraw(p, t)]
               /\ UNCHANGED <<cache, holders, lost>>
  /\ UNCHANGED <<remote, snap, fetched, cache2, chk, droppedWork, deletedOnFailure, moved, a0, pc2, chk2>>

\* ttt handoff t1 --release by the claim's holder: it no longer holds the
\* claim. H1 takes off only its own assignment and, read again, the label
\* only when nobody else is assigned; without H1 every assignee and the
\* label go.
Release(p) ==
  LET t == ClaimTicket(p)
      left == IF "H1" \in Fixes THEN asg[t] \ {p} ELSE {}
      new == [Base(p) EXCEPT ![t] = "pending"]
      correct == [cache EXCEPT ![t] = "pending"]
  IN /\ pc[p] = "held"
     /\ pc' = [pc EXCEPT ![p] = "done"]
     /\ asg' = [asg EXCEPT ![t] = left]
     /\ remote' = IF left = {} THEN [remote EXCEPT ![t] = "Todo"] ELSE remote
     /\ holders' = [holders EXCEPT ![t] = @ \ {p}]
     /\ cache' = new
     /\ lost' = (lost \/ new # correct)
  /\ UNCHANGED <<snap, fetched, cache2, chk, droppedWork, deletedOnFailure, moved, a0, pc2, chk2>>

\* ttt sync: fetch the filtered tickets from the source ...
SyncFetch(p) ==
  /\ Roles[p] = "sync" /\ pc[p] = "read"
  /\ pc' = [pc EXCEPT ![p] = "fetched"]
  /\ fetched' = [fetched EXCEPT ![p] = remote]
  /\ UNCHANGED <<cache, remote, snap, chk, cache2, holders, lost, droppedWork, deletedOnFailure, moved, forgeVars>>

\* ... and write the whole cycle.toon back.
SyncWrite(p) ==
  LET base == Base(p)
      new == [t \in T |-> Pulled(base[t], fetched[p][t])]
      correct == [t \in T |-> Pulled(cache[t], fetched[p][t])]
  IN /\ Roles[p] = "sync" /\ pc[p] = "fetched"
     /\ pc' = [pc EXCEPT ![p] = "done"]
     /\ cache' = new
     /\ lost' = (lost \/ new # correct)
     /\ droppedWork' = (droppedWork \/ \E t \in T :
            base[t] \in {"in-progress", "in-review"} /\ new[t] = "absent"
              /\ fetched[p][t] # "Done")
  /\ UNCHANGED <<remote, snap, fetched, cache2, chk, holders, deletedOnFailure, moved, forgeVars>>

\* ttt sync t1 whose lookup fails (network, search miss). Trello treats the
\* miss as "no such card" and writes cycle.toon without it (sync.ts:749-753,
\* 880-891); Linear exits 1 "not found" and writes nothing. C4: Trello too.
SyncOneFails(p) ==
  /\ Roles[p] = "syncone" /\ pc[p] = "read"
  /\ pc' = [pc EXCEPT ![p] = "done"]
  /\ IF Source = "trello" /\ "C4" \notin Fixes
       THEN LET new == [Base(p) EXCEPT !["t1"] = "absent"] IN
            /\ cache' = new
            /\ deletedOnFailure' = (cache["t1"] # "absent")
            /\ lost' = (lost \/ new # [cache EXCEPT !["t1"] = "absent"])
       ELSE UNCHANGED <<cache, deletedOnFailure, lost>>
  /\ UNCHANGED <<remote, snap, fetched, cache2, chk, holders, droppedWork, moved, forgeVars>>

\* Machine 2 claims t1 from its cycle.toon, which still shows it to do.
SecondClaim ==
  LET refuse == "C2" \in Fixes /\ Mode = "remote" /\ remote["t1"] = "InProgress"
  IN /\ Second /\ ~Forge /\ cache2 = "pending"
     /\ cache2' = IF refuse THEN cache2 ELSE "in-progress"
     /\ remote' = IF refuse \/ Mode = "local" THEN remote ELSE [remote EXCEPT !["t1"] = "InProgress"]
     /\ holders' = IF refuse THEN holders ELSE [holders EXCEPT !["t1"] = @ \cup {"m2"}]
  /\ UNCHANGED <<cache, pc, snap, fetched, chk, lost, droppedWork, deletedOnFailure, moved, forgeVars>>

\* On a forge machine 2 runs the same claim protocol, step by step: read ...
SecondCheck ==
  /\ Second /\ Forge /\ pc2 = "idle"
  /\ pc2' = "checked"
  /\ chk2' = remote["t1"]
  /\ a0' = [a0 EXCEPT !["m2"] = asg["t1"]]
  /\ UNCHANGED <<cache, remote, pc, snap, fetched, chk, cache2, holders, lost, droppedWork, deletedOnFailure, moved, asg>>

\* ... add the label and itself (C2 refuses what the read saw In Progress,
\* G3 an issue assigned to someone else on a single-assignee forge) ...
SecondWrite ==
  LET refuse == \/ "C2" \in Fixes /\ chk2 = "InProgress"
                \/ OverOther("m2", "t1")
  IN /\ pc2 = "checked"
     /\ pc2' = IF refuse THEN "done" ELSE "wrote"
     /\ remote' = IF refuse THEN remote ELSE [remote EXCEPT !["t1"] = "InProgress"]
     /\ asg' = IF refuse THEN asg ELSE [asg EXCEPT !["t1"] = Assigned("m2", "t1")]
  /\ UNCHANGED <<cache, pc, snap, fetched, chk, cache2, holders, lost, droppedWork, deletedOnFailure, moved, a0, chk2>>

\* ... and read it again.
SecondVerify ==
  /\ pc2 = "wrote"
  /\ pc2' = "done"
  /\ IF Holds("m2", "t1")
       THEN /\ cache2' = "in-progress"
            /\ holders' = [holders EXCEPT !["t1"] = @ \cup {"m2"}]
            /\ UNCHANGED asg
       ELSE /\ asg' = [asg EXCEPT !["t1"] = Withdraw("m2", "t1")]
            /\ UNCHANGED <<cache2, holders>>
  /\ UNCHANGED <<cache, remote, pc, snap, fetched, chk, lost, droppedWork, deletedOnFailure, moved, a0, chk2>>

\* Someone sends t1 to review at the source (e.g. ttt order review elsewhere).
OthersReview ==
  /\ Others /\ ~moved /\ remote["t1"] = "InProgress"
  /\ remote' = [remote EXCEPT !["t1"] = "Review"]
  /\ moved' = TRUE
  /\ UNCHANGED <<cache, pc, snap, fetched, chk, cache2, holders, lost, droppedWork, deletedOnFailure, forgeVars>>

AllDone == /\ \A p \in P : pc[p] = "done"
           /\ UNCHANGED vars

Next ==
  \/ \E p \in P : Start(p) \/ ClaimCheck(p) \/ ClaimWrite(p) \/ ClaimVerify(p) \/ Release(p) \/ SyncFetch(p) \/ SyncWrite(p) \/ SyncOneFails(p)
  \/ SecondClaim \/ SecondCheck \/ SecondWrite \/ SecondVerify
  \/ OthersReview
  \/ AllDone

Spec == Init /\ [][Next]_vars

\* Agreed. A local status a command wrote stays in cycle.toon until a later
\* command changes that ticket: no write puts back a stale copy.
NoLostLocalChange == ~lost

\* Agreed 2026-11-29 (C2 narrows the window; fixed-second-machine still breaks it on Linear
\* and Trello; on a forge, G1 closes it: forge-second-machine holds, and on a single-assignee
\* forge G3 with it: forge-single-assignee holds; a release takes off only its own part, H1:
\* forge-handoff-release holds). Two agents never both hold a successful
\* claim of one ticket.
ExclusiveClaim == \A t \in T : Cardinality(holders[t]) <= 1

\* Agreed 2026-11-29 (C3). A full sync does not drop a ticket that is in progress or in
\* review here while it is still open at the source.
SyncKeepsLocalWork == ~droppedWork

\* Agreed (the Linear path refuses). A lookup that fails removes nothing from cycle.toon.
LookupFailureKeepsCache == ~deletedOnFailure
====
