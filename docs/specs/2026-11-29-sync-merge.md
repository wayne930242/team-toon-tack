# How `ttt sync` merges what it read into `cycle.toon`

Status: design for `fix/audit-2026-11-29`, replacing the merge at `dfcd627`.
Model: [`docs/state-models/sync-merge`](../state-models/sync-merge/SyncMerge.tla).

## Why a design

Three rounds of review found the sync merge losing local data, each time in a case the previous patch did not cover:

- A-F005, first: a full sync dropped a ticket claimed while the sync fetched, because the claim landed after the sync read `cycle.toon`.
- A-F005, second: the patch asked "did the status change since the sync started?", so an estimate written meanwhile on a ticket the filter left out was dropped with the ticket.
- A-F006, first: a local completion whose push failed left the cache.
- A-F006, second: the patch kept the ticket, but a source that had moved to Review won the pull, so `completed` became `in-review` and the rerun had nothing to push.

Each patch answered one question about one field.
The cause is that a cached ticket mixed three kinds of data with different owners, and the merge had no rule for who owns which.
This note gives every field an owner, merges by owner, and makes the cases above impossible by construction rather than by test.

## (a) What a cached ticket holds

A ticket in `cycle.toon` (`Task` in `scripts/utils.ts`) holds three groups of fields.

| Group | Fields | Owner | Who writes it |
| --- | --- | --- | --- |
| Source state, as last read | `id`, `linearId`, `sourceId`, `sourceType`, `title`, `status`, `assignee`, `priority`, `points`, `labels`, `description`, `parentIssueId`, `url`, `attachments`, `comments`, `relations`, `subIssues` | the source | a read of the source (sync, claim's lookup, done's read-back), or a command that wrote the source and records what it wrote |
| Local status and intent | `localStatus`, `reviewPushedAt` | this machine | the commands that move a ticket (claim, done, `status --set`, `order review`, `rework`, `return`, `close`), and `sync --update` for `reviewPushedAt` |
| Local only | `estimate` (hours and note), `branch` | this machine | `ttt estimate`, the branch helpers; the source never has them |

`status` is the source's status *as this cache last read it*; the merge also calls it "seen".

`FIELD_GROUP` in `scripts/lib/cycle-cache.ts` is this table, and `WRITERS` names the groups each command owns.
Every command writes cached tickets through `writeTickets`, which sets only fields of the groups that command owns, on the copy `cycle.toon` holds under its lock; `scripts/cycle-writes.test.ts` fails when a command writes `cycle.toon` another way.

### Local intent

With `status_source: local`, a command changes `localStatus` and waits for `sync --update` to push it.
A ticket holds *local intent* when its local status has a push target from the status it last saw:

```text
intent(t) = status_source is local and pushTarget(t.localStatus, t.status) is defined
```

`pushTarget` is `updateTarget` in `scripts/lib/sync/push.ts`, the same function `sync --update` uses:

| `localStatus` | Push target | Defined when the seen status is not |
| --- | --- | --- |
| `in-progress` | `in_progress` | `in_progress` |
| `in-review` | `testing` (or `dev_testing_status`) | `done` or any review status |
| `completed` | `done` | `done` |
| `pending`, `blocked` | none | never |

So intent is not a separate field that can go stale: it is the pair (`localStatus`, `status`), and the push and the merge read it through the same function.
A local status with no push target (`pending`, `blocked`, or one already in step with the seen status) is a *local status without intent*.

In remote mode every command writes the source first and records it only when the source took it (fix F1), so the cache never holds intent.

`reviewPushedAt` records that `sync --update` pushed this ticket's local review.
It is set only by that push and cleared by a later local status change (`order review`, `rework`, `return` in local mode).
Only a valid timestamp counts: a missing, empty, `null`, or unparsable value means "never pushed" (A-F008).
A source read never sets or clears it, and no write stores it as `null`.

## (b) The three-way merge

A sync reads `cycle.toon` once before it pushes and fetches; that copy is the **base** (B).
It then pushes (`--update`), fetches from the source, and writes `cycle.toon` under its lock.
At the write it re-reads the file; that copy is **local** (L), and it holds whatever other commands wrote while the sync ran.
What the sync fetched is **remote** (R).

The merge decides each ticket from B, L, and R alone, in `mergeTicket` (`scripts/lib/sync/merge.ts`).
It is a pure function, so the unit tests and the model check it without a source.

### A ticket the sync did not fetch

A full sync fetches the tickets its filter returns, and those `openLocalWork` re-reads because B held local work or intent for them.
A ticket a display filter hides (a label in `exclude_labels`) counts as not fetched, unless L holds intent for it, or its push in this run failed, and it is open at the source: then it is merged as fetched (A-F006).
A display filter never deletes a ticket whose local change still waits for a push.

| In B | In L | Result |
| --- | --- | --- |
| no | yes | kept as L: another command added it during the sync |
| yes | yes, L differs from B in **any** field | kept as L: another command changed it during the sync, after the sync's filter ran |
| yes | yes, L equals B | dropped: it left the filter |
| yes, lookup failed | yes | kept as L (`LookupFailureKeepsCache`) |
| any | no | absent |

"Any field" compares the whole ticket, all three groups, so an estimate, a note, a branch, or a claim made during the sync keeps it.
A single-ticket sync keeps every ticket it did not fetch.

### A ticket the sync fetched

If the ticket is in B but missing from L, another command removed it during the sync, and it stays removed.
Otherwise each group follows its owner:

- **Local only** comes from L, always.
- **Source state** is merged field by field: a field L changed since B comes from L (a command wrote it after it wrote the source, so it is at least as new as R), every other field comes from R.
- **Local status and intent**: if L changed `localStatus`, `status`, or `reviewPushedAt` since B, all three come from L; the next sync reads the source again.
  Otherwise `status` comes from R, `reviewPushedAt` from L (or this sync's push, see below), and `localStatus` is the pull below.

The pull, for a ticket whose local status nobody changed during the sync:

```text
pull(L, R):
  remote mode                         -> map(R.status)
  R is closed at the source           -> map(R.status)
  intent(L):
    pushTarget(L.localStatus, R.status) undefined   -> map(R.status)   (the intent is applied)
    otherwise                                       -> L.localStatus   (still waiting for --update)
  no intent:
    R.status = L.status               -> L.localStatus   (the source did not move)
    otherwise                         -> map(R.status)
```

`map` is `mapRemoteToLocalStatus`; a ticket new to the cache that is closed at the source is `completed`, as before.
"Closed" is the source's own word: a Linear state of type completed or canceled, the done list on Trello.

`reviewPushedAt` is set to this sync's push time when the push in this run moved the ticket's review, and L's status unit did not change during the sync.
That holds for every review the push moved, also on a ticket kept as L because its read failed, and a sync that fails after its push records them before it exits (F009): a review the source saw is never taken for one it did not.

### When intent clears

Intent clears in exactly three ways:

1. the push succeeds, and the fetch then reads the source at the target (`pushTarget` undefined);
2. the source already shows the intent applied, whoever moved it there;
3. the ticket is closed at the source.

A source read that shows anything else leaves `localStatus` alone and updates `status`, so `pushTarget` points from the status the source has now and the next `sync --update` pushes it.

The third case is a choice this note makes: a ticket someone closed at the source is not reopened by a stale local claim or review.
It matches what a full sync already did before this note, which drops a ticket closed at the source even when it held local work.
The push follows the same rule (A-F014): `sync --update` reads each ticket it would push and decides from that read, not from the status `cycle.toon` last saw, so it neither pushes a change the source already shows nor reopens a ticket closed there.
A single-ticket sync decides from the lookup it made before the push; a full sync reads each ticket whose local status waits for a push.

## (c) Invariants and states

### Invariants

- **NoLostLocalWrite.** A field another command wrote to `cycle.toon` while a sync ran is in `cycle.toon` after the sync writes.
- **IntentKept.** A sync's write changes neither a ticket's local intent nor removes the ticket, unless the source it read shows the intent applied or the ticket closed.
- **LocalOnlyFromLocal.** A sync never writes `estimate` or `branch` from anything but L.
- **ReviewRecordValid.** `reviewPushedAt` is a valid timestamp or absent, and only `sync --update`'s push sets it.
- **RemoteShowsSource** (`SyncShowsSource`, F7, unchanged). In remote mode, a ticket nobody changed during the sync shows the source's status after it.
- **ClosedStaysClosed.** A sync's push never moves a ticket closed at the source back to work.

### Status and intent, local mode

The source statuses are T (todo, backlog), P (in progress), V (a review or testing status), D (done), and X (closed without done, such as canceled).
"Seen" is L's `status`; the row assumes no command changed the ticket during the sync.

| `localStatus` | Seen | Intent | R | After the sync | `sync --update` next pushes |
| --- | --- | --- | --- | --- | --- |
| pending | any | no | = seen | pending | nothing |
| pending | any | no | ≠ seen | map(R) | nothing |
| in-progress | T | yes | T | in-progress, seen T | P |
| in-progress | T | yes | P | in-progress, seen P | nothing (applied) |
| in-progress | T, V | yes | V | in-progress, seen V | P |
| in-progress | any | yes | D, X | map(R) | nothing (closed) |
| in-progress | P | no | P | in-progress | nothing |
| in-progress | P | no | T, V | map(R) | nothing |
| in-review | T, P | yes | T, P | in-review, seen R | testing |
| in-review | T, P | yes | V | in-review, seen V | nothing (applied) |
| in-review | V | no | P | in-progress (sent back) | nothing |
| in-review | any | – | D | completed | nothing |
| completed | T, P, V | yes | T, P, V | completed, seen R | D |
| completed | any | – | D | completed | nothing; a full sync then drops it |
| completed | any | yes | X | map(R) | nothing (closed) |
| blocked | any | no | = seen | blocked | nothing |
| blocked | any | no | ≠ seen | map(R) | nothing |

Remote mode has no intent: after the sync `localStatus` is map(R).
In both modes a ticket another command changed during the sync keeps L's local status, its seen status, and its review record.

### Why the failures cannot recur

- **A-F005, claim during the sync** (first variant): the claim changes `localStatus` and `status` in L, so L differs from B. Unfetched, the ticket is kept as L; fetched, its status unit comes from L.
- **A-F005, estimate during the sync** (second variant): the estimate changes L, so L differs from B, and the ticket is kept. The comparison covers every field, so no field can be the next one missed. A fetched ticket takes `estimate` from L, so clearing an estimate during a sync also holds; the merge at `dfcd627` put B's estimate back (`L ?? B`).
- **A-F006, push failed** (first variant): a ticket with intent in B is re-read by `openLocalWork`, so it is fetched, and a fetched ticket is never dropped.
- **A-F006, source moved to Review** (second variant): the pull keeps intent unless `pushTarget` from R is undefined. `pushTarget(completed, In Review)` is Done, so `completed` stays, `status` becomes In Review, and the rerun pushes Done. The push and the merge read intent through one function, so they cannot disagree about whether something waits.
- **A-F008, `reviewPushedAt: null`**: only a valid timestamp counts, and the merge never writes the key unless it holds one.

### What stays open

- A second machine has its own `cycle.toon`; nothing here merges two machines (`ExclusiveClaim` stays partial).
- A ticket whose intent waits and that leaves the filter is kept while `openLocalWork` can read it. If the lookup fails, the ticket stays as it was.
- The source has no compare-and-set, so a push can still overwrite a move someone made at the source between the fetch and the push. Intent is pushed as the user asked.

## (d) Model

`docs/state-models/sync-merge/SyncMerge.tla` models one ticket through one sync, with one other command at any point (claim, completion, estimate, clearing the estimate), someone moving the ticket at the source, the filter, and a refused push.
`Fixes = {}` is the merge at `dfcd627`; M1 is the three-way merge by owner, M2 is intent kept until applied, M3 is the push deciding from its read of the source.
The configs `estimate-unfetched`, `clear-estimate`, `review-refused`, and `local-work` break NoLostLocalWrite or IntentKept at `dfcd627` and hold with both fixes; `without/M1-*` and `without/M2-*` break them again.
`claim-unfetched` and `push-failed`, the first variants of A-F005 and A-F006, hold at `dfcd627` already and still hold.
`push-after-closed` (A-F014), a local claim whose ticket someone closes at the source before the push, breaks ClosedStaysClosed at `dfcd627` and holds with M3; `without/M3-push-after-closed` breaks it again.
