---- MODULE SyncMerge ----
\* One ticket through one ttt sync (scripts/lib/sync/merge.ts, push.ts,
\* linear.ts, trello.ts), with one other ttt command on the same machine that
\* may land at any point, someone who may move the ticket at the source once,
\* the sync filter, and a push the source may refuse.
\*
\* The sync reads cycle.toon (the base), pushes (--update), fetches, and
\* writes cycle.toon under its lock, re-reading it then (local). The other
\* command writes under the same lock, so each write is one step. Fixes = {}
\* is the merge at dfcd627 (round 3 of the audit); M1 and M2 are the design
\* in docs/specs/2026-11-29-sync-merge.md; M3 (A-F014) is its rule that a
\* ticket closed at the source ends intent, applied to the push.
EXTENDS Naturals

CONSTANTS
  Mode,        \* "remote" | "local" (status_source)
  InitLocal,   \* the ticket's localStatus in cycle.toon at the start
  InitSeen,    \* its status in cycle.toon (the source status it last saw)
  InitRemote,  \* its status at the source
  InitEst,     \* 0: no estimate, 1: an estimate
  Cmd,         \* the other command: "none" | "claim" | "complete" | "estimate" | "clear"
  Update,      \* BOOLEAN: the sync runs with --update
  PushFails,   \* BOOLEAN: the source may refuse the push
  Others,      \* BOOLEAN: someone may move the ticket at the source once
  Fixes        \* subset of {"M1", "M2", "M3"}

Statuses == {"Backlog", "Todo", "InProgress", "Review", "Done"}
Locals == {"pending", "in-progress", "in-review", "completed"}
\* The default filter: status_transitions.todo and in_progress
InFilter(r) == r \in {"Todo", "InProgress"}

MapRemote(r) ==
  CASE r \in {"Backlog", "Todo"} -> "pending"
    [] r = "InProgress" -> "in-progress"
    [] r = "Review" -> "in-review"
    [] r = "Done" -> "completed"

\* push.ts updateTarget: where sync --update moves a local status
Target(l, s) ==
  CASE l = "in-progress" /\ s # "InProgress" -> "InProgress"
    [] l = "in-review" /\ s \notin {"Review", "Done"} -> "Review"
    [] l = "completed" /\ s # "Done" -> "Done"
    [] OTHER -> "none"

\* push.ts hasLocalIntent
Intent(t) == Mode = "local" /\ t.present /\ Target(t.local, t.seen) # "none"

\* dfcd627: local-status.ts resolvePull. In local mode the local status wins
\* until the source moves from the status the cache saw; then the source wins.
PullOld(l, r) ==
  IF Mode = "remote" \/ r # l.seen THEN MapRemote(r) ELSE l.local

\* M2, merge.ts pullLocalStatus: intent stays until the source shows it
\* applied or the ticket closed.
PullNew(l, r) ==
  IF Mode = "remote" \/ r = "Done" THEN MapRemote(r)
  ELSE IF Intent(l) THEN IF Target(l.local, r) = "none" THEN MapRemote(r) ELSE l.local
  ELSE IF r = l.seen THEN l.local
  ELSE MapRemote(r)

Pull(l, r) == IF "M2" \in Fixes THEN PullNew(l, r) ELSE PullOld(l, r)

\* dfcd627 asked only whether the statuses changed since the sync read
StatusChanged(l, b) == l.local # b.local \/ l.seen # b.seen

\* What the sync writes, from the base b, the local copy l, and the read r
\* ("none" when the sync did not fetch the ticket).
Merge(b, l, r) ==
  IF r = "none"
    THEN \* M1 keeps a ticket another command changed in any field
         IF ("M1" \in Fixes /\ l # b) \/ StatusChanged(l, b) THEN l
         ELSE [l EXCEPT !.present = FALSE]
    ELSE [present |-> TRUE,
          \* dfcd627 put the base's estimate back when local had none (L ?? B)
          est |-> IF "M1" \in Fixes \/ l.est # 0 THEN l.est ELSE b.est,
          local |-> IF StatusChanged(l, b) THEN l.local ELSE Pull(l, r),
          seen |-> IF StatusChanged(l, b) THEN l.seen ELSE r]

VARIABLES
  remote,      \* the ticket's status at the source
  cache,       \* the ticket in cycle.toon: [present, local, seen, est]
  spc,         \* the sync: "idle" | "read" | "pushed" | "fetched" | "done"
  base,        \* cycle.toon as the sync read it
  pushed,      \* "none" | "ok" | "failed"
  fetched,     \* the status the sync read, or "none"
  closedAt,    \* the ticket was closed at the source when the sync fetched
  cpc,         \* the other command: "idle" | "done"
  during,      \* the other command wrote while the sync ran
  wrote,       \* what the other command left in cycle.toon
  moved,       \* the other actor has moved the ticket
  lostWrite,   \* the sync's write undid what the other command wrote during it
  intentLost,  \* the sync's write dropped local intent the source had not applied
  reopened     \* the sync's push moved a ticket closed at the source back to work

vars == <<remote, cache, spc, base, pushed, fetched, closedAt, cpc, during, wrote, moved, lostWrite, intentLost, reopened>>

Ticket == [present : BOOLEAN, local : Locals, seen : Statuses, est : 0..2]

TypeOK ==
  /\ remote \in Statuses
  /\ cache \in Ticket /\ base \in Ticket /\ wrote \in Ticket
  /\ spc \in {"idle", "read", "pushed", "fetched", "done"}
  /\ pushed \in {"none", "ok", "failed"}
  /\ fetched \in Statuses \cup {"none"}
  /\ cpc \in {"idle", "done"}
  /\ reopened \in BOOLEAN

Start0 == [present |-> TRUE, local |-> InitLocal, seen |-> InitSeen, est |-> InitEst]

Init ==
  /\ remote = InitRemote
  /\ cache = Start0
  /\ spc = "idle"
  /\ base = Start0
  /\ pushed = "none"
  /\ fetched = "none"
  /\ closedAt = FALSE
  /\ cpc = "idle"
  /\ during = FALSE
  /\ wrote = Start0
  /\ moved = FALSE
  /\ lostWrite = FALSE
  /\ intentLost = FALSE
  /\ reopened = FALSE

\* --- ttt sync ----------------------------------------------------------------

SyncRead ==
  /\ spc = "idle"
  /\ spc' = "read"
  /\ base' = cache
  /\ UNCHANGED <<remote, cache, pushed, fetched, closedAt, cpc, during, wrote, moved, lostWrite, intentLost, reopened>>

\* --update pushes what the base holds; the source may refuse. At dfcd627 the
\* push moved the ticket from the status the base saw. M3 (push.ts): the push
\* reads the ticket at the source first; that read decides, and a ticket
\* closed there is not pushed. (The read and the write are two requests and
\* the source has no compare-and-set; the model takes them as one step.)
PushTarget ==
  IF "M3" \in Fixes
    THEN IF remote = "Done" THEN "none" ELSE Target(base.local, remote)
    ELSE Target(base.local, base.seen)

SyncPush ==
  /\ spc = "read"
  /\ spc' = "pushed"
  /\ LET t == PushTarget IN
     IF Update /\ base.present /\ t # "none"
       THEN \/ /\ remote' = t /\ pushed' = "ok"
               /\ reopened' = (reopened \/ (remote = "Done" /\ t # "Done"))
            \/ /\ PushFails /\ pushed' = "failed"
               /\ UNCHANGED <<remote, reopened>>
       ELSE UNCHANGED <<remote, pushed, reopened>>
  /\ UNCHANGED <<cache, base, fetched, closedAt, cpc, during, wrote, moved, lostWrite, intentLost>>

\* The filter, and openLocalWork: a ticket the base held as local work or
\* with intent, or whose push failed, is read again while open at the source.
SyncFetch ==
  /\ spc = "pushed"
  /\ spc' = "fetched"
  /\ LET again == base.present /\ remote # "Done" /\
                  (base.local \in {"in-progress", "in-review"} \/ Intent(base) \/ pushed = "failed")
     IN fetched' = IF InFilter(remote) \/ again THEN remote ELSE "none"
  /\ closedAt' = (remote = "Done")
  /\ UNCHANGED <<remote, cache, base, pushed, cpc, during, wrote, moved, lostWrite, intentLost, reopened>>

SyncWrite ==
  /\ spc = "fetched"
  /\ spc' = "done"
  /\ LET new == Merge(base, cache, fetched)
         \* The intent is applied when this sync's push took it, when the
         \* ticket is closed at the source, or when the read shows it there
         applied == \/ pushed = "ok" \/ closedAt
                    \/ fetched # "none" /\ Target(cache.local, fetched) = "none"
     IN /\ cache' = new
        /\ lostWrite' = (lostWrite \/ (during /\
              IF Cmd \in {"claim", "complete"}
                THEN ~new.present \/ new.local # wrote.local
                ELSE ~new.present \/ new.est # wrote.est))
        /\ intentLost' = (intentLost \/ (Intent(cache) /\ ~applied /\
              (~new.present \/ new.local # cache.local)))
  /\ UNCHANGED <<remote, base, pushed, fetched, closedAt, cpc, during, wrote, moved, reopened>>

\* --- the other command, under the cycle.toon lock ------------------------------

Running == spc \in {"read", "pushed", "fetched"}

CmdRun ==
  /\ cpc = "idle" /\ Cmd # "none" /\ cache.present
  /\ \/ /\ Cmd = "claim" /\ cache.local = "pending"
        /\ IF Mode = "remote"
             THEN /\ remote' = "InProgress"
                  /\ cache' = [cache EXCEPT !.local = "in-progress", !.seen = "InProgress"]
             ELSE /\ cache' = [cache EXCEPT !.local = "in-progress"]
                  /\ UNCHANGED remote
     \/ /\ Cmd = "complete" /\ cache.local = "in-progress"
        /\ IF Mode = "remote"
             THEN /\ remote' = "Done"
                  /\ cache' = [cache EXCEPT !.local = "completed", !.seen = "Done"]
             ELSE /\ cache' = [cache EXCEPT !.local = "completed"]
                  /\ UNCHANGED remote
     \/ /\ Cmd = "estimate"
        /\ cache' = [cache EXCEPT !.est = 2]
        /\ UNCHANGED remote
     \/ /\ Cmd = "clear" /\ cache.est # 0
        /\ cache' = [cache EXCEPT !.est = 0]
        /\ UNCHANGED remote
  /\ cpc' = "done"
  /\ during' = Running
  /\ wrote' = cache'
  /\ UNCHANGED <<spc, base, pushed, fetched, closedAt, moved, lostWrite, intentLost, reopened>>

\* --- someone at the source --------------------------------------------------------

OthersMove(s) ==
  /\ Others /\ ~moved /\ s # remote
  /\ remote' = s
  /\ moved' = TRUE
  /\ UNCHANGED <<cache, spc, base, pushed, fetched, closedAt, cpc, during, wrote, lostWrite, intentLost, reopened>>

Finished ==
  /\ spc = "done"
  /\ UNCHANGED vars

Next ==
  \/ SyncRead \/ SyncPush \/ SyncFetch \/ SyncWrite
  \/ CmdRun
  \/ \E s \in Statuses : OthersMove(s)
  \/ Finished

Spec == Init /\ [][Next]_vars

\* --- rules ------------------------------------------------------------------------

\* Agreed 2026-11-29 (A-F005). A field another command wrote to cycle.toon while
\* a sync ran is still there after the sync writes.
NoLostLocalWrite == ~lostWrite

\* Agreed 2026-11-29 (A-F006). A sync's write keeps local intent, and the ticket
\* that holds it, unless the source it read shows the intent applied or the
\* ticket closed.
IntentKept == ~intentLost

\* Agreed 2026-11-29 (A-F014). A sync's push never moves a ticket closed at the
\* source back to work: a closed ticket ends local intent on every path.
ClosedStaysClosed == ~reopened
====
