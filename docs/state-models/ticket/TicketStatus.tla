---- MODULE TicketStatus ----
\* One ticket as one agent's ttt sees it: its local status in cycle.toon, its
\* status at the task source, and another actor (a person, a Git automation)
\* who can move it at the source. Each step is what the CLI does between two
\* calls another actor can come between (scripts/claim.ts, done-job.ts,
\* sync.ts, lib/done/*, lib/status-helpers.ts, order.ts review).
\*
\* The ticket is assumed to stay inside the sync filter; CycleCache models the
\* filter, concurrent writers, and a second machine. Source "trello" also
\* stands for the local board's ttt done (lib/done/adapter-handler.ts); the
\* local board's ttt sync returns early, so the sync steps do not apply to it.
\* Source "forge" is GitHub: everything goes as on an adapter source but the
\* claim, which is two writes (the in-progress label, then the claimer as an
\* assignee) that can land in part, then a read-back (lib/adapters/forge/claim.ts).
EXTENDS Naturals

CONSTANTS
  Mode,          \* "remote" | "local"   (local.toon status_source)
  Source,        \* "linear" | "trello" | "forge" (Linear handlers, the Trello adapter, GitHub)
  Failures,      \* BOOLEAN: the source can refuse a status write or a read
  CommentFails,  \* BOOLEAN: the completion comment can fail
  Others,        \* BOOLEAN: another actor can move the ticket at the source once
  Fixes          \* fixes switched on (see README); all of them is the code since fix/audit-2026-11-29 (G2: feat/github-write), {} is main d313895

Statuses == {"Todo", "InProgress", "Testing", "Done"}
Locals   == {"pending", "in-progress", "in-review", "completed"}
Cmds     == {"none", "claim", "status", "done", "review", "sync", "sync-update"}

\* lib/status-helpers.ts mapRemoteToLocalStatus, with testing = "Testing"
MapRemote(r) ==
  CASE r = "Done"       -> "completed"
    [] r = "InProgress" -> "in-progress"
    [] r = "Testing"    -> "in-review"
    [] r = "Todo"       -> "pending"

\* lib/status-helpers.ts resolveLocalStatus (sync's pull). F6: in local mode a
\* local status that differs from what the cache last saw at the source has not
\* been pushed yet and wins, unless the source itself moved since. F7: in
\* remote mode the source wins.
Resolve(existing, r, seen) ==
  LET rl == MapRemote(r) IN
  IF "F6" \in Fixes /\ Mode = "local" /\ r = seen THEN existing
  ELSE IF "F7" \in Fixes /\ Mode = "remote" THEN rl
  ELSE IF rl \in {"in-review", "completed"} THEN rl
  ELSE IF rl = "in-progress" /\ existing = "pending" THEN rl
  ELSE IF existing = "in-review" THEN rl
  ELSE existing

VARIABLES
  remote,       \* the ticket's status at the source
  comments,     \* completion comments at the source
  cache,        \* localStatus in cycle.toon
  seen,         \* task.status in cycle.toon: the source status the cache last saw
  pc,           \* "idle" | "readback": ttt done between its writes and its read-back
  doneWrote,    \* what this ttt done run has written: [status, comment]
  report,       \* what the last finished command printed
  syncWrote,    \* a plain ttt sync (no --update) has written to the source
  moves,        \* moves the other actor has made
  assigned,     \* forge: the claimer is an assignee of the ticket at the source
  had           \* forge: the claim's first read already saw the in-progress label

vars == <<remote, comments, cache, seen, pc, doneWrote, report, syncWrote, moves, assigned, had>>
claimVars == <<assigned, had>>

\* moved: the source had moved since cycle.toon last saw it when the command began.
NoReport == [cmd |-> "none", exit |-> 0, failed |-> FALSE, shared |-> FALSE,
             recorded |-> FALSE, evidence |-> FALSE, before |-> "pending",
             after |-> "pending", remoteAfter |-> "Todo", moved |-> FALSE]

Report(cmd, exit, failed, shared, recorded, evidence, before, after, remoteAfter, moved) ==
  [cmd |-> cmd, exit |-> exit, failed |-> failed, shared |-> shared,
   recorded |-> recorded, evidence |-> evidence, before |-> before,
   after |-> after, remoteAfter |-> remoteAfter, moved |-> moved]

TypeOK ==
  /\ remote \in Statuses
  /\ comments \in 0..3
  /\ cache \in Locals
  /\ seen \in Statuses
  /\ pc \in {"idle", "readback", "labelled", "verify"}
  /\ doneWrote \in [status : BOOLEAN, comment : BOOLEAN]
  /\ report.cmd \in Cmds
  /\ syncWrote \in BOOLEAN
  /\ moves \in 0..1
  /\ assigned \in BOOLEAN
  /\ had \in BOOLEAN

Init ==
  /\ remote = "Todo"
  /\ comments = 0
  /\ cache = "pending"
  /\ seen = "Todo"
  /\ pc = "idle"
  /\ doneWrote = [status |-> FALSE, comment |-> FALSE]
  /\ report = NoReport
  /\ syncWrote = FALSE
  /\ moves = 0
  /\ assigned = FALSE
  /\ had = FALSE

Idle == pc = "idle"

\* --- ttt claim ---------------------------------------------------------------

\* A forge claim in remote mode is the claim protocol below.
ForgeClaim == Source = "forge" /\ Mode = "remote"

\* The source takes the In Progress write (or status_source local: nothing is sent).
ClaimAccepted ==
  /\ Idle /\ cache = "pending" /\ ~ForgeClaim
  /\ remote' = IF Mode = "remote" THEN "InProgress" ELSE remote
  /\ cache' = "in-progress"
  /\ seen' = IF Mode = "remote" THEN "InProgress" ELSE seen
  /\ report' = Report("claim", 0, FALSE, Mode = "remote", FALSE, FALSE,
                      "pending", "in-progress", remote', FALSE)
  /\ UNCHANGED <<comments, pc, doneWrote, syncWrote, moves, claimVars>>

\* The source refuses the write, or getStatuses fails, or the in_progress name
\* is missing there (claim.ts resolveRemoteTarget/pushRemoteStatus). Today the
\* ticket still turns in-progress locally and claim exits 0. F1: nothing
\* changes and claim exits 1.
ClaimRefused ==
  /\ Failures /\ Mode = "remote"
  /\ Idle /\ cache = "pending"
  /\ cache' = IF "F1" \in Fixes THEN cache ELSE "in-progress"
  /\ report' = Report("claim", IF "F1" \in Fixes THEN 1 ELSE 0, TRUE, FALSE,
                      FALSE, FALSE, "pending", cache', remote, FALSE)
  /\ UNCHANGED <<remote, comments, seen, pc, doneWrote, syncWrote, moves, claimVars>>

\* --- ttt claim on a forge ------------------------------------------------------

\* The in-progress label lands (the first of the claim's two writes).
ForgeLabel ==
  /\ ForgeClaim /\ Idle /\ cache = "pending"
  /\ had' = (remote = "InProgress")
  /\ remote' = "InProgress"
  /\ pc' = "labelled"
  /\ UNCHANGED <<comments, cache, seen, doneWrote, report, syncWrote, moves, assigned>>

\* The claimer is added as an assignee.
ForgeAssign ==
  /\ pc = "labelled"
  /\ assigned' = TRUE
  /\ pc' = "verify"
  /\ UNCHANGED <<remote, comments, cache, seen, doneWrote, report, syncWrote, moves, had>>

\* The assignee write fails, or GitHub drops the login silently (no access):
\* the label is there, the claimer is not.
ForgeAssignDropped ==
  /\ Failures /\ pc = "labelled"
  /\ pc' = "verify"
  /\ UNCHANGED <<remote, comments, cache, seen, doneWrote, report, syncWrote, moves, assigned, had>>

\* The claim reads the ticket back. Without G2 it holds whatever the read
\* shows; G2 holds it only with the label and the claimer, and otherwise
\* takes back the label it added and its own assignment, and exits 1.
ForgeVerify ==
  LET ok == remote = "InProgress" /\ assigned
  IN /\ pc = "verify"
     /\ pc' = "idle"
     /\ IF ok \/ "G2" \notin Fixes
          THEN /\ cache' = "in-progress"
               /\ seen' = remote
               /\ report' = Report("claim", 0, ~ok, ok, FALSE, FALSE,
                                   "pending", "in-progress", remote, FALSE)
               /\ UNCHANGED <<remote, assigned>>
          ELSE /\ remote' = IF remote = "InProgress" /\ ~had THEN "Todo" ELSE remote
               /\ assigned' = FALSE
               /\ report' = Report("claim", 1, TRUE, FALSE, FALSE, FALSE,
                                   "pending", "pending", remote', FALSE)
               /\ UNCHANGED <<cache, seen>>
  /\ UNCHANGED <<comments, doneWrote, syncWrote, moves, had>>

\* --- ttt status --set completed -------------------------------------------------

\* Local status completed; remote mode also moves the source to the done
\* status through the adapter (status.ts:218-266), with no completion mode.
StatusSetAccepted ==
  /\ Idle /\ cache = "in-progress"
  /\ remote' = IF Mode = "remote" THEN "Done" ELSE remote
  /\ seen' = IF Mode = "remote" THEN "Done" ELSE seen
  /\ cache' = "completed"
  /\ report' = Report("status", 0, FALSE, Mode = "remote", TRUE, FALSE,
                      "in-progress", "completed", remote', FALSE)
  /\ UNCHANGED <<comments, pc, doneWrote, syncWrote, moves, claimVars>>

\* The source refuses: status.ts catches and drops the error, saves the local
\* status and exits 0 (status.ts:256-258). F1: nothing changes, exit 1.
StatusSetRefused ==
  /\ Failures /\ Mode = "remote"
  /\ Idle /\ cache = "in-progress"
  /\ cache' = IF "F1" \in Fixes THEN cache ELSE "completed"
  /\ report' = Report("status", IF "F1" \in Fixes THEN 1 ELSE 0, TRUE, FALSE,
                      FALSE, FALSE, "in-progress", cache', remote, FALSE)
  /\ UNCHANGED <<remote, comments, seen, pc, doneWrote, syncWrote, moves, claimVars>>

\* --- ttt done -m (one ticket, in progress) -------------------------------------

\* F2: a rerun posts the completion comment only when the ticket lacks it.
CommentNeeded == ~("F2" \in Fixes /\ comments > 0)

\* handleCompletion: the status write and the comment both land.
DoneWritten ==
  /\ Idle /\ cache = "in-progress"
  /\ IF Mode = "remote"
       THEN /\ remote' = "Done"
            /\ comments' = IF CommentNeeded THEN comments + 1 ELSE comments
            /\ doneWrote' = [status |-> TRUE, comment |-> TRUE]
       ELSE /\ UNCHANGED <<remote, comments>>
            /\ doneWrote' = [status |-> FALSE, comment |-> FALSE]
  /\ pc' = "readback"
  /\ UNCHANGED <<cache, seen, report, syncWrote, moves, claimVars>>

\* The status lands, the comment fails. Today success is returned anyway
\* (adapter-handler.ts:53-62, linear-handler.ts:309-315). F2: the run fails
\* with "done, comment missing" and the rerun posts it.
DoneCommentLost ==
  /\ CommentFails /\ Mode = "remote"
  /\ Idle /\ cache = "in-progress"
  /\ CommentNeeded
  /\ remote' = "Done"
  /\ doneWrote' = [status |-> TRUE, comment |-> FALSE]
  /\ pc' = "readback"
  /\ UNCHANGED <<comments, cache, seen, report, syncWrote, moves, claimVars>>

\* The source refuses the status write: ttt done fails, nothing else moves.
DoneRefused ==
  /\ Failures /\ Mode = "remote"
  /\ Idle /\ cache = "in-progress"
  /\ report' = Report("done", 1, TRUE, FALSE, FALSE, comments > 0,
                      cache, cache, remote, FALSE)
  /\ UNCHANGED <<remote, comments, cache, seen, pc, doneWrote, syncWrote, moves, claimVars>>

\* Linear: syncSingleIssue(preserveLocalStatus: false) reads the ticket back
\* and stores the source's status as the local one, then checks it against
\* what was written. Adapter sources store "completed" without a read.
DoneReadBack ==
  /\ pc = "readback"
  /\ LET linearAfter == IF "F3" \in Fixes /\ Mode = "local"
                          THEN "completed" ELSE MapRemote(remote)
         after == IF Source = "linear" THEN linearAfter ELSE "completed"
         mismatch == Source = "linear" /\ Mode = "remote" /\ remote # "Done"
         commentMissing == "F2" \in Fixes /\ Mode = "remote" /\ comments = 0
         exit == IF mismatch \/ commentMissing THEN 1 ELSE 0
         \* F2 keeps the ticket in progress locally so the rerun repairs it
         stored == IF commentMissing THEN cache ELSE after
     IN /\ cache' = stored
        /\ seen' = IF Source = "linear" THEN remote ELSE seen
        /\ report' = Report("done", exit, mismatch \/ (~doneWrote.comment /\ Mode = "remote"),
                            remote = "Done", stored = "completed" \/ remote = "Done",
                            comments > 0, "in-progress", stored, remote, FALSE)
  /\ pc' = "idle"
  /\ doneWrote' = [status |-> FALSE, comment |-> FALSE]
  /\ UNCHANGED <<remote, comments, syncWrote, moves, claimVars>>

\* The read-back request fails (Linear): ttt done fails, local stays in progress.
DoneReadBackFails ==
  /\ Failures /\ Source = "linear" /\ pc = "readback"
  /\ report' = Report("done", 1, TRUE, remote = "Done", FALSE, comments > 0,
                      "in-progress", cache, remote, FALSE)
  /\ pc' = "idle"
  /\ doneWrote' = [status |-> FALSE, comment |-> FALSE]
  /\ UNCHANGED <<remote, comments, cache, seen, syncWrote, moves, claimVars>>

\* --- ttt order review (its effect on the ticket) -------------------------------

\* Remote mode moves the source to testing and mirrors it; local mode records
\* in-review in cycle.toon only (order/remote.ts recordLocalStatuses, null name).
Review ==
  /\ Idle /\ cache = "in-progress"
  /\ remote' = IF Mode = "remote" THEN "Testing" ELSE remote
  /\ seen' = IF Mode = "remote" THEN "Testing" ELSE seen
  /\ cache' = "in-review"
  /\ report' = Report("review", 0, FALSE, FALSE, FALSE, FALSE, cache, "in-review", remote', FALSE)
  /\ UNCHANGED <<comments, pc, doneWrote, syncWrote, moves, claimVars>>

\* --- ttt sync (pull) -----------------------------------------------------------

\* After the pull, Linear's sync moves a locally completed ticket that is not
\* yet done or in testing to Testing (sync.ts:483-509), with or without
\* --update. F5: a plain sync never writes.
HealWrites(new, r) ==
  /\ Source = "linear" /\ new = "completed" /\ r \notin {"Done", "Testing"}
  /\ "F5" \notin Fixes

PullFrom(r, isUpdate, before, pushFailed) ==
  LET new == Resolve(cache, r, seen)
      heal == HealWrites(new, r)
      r2 == IF heal THEN "Testing" ELSE r
  IN /\ remote' = r2
     /\ cache' = new
     /\ seen' = r
     /\ syncWrote' = (syncWrote \/ (heal /\ ~isUpdate))
     /\ report' = Report(IF isUpdate THEN "sync-update" ELSE "sync",
                         IF pushFailed /\ "F8" \in Fixes THEN 1 ELSE 0,
                         pushFailed, FALSE, FALSE, FALSE, before, new, r2,
                         remote # seen)

Sync ==
  /\ Idle
  /\ PullFrom(remote, FALSE, cache, FALSE)
  /\ UNCHANGED <<comments, pc, doneWrote, moves, claimVars>>

\* The sync throws (network, success=false on the heal write). Today
\* sync().catch(console.error) exits 0 (sync.ts:916); nothing is saved.
SyncFails ==
  /\ Failures /\ Idle
  /\ report' = Report("sync", IF "F8" \in Fixes THEN 1 ELSE 0, TRUE, FALSE,
                      FALSE, FALSE, cache, cache, remote, FALSE)
  /\ UNCHANGED <<remote, comments, cache, seen, pc, doneWrote, syncWrote, moves, claimVars>>

\* --- ttt sync --update (push local changes, then pull) ------------------------

\* What --update sends for the local status (sync.ts:221-283, 688-736).
\* Linear: in-progress -> In Progress, completed -> Testing; in-review never.
\* Adapter: in-progress -> In Progress, completed -> Done.
\* F4: completed -> Done (unless the cache saw Done) and in-review -> Testing
\* on every source.
PushTarget ==
  CASE cache = "in-progress" /\ seen # "InProgress" -> "InProgress"
    [] cache = "completed" /\ "F4" \in Fixes /\ seen # "Done" -> "Done"
    [] cache = "completed" /\ "F4" \notin Fixes /\ seen \notin {"Done", "Testing"} ->
         IF Source = "trello" THEN "Done" ELSE "Testing"
    [] cache = "in-review" /\ "F4" \in Fixes /\ seen # "Testing" -> "Testing"
    [] OTHER -> "none"

SyncUpdate ==
  /\ Idle
  /\ LET target == PushTarget
         r == IF target = "none" THEN remote ELSE target
     IN PullFrom(r, TRUE, cache, FALSE)
  /\ UNCHANGED <<comments, pc, doneWrote, moves, claimVars>>

\* The push is refused: it is logged and the sync goes on to the pull and exits 0.
SyncUpdatePushRefused ==
  /\ Failures /\ Idle /\ PushTarget # "none"
  /\ PullFrom(remote, TRUE, cache, TRUE)
  /\ UNCHANGED <<comments, pc, doneWrote, moves, claimVars>>

\* --- someone else at the source --------------------------------------------------

OthersMove(s) ==
  /\ Others /\ moves < 1 /\ s # remote
  /\ remote' = s
  /\ moves' = moves + 1
  /\ UNCHANGED <<comments, cache, seen, pc, doneWrote, report, syncWrote, claimVars>>

Next ==
  \/ ClaimAccepted \/ ClaimRefused
  \/ ForgeLabel \/ ForgeAssign \/ ForgeAssignDropped \/ ForgeVerify
  \/ StatusSetAccepted \/ StatusSetRefused
  \/ DoneWritten \/ DoneCommentLost \/ DoneRefused \/ DoneReadBack \/ DoneReadBackFails
  \/ Review
  \/ Sync \/ SyncFails
  \/ SyncUpdate \/ SyncUpdatePushRefused
  \/ \E s \in Statuses : OthersMove(s)

Spec == Init /\ [][Next]_vars

\* --- rules ------------------------------------------------------------------------

\* Agreed 2026-11-29 (F1; G2 on a forge). When `ttt claim` or `ttt status --set` exits 0 in
\* remote mode, the source took the change (claim: In Progress; on a forge, the label and the
\* claimer).
ClaimExitMeansShared ==
  (report.cmd \in {"claim", "status"} /\ report.exit = 0 /\ Mode = "remote") => report.shared

\* Agreed (done prints "completed" and exits 0). When `ttt done` exits 0, the
\* ticket is completed in cycle.toon or Done at the source.
DoneExitMeansRecorded ==
  (report.cmd = "done" /\ report.exit = 0) => report.recorded

\* Agreed 2026-11-29 (F2). When `ttt done -m` exits 0 in remote mode, the source holds the completion comment.
DoneExitMeansEvidence ==
  (report.cmd = "done" /\ report.exit = 0 /\ Mode = "remote") => report.evidence

\* Agreed 2026-11-29 (F2). A completion that is retried still leaves one comment.
OneCompletionComment == comments <= 1

\* Agreed 2026-11-29 (F4). After `ttt sync --update` exits 0, a ticket completed locally is
\* where remote-mode `ttt done` would leave it (Done, completion_mode simple).
\* (Not when someone moved the ticket at the source since the cache saw it.)
UpdateReachesDoneTarget ==
  (report.cmd = "sync-update" /\ report.exit = 0 /\ report.before = "completed"
     /\ ~report.moved)
    => report.remoteAfter = "Done"

\* Agreed (utils.ts LocalConfig.status_source: "'local' = only update local
\* until sync --update"). With status_source local, a plain `ttt sync` writes nothing.
LocalModeSyncReadOnly == Mode = "local" => ~syncWrote

\* Agreed (same comment). In local mode a pull never undoes a local status
\* change that still waits for --update.
\* (Not when someone moved the ticket at the source since the cache saw it.)
LocalModeKeepsUnpushed ==
  (Mode = "local" /\ report.cmd = "sync" /\ ~report.moved)
    => report.after = report.before

\* Agreed (every other command exits 1 on failure). A sync that failed does not exit 0.
SyncFailureExits ==
  (report.cmd \in {"sync", "sync-update"} /\ report.failed) => report.exit # 0

\* Agreed 2026-11-29 (F7). In remote mode, after a sync exits 0, cycle.toon shows the source's status.
SyncShowsSource ==
  (Mode = "remote" /\ report.cmd \in {"sync", "sync-update"} /\ ~report.failed)
    => report.after = MapRemote(report.remoteAfter)

\* For CONSTRAINT: comments stay small.
Bounded == comments <= 2
====
