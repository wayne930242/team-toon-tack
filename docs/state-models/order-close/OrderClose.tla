---- MODULE OrderClose ----
\* ttt order close --merged on the order's writer: record the merge, then
\* for each ticket in review read it at the source, complete it, comment
\* once (marker), mark it done in the order, and close the order when no
\* ticket is left (scripts/order.ts cmdClose, lib/order/close.ts closeTicket,
\* lib/order/model.ts recordMerge, markTicketDone, closeIfComplete).
\*
\* A run can die between any two steps and be run again; two runs can
\* overlap (a second terminal, a retrying agent); someone can move a ticket
\* at the source before it is closed; someone (the coordinator) can run
\* `ttt done` on a ticket the order still holds (scripts/done-job.ts).
EXTENDS Naturals, Sequences

CONSTANTS
  Runs,          \* close runs that may overlap, e.g. {"r1"} or {"r1", "r2"}
  T2Returned,    \* BOOLEAN: t2 was returned before the merge (t1 is in review)
  LocalMode,     \* BOOLEAN: status_source local
  Strict,        \* BOOLEAN: completion_mode stops at testing (strict_review)
  Failures,      \* BOOLEAN: a status write or the comment can fail
  Crashes,       \* BOOLEAN: a run can die between steps
  Others,        \* BOOLEAN: someone moves t1 back to In Progress once
  DoneCmd,       \* BOOLEAN: someone runs `ttt done t1` outside the close
  Fixes,         \* {} today; "K1": close holds a process lock for the order;
                 \* "K2": close completes at the source in local mode too;
                 \* "D1": ttt done refuses a ticket an unclosed local order holds
  Mutations      \* {} normally; wrong code to show a rule is checked:
                 \* "no-marker-check", "close-takes-returned" (treats a returned
                 \* ticket as in review, skipping its moved-back check),
                 \* "finish-keeps-merged" (the run never calls closeIfComplete)

Order == <<"t1", "t2">>
T == {"t1", "t2"}

VARIABLES
  stage,      \* "sealed" | "merged" | "closed"
  ostate,     \* per ticket in the order: "in-review" | "returned" | "done"
  remote,     \* per ticket at the source: "Review" | "InProgress" | "Testing" | "Done"
  comments,   \* per ticket: order comments (with this order's marker)
  pc,         \* per run: "idle" | "lookup" | "complete" | "comment" | "mark" | "finish" | "exited"
  at,         \* per run: index into Order of the ticket it works on
  sawMarker,  \* per run: the lookup found this order's marker on the ticket
  failed,     \* per run: a ticket failed in this run
  lock,       \* the run holding the order's process lock (K1), or "none"
  starts,     \* runs started (bounded)
  moved,      \* the other actor has moved t1
  doneRun,    \* ttt done ran on t1
  stray       \* ttt done completed t1 while an unclosed order held it

vars == <<stage, ostate, remote, comments, pc, at, sawMarker, failed, lock, starts, moved, doneRun, stray>>

TypeOK ==
  /\ stage \in {"sealed", "merged", "closed"}
  /\ ostate \in [T -> {"in-review", "returned", "done"}]
  /\ remote \in [T -> {"Review", "InProgress", "Testing", "Done"}]
  /\ comments \in [T -> 0..3]

Init ==
  /\ stage = "sealed"
  /\ ostate = [t \in T |-> IF t = "t2" /\ T2Returned THEN "returned" ELSE "in-review"]
  \* In local mode ttt order review left the source In Progress
  /\ remote = [t \in T |-> IF (t = "t2" /\ T2Returned) \/ LocalMode THEN "InProgress" ELSE "Review"]
  /\ comments = [t \in T |-> 0]
  /\ pc = [r \in Runs |-> "idle"]
  /\ at = [r \in Runs |-> 1]
  /\ sawMarker = [r \in Runs |-> FALSE]
  /\ failed = [r \in Runs |-> FALSE]
  /\ lock = "none"
  /\ starts = 0
  /\ moved = FALSE
  /\ doneRun = FALSE
  /\ stray = FALSE

Tk(r) == Order[at[r]]
WritesSource == ~LocalMode \/ "K2" \in Fixes
Locked(r) == "K1" \notin Fixes \/ lock = r

\* A run starts: (K1) take the lock or exit at once; record the merge
\* (idempotent); begin with the first ticket.
Start(r) ==
  /\ pc[r] = "idle" /\ starts < 3 /\ stage # "closed"
  /\ IF "K1" \in Fixes /\ lock # "none"
       THEN /\ pc' = [pc EXCEPT ![r] = "exited"] /\ UNCHANGED lock
            /\ failed' = [failed EXCEPT ![r] = TRUE]
       ELSE /\ pc' = [pc EXCEPT ![r] = "lookup"]
            /\ lock' = IF "K1" \in Fixes THEN r ELSE lock
            /\ failed' = [failed EXCEPT ![r] = FALSE]
  /\ stage' = IF stage = "sealed" THEN "merged" ELSE stage
  /\ at' = [at EXCEPT ![r] = 1]
  /\ starts' = starts + 1
  /\ UNCHANGED <<ostate, remote, comments, sawMarker, moved, doneRun, stray>>

Advance(r) ==
  IF at[r] = Len(Order) THEN /\ pc' = [pc EXCEPT ![r] = "finish"] /\ UNCHANGED at
  ELSE /\ pc' = [pc EXCEPT ![r] = "lookup"] /\ at' = [at EXCEPT ![r] = @ + 1]

\* closeTicket: searchIssue. A ticket done or left in the order is skipped;
\* one moved back to work at the source fails; otherwise note the marker.
Lookup(r) ==
  LET t == Tk(r) IN
  /\ pc[r] = "lookup" /\ Locked(r)
  /\ IF ostate[t] = "done" \/ (ostate[t] = "returned" /\ "close-takes-returned" \notin Mutations)
       THEN /\ Advance(r) /\ UNCHANGED <<sawMarker, failed>>
       ELSE IF WritesSource /\ remote[t] = "InProgress" /\ ostate[t] = "in-review"
         THEN /\ failed' = [failed EXCEPT ![r] = TRUE]
              /\ Advance(r) /\ UNCHANGED sawMarker
         ELSE /\ sawMarker' = [sawMarker EXCEPT ![r] = comments[t] > 0 /\ "no-marker-check" \notin Mutations]
              /\ pc' = [pc EXCEPT ![r] = IF WritesSource THEN "complete" ELSE "mark"]
              /\ UNCHANGED <<at, failed>>
  /\ UNCHANGED <<stage, ostate, remote, comments, lock, starts, moved, doneRun, stray>>

\* handleCompletion, skipped when the source already shows Done. Strict stops
\* at Testing and fails the ticket (the order stays merged).
Complete(r) ==
  LET t == Tk(r) IN
  /\ pc[r] = "complete" /\ Locked(r)
  /\ IF remote[t] = "Done"
       THEN /\ pc' = [pc EXCEPT ![r] = "comment"] /\ UNCHANGED <<remote, at, failed>>
       ELSE IF Strict
         THEN /\ remote' = [remote EXCEPT ![t] = "Testing"]
              /\ failed' = [failed EXCEPT ![r] = TRUE]
              /\ Advance(r)
         ELSE /\ remote' = [remote EXCEPT ![t] = "Done"]
              /\ pc' = [pc EXCEPT ![r] = "comment"]
              /\ UNCHANGED <<at, failed>>
  /\ UNCHANGED <<stage, ostate, comments, sawMarker, lock, starts, moved, doneRun, stray>>

CompleteFails(r) ==
  /\ Failures /\ pc[r] = "complete" /\ Locked(r) /\ remote[Tk(r)] # "Done"
  /\ failed' = [failed EXCEPT ![r] = TRUE]
  /\ Advance(r)
  /\ UNCHANGED <<stage, ostate, remote, comments, sawMarker, lock, starts, moved, doneRun, stray>>

\* addComment unless the lookup saw the marker.
Comment(r) ==
  LET t == Tk(r) IN
  /\ pc[r] = "comment" /\ Locked(r)
  /\ comments' = IF sawMarker[r] THEN comments ELSE [comments EXCEPT ![t] = @ + 1]
  /\ pc' = [pc EXCEPT ![r] = "mark"]
  /\ UNCHANGED <<stage, ostate, remote, at, sawMarker, failed, lock, starts, moved, doneRun, stray>>

CommentFails(r) ==
  /\ Failures /\ pc[r] = "comment" /\ Locked(r) /\ ~sawMarker[r]
  /\ failed' = [failed EXCEPT ![r] = TRUE]
  /\ Advance(r)
  /\ UNCHANGED <<stage, ostate, remote, comments, sawMarker, lock, starts, moved, doneRun, stray>>

\* updateOrder(markTicketDone), ticket by ticket.
Mark(r) ==
  LET t == Tk(r) IN
  /\ pc[r] = "mark" /\ Locked(r)
  /\ ostate' = [ostate EXCEPT ![t] = "done"]
  /\ Advance(r)
  /\ UNCHANGED <<stage, remote, comments, sawMarker, failed, lock, starts, moved, doneRun, stray>>

\* closeIfComplete, then exit (1 when a ticket failed).
Finish(r) ==
  /\ pc[r] = "finish" /\ Locked(r)
  /\ stage' = IF /\ "finish-keeps-merged" \notin Mutations
                 /\ stage = "merged" /\ \A t \in T : ostate[t] # "in-review"
              THEN "closed" ELSE stage
  /\ pc' = [pc EXCEPT ![r] = "exited"]
  /\ lock' = IF lock = r THEN "none" ELSE lock
  /\ UNCHANGED <<ostate, remote, comments, at, sawMarker, failed, starts, moved, doneRun, stray>>

\* The run dies between steps; it can be started again. A process lock is
\* stale once its holder is gone (withProcessLock).
Crash(r) ==
  /\ Crashes /\ pc[r] \in {"lookup", "complete", "comment", "mark", "finish"}
  /\ pc' = [pc EXCEPT ![r] = "idle"]
  /\ lock' = IF lock = r THEN "none" ELSE lock
  /\ UNCHANGED <<stage, ostate, remote, comments, at, sawMarker, failed, starts, moved, doneRun, stray>>

\* Rerun after an exit.
Rerun(r) ==
  /\ pc[r] = "exited" /\ stage # "closed" /\ starts < 3
  /\ pc' = [pc EXCEPT ![r] = "idle"]
  /\ UNCHANGED <<stage, ostate, remote, comments, at, sawMarker, failed, lock, starts, moved, doneRun, stray>>

\* status_source local: ttt sync --update later pushes completed tickets
\* (Linear: to Testing, sync.ts:231-239).
SyncUpdate ==
  /\ LocalMode /\ \E t \in T : ostate[t] = "done" /\ remote[t] \notin {"Done", "Testing"}
  /\ remote' = [t \in T |-> IF ostate[t] = "done" /\ remote[t] \notin {"Done", "Testing"}
                              THEN "Testing" ELSE remote[t]]
  /\ UNCHANGED <<stage, ostate, comments, pc, at, sawMarker, failed, lock, starts, moved, doneRun, stray>>

\* Someone sends t1 back to In Progress at the source before close completes it.
OthersMove ==
  /\ Others /\ ~moved /\ ostate["t1"] = "in-review" /\ remote["t1"] = "Review"
  /\ remote' = [remote EXCEPT !["t1"] = "InProgress"]
  /\ moved' = TRUE
  /\ UNCHANGED <<stage, ostate, comments, pc, at, sawMarker, failed, lock, starts, doneRun, stray>>

\* ttt done t1 outside the close (done-job.ts). D1: refused while an
\* unclosed order holds t1 in review; --force (not modelled) overrides.
Held(t) == stage # "closed" /\ ostate[t] = "in-review"
DoneOutside ==
  /\ DoneCmd /\ ~doneRun /\ remote["t1"] # "Done"
  /\ ("D1" \in Fixes => ~Held("t1"))
  /\ remote' = [remote EXCEPT !["t1"] = "Done"]
  /\ doneRun' = TRUE
  /\ stray' = (stray \/ Held("t1"))
  /\ UNCHANGED <<stage, ostate, comments, pc, at, sawMarker, failed, lock, starts, moved>>

Next ==
  \/ \E r \in Runs : Start(r)
  \/ \E r \in Runs : Lookup(r)
  \/ \E r \in Runs : Complete(r)
  \/ \E r \in Runs : CompleteFails(r)
  \/ \E r \in Runs : Comment(r)
  \/ \E r \in Runs : CommentFails(r)
  \/ \E r \in Runs : Mark(r)
  \/ \E r \in Runs : Finish(r)
  \/ \E r \in Runs : Crash(r)
  \/ \E r \in Runs : Rerun(r)
  \/ SyncUpdate
  \/ OthersMove
  \/ DoneOutside

Spec == Init /\ [][Next]_vars

\* Agreed (docs: "Close requires the Done status"). A ticket the order marks
\* done is Done at the source.
DoneInOrderIsDoneAtSource == \A t \in T : ostate[t] = "done" => remote[t] = "Done"

\* Agreed (docs: "Each completed ticket gets one comment", "not commented on twice").
OneOrderComment == \A t \in T : comments[t] <= 1

\* Agreed (docs: "Dropped and returned tickets are untouched").
ReturnedUntouched ==
  T2Returned => (ostate["t2"] = "returned" /\ remote["t2"] = "InProgress" /\ comments["t2"] = 0)

\* Agreed (order.ts cmdClose exits 1 unless the order is closed; docs:
\* "Rerun after resolving the failures"). A run that ends with no failed
\* ticket leaves the order closed.
CleanRunCloses == \A r \in Runs : (pc[r] = "exited" /\ ~failed[r]) => stage = "closed"
\* Agreed (boss, 2026-11-30: a ticket on a train is closed by the order's
\* writer, after the merge). No ticket an unclosed order holds is completed
\* outside its close.
OnlyWriterCloses == ~stray
====
