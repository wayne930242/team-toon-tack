# State models of ttt

TLA+ models of the flows in `ttt` where two actors, a retry, or a failed request can interleave. Each model checks the code as it was on `main` d313895 (`Fixes = {}`) and the code since `fix/audit-2026-11-29` (every fix in `Fixes` switched on), so one spec covers both. The configs named after a scenario (`burst`, `overlap`, `seal-races`) replay main; `fixed-*`, `fixed`, and the configs that already held model the code as it is now; `without/<fix>` shows the rule a fix restores breaking again without it. The audit that produced them is [docs/audit/2026-11-29.md](../audit/2026-11-29.md).

## Models

| Directory | Spec | Lifecycle | Code it follows |
| --- | --- | --- | --- |
| `ticket/` | `TicketStatus.tla` | One ticket's local status in `cycle.toon` against its status at the source, in remote and `status_source: local` mode, on Linear, on an adapter source, and on GitHub, whose claim is two writes and a read-back | `scripts/claim.ts`, `status.ts`, `done-job.ts`, `lib/sync/*`, `lib/done/*`, `lib/local-status.ts`, `lib/status-helpers.ts`, `lib/adapters/forge/claim.ts` |
| `cache/` | `CycleCache.tla` | `cycle.toon` as a cache: two processes on one machine, a second machine with a stale copy (on GitHub and GitLab, both through the claim protocol; on GitLab Free an issue keeps one assignee), the sync filter, a failed single lookup | `scripts/lib/cycle-cache.ts` `updateCycleData`, `writeTickets`, `claim.ts`, `lib/sync/*`, `lib/adapters/*`, `lib/adapters/forge/claim.ts` |
| `auth/` | `AuthToken.tla` | The Linear OAuth client_credentials token: the cache file, refresh on a 401, two processes, two scopes | `scripts/lib/linear-auth.ts` |
| `order-claim/` | `OrderClaim.tla` | `ttt claim --order` while another session seals the order | `scripts/claim.ts`, `lib/order/store.ts` |
| `order-seal/` | `OrderSeal.tla` | One order from claim to close: heads, reviews, seal, drop, return, rework, merge | `lib/order/model/*`, `scripts/order/*` |
| `order-transfer/` | `OrderTransfer.tla` | Who may write an order: export, `--handoff`, import, `--force`, reclaim, across two machines, and the one block a PR or MR description holds (`--to-pr`, `--from-pr`) | `scripts/order/transfer.ts`, `scripts/order/pr.ts`, `lib/order/model/handoff.ts`, `lib/order/store.ts`, `lib/order/pr-store.ts` |
| `order-close/` | `OrderClose.tla` | `ttt order close --merged`: per-ticket completion, the marker comment, crashes, reruns, overlapping runs, local mode, and `ttt done` on a ticket the order holds | `scripts/order/close.ts` `cmdClose`, `lib/order/close.ts`, `scripts/done-job.ts`, `lib/order/holding.ts` |
| `sync-merge/` | `SyncMerge.tla` | One ticket through one `ttt sync`: the cache as the sync read it, another command writing during it, someone moving the ticket at the source, the filter, a refused push. `Fixes = {}` is the merge at `dfcd627`, not main | `scripts/lib/sync/merge.ts`, `push.ts`, `linear.ts`, `trello.ts`; design in [docs/specs/2026-11-29-sync-merge.md](../specs/2026-11-29-sync-merge.md) |

Each directory holds the spec, `configs.mjs` (every config's constants and the verdict it must give), `view.mjs` (the words the chart and the report use), the generated `cfg/*.cfg`, and `results/<config>/{chart.mmd,report.md}` with `results/SUMMARY.md`. `results/small/chart.mmd` is the chart to confirm: one of everything, no failures.

Plane Cloud uses the adapter-source claim path: one status write followed by a read-back, without an assignee write or compare-and-set.
Its completion uses the modeled Linear modes and full read-back, so it adds no config row.

## Rerun

```bash
node docs/state-models/run.mjs                    # every model; rewrites the table below
node docs/state-models/run.mjs ticket order-close # some models
node docs/state-models/run.mjs ticket:small       # one config
```

It needs the `statechart` skill (`~/.agents/skills/statechart/scripts/statechart`, or set `STATECHART`) and Java 11 or later; `TLA2TOOLS` points at `tla2tools.jar`. A full run takes about four minutes. The script exits 1 when a config's verdict differs from the `expect` in its `configs.mjs`, so a code change that moves a rule shows up as a failed rerun. It never copies `tlc.out`, which holds times and absolute paths.

## Rules

Every rule is *agreed*: the rules the code or the docs already promised, and those the maintainer accepted on 2026-11-29 with their fixes (marked "since 11/29"). `ExclusiveClaim` holds only in part: C2 narrows the window in which two machines both claim a ticket, but Linear and Trello have no compare-and-set on status, so `fixed-second-machine` still breaks it. On GitHub the claimer is also an assignee, which the claim reads back (G1), so `forge-second-machine` holds it. G1 sees only claimers who add an assignee: when one was assigned before the claim (`forge-pre-assigned`), or one login claims from two machines, both claims can hold, no better than C2 on Linear. On a GitLab project whose issues keep one assignee, the claimer's assignee write replaces the other claimer, so both re-reads see only themselves (`without/G3`); G3 refuses to write over another assignee, and `forge-single-assignee` holds. A `ttt handoff --release` that took off every assignee would leave a claimer that came meanwhile holding a claim the issue no longer shows, so a later claim holds too (`without/H1`); H1 takes off only the releaser's assignment, and the label only when nobody else is assigned, and `forge-handoff-release` holds. `NoSpuriousAuthFailure` holds only with one `LINEAR_OAUTH_SCOPE` per OAuth app; `two-scopes` breaks it, which is Linear's behaviour, documented in both READMEs and named in the error.

| Model | Rule | Status | Meaning |
| --- | --- | --- | --- |
| ticket | `ClaimExitMeansShared` | agreed (since 11/29) | When `ttt claim` or `ttt status --set` exits 0 in remote mode, the source took the change (on GitHub, the label and the claimer). |
| ticket | `DoneExitMeansRecorded` | agreed | When `ttt done` exits 0, the ticket is completed in `cycle.toon` or Done at the source. |
| ticket | `DoneExitMeansEvidence` | agreed (since 11/29) | When `ttt done -m` exits 0 in remote mode, the source holds the completion comment. |
| ticket | `OneCompletionComment` | agreed (since 11/29) | A completion that is retried still leaves one comment. |
| ticket | `UpdateReachesDoneTarget` | agreed (since 11/29) | After `ttt sync --update`, a locally completed ticket is where remote-mode `ttt done` would leave it. |
| ticket | `LocalModeSyncReadOnly` | agreed | With `status_source: local`, a plain `ttt sync` writes nothing to the source. |
| ticket | `LocalModeKeepsUnpushed` | agreed | In local mode a pull never undoes a local change that still waits for `--update`. |
| ticket | `SyncFailureExits` | agreed | A sync that failed does not exit 0. |
| ticket | `SyncShowsSource` | agreed (since 11/29) | In remote mode, after a sync exits 0, `cycle.toon` shows the source's status. |
| cache | `NoLostLocalChange` | agreed | No write of `cycle.toon` puts back a stale copy of a ticket another command changed. |
| cache | `ExclusiveClaim` | agreed (since 11/29) | Two agents never both hold a successful claim of one ticket (on GitHub since 11/30, G1; on a single-assignee GitLab with G3; across a handoff release with H1). |
| cache | `SyncKeepsLocalWork` | agreed (since 11/29) | A full sync does not drop a ticket in progress or in review here while it is open at the source. |
| cache | `LookupFailureKeepsCache` | agreed | A lookup that fails removes nothing from `cycle.toon`. |
| auth | `NoSpuriousAuthFailure` | agreed | With valid credentials no request fails with an auth error. |
| auth | `OneMintPerRevocation` | agreed (since 11/29) | One revoked token costs each process one new token. |
| auth | `HookLeavesForeign` | agreed | The 401 hook never rewrites a request that carried another credential. |
| order-claim | `RefusedClaimTouchesNothing` | agreed | A claim into an order that cannot take the ticket fails before anything is claimed. |
| order-claim | `ClaimedIntoOrder` | agreed | A claim that reports success put the ticket in the order. |
| order-seal | `SealedBatchReviewed` | agreed | A sealed order holds no ticket in progress. |
| order-seal | `SealMatchesHeads` | agreed (since 11/29) | While sealed, every ticket in review still has the head the gate checked. |
| order-seal | `SealMatchesBatch` | agreed (since 11/29) | While sealed, the gate checked exactly the tickets in review. |
| order-seal | `ReviewFreshAfterSeal` | agreed (since 11/29) | From the seal on, every ticket in review or done was reviewed on its recorded head. |
| order-seal | `MergeMatchesTickets` | agreed (since 11/29) | A ticket the order closes is Done for the head the merge carried, and the merge carried only tickets it closes or returned. |
| order-transfer | `SingleWriter` | agreed | Only one copy of an order accepts writes at a time. |
| order-transfer | `NoLostWrite` | agreed | An import never drops a write the replaced copy held. |
| order-transfer | `TakeoverPossible` | agreed (since 11/30) | Once every copy is read-only, the PR description holds a block some machine may import: a handoff there is never replaced by a block nobody can take. Checked by the PR configs only. |
| order-close | `DoneInOrderIsDoneAtSource` | agreed | A ticket the order marks done is Done at the source. |
| order-close | `OneOrderComment` | agreed | Each completed ticket gets one order comment. |
| order-close | `ReturnedUntouched` | agreed | Dropped and returned tickets are untouched by close. |
| order-close | `CleanRunCloses` | agreed | A close run that ends with no failed ticket leaves the order closed. |
| order-close | `OnlyWriterCloses` | agreed (since 11/30) | No ticket an unclosed order holds is completed outside its close: the order's writer closes train tickets after the merge. |
| sync-merge | `NoLostLocalWrite` | agreed (since 11/29) | A field another command wrote to `cycle.toon` while a sync ran is still there after the sync writes. |
| sync-merge | `IntentKept` | agreed (since 11/29) | A sync keeps a local change that waits for `--update`, and its ticket, unless the source it read shows the change applied or the ticket closed. It replaces the "unless someone moved the ticket" carve-out of `LocalModeKeepsUnpushed` in `ticket`. |
| sync-merge | `ClosedStaysClosed` | agreed (since 11/29) | A sync's push never moves a ticket closed at the source back to work: a closed ticket ends local intent on every path. |

## Fixes

Each fix is a member of the model's `Fixes` constant, and each landed on `fix/audit-2026-11-29` (G1 and G2 on `feat/github-write`, G3 on `feat/gitlab-issues`, H1 on `feat/handoff`) in the commit named here, with a replay test that was red before it (`scripts/*.replay.test.ts`). The `without/<fix>` configs leave one out and show the rule it restores breaking again, so no fix is decoration.

| Fix | Model | Change | Restores | Commit |
| --- | --- | --- | --- | --- |
| F1 | ticket | A claim or `status --set` the source refuses changes nothing and exits nonzero (3). | `ClaimExitMeansShared` | b17c5ae |
| F2 | ticket | `ttt done` fails with "done, comment missing" when the comment fails, and a rerun posts the comment only when the ticket lacks it. | `DoneExitMeansEvidence`, `OneCompletionComment` | 1448d6b |
| F3 | ticket | Local-mode `ttt done` on Linear records `completed` instead of copying the source status back. | `DoneExitMeansRecorded` | 0208e90 |
| F4 | ticket | `sync --update` pushes `completed` to the done status and `in-review` to testing on every source. | `UpdateReachesDoneTarget` | 674daef |
| F5 | ticket | A plain `ttt sync` never writes to the source. | `LocalModeSyncReadOnly` | 098f416 |
| F6 | ticket | In local mode an unpushed local status wins a pull unless the source moved since the cache saw it. | `LocalModeKeepsUnpushed` | 674daef |
| F7 | ticket | In remote mode the source status wins a pull. | `SyncShowsSource` | 674daef |
| F8 | ticket | A sync that throws exits nonzero. | `SyncFailureExits` | 03a8a3a |
| C1 | cache | Every `cycle.toon` write takes a file lock and re-reads the file, changing only its own tickets. | `NoLostLocalChange` | 3023771 |
| C2 | cache | Claim reads the ticket at the source and refuses one already In Progress. It narrows the window; it does not close it (`fixed-second-machine` still breaks). | `ExclusiveClaim` (partly) | 6c9cf62 |
| C3 | cache | A full sync keeps a ticket in progress or in review here while it is open at the source. | `SyncKeepsLocalWork` | 7a461e4 |
| C4 | cache | A failed single lookup on Trello leaves `cycle.toon` alone, as on Linear. | `LookupFailureKeepsCache` | c3846fa, d490798 |
| G1 | cache | A GitHub claim reads the issue back after adding the label and its claimer, and is contested (takes back only its own assignment, exits nonzero (8)) when another assignee appeared that its first read did not see. | `ExclusiveClaim` (on GitHub) | 34975f5 |
| G2 | ticket | A GitHub claim the forge kept only in part (the label without the claimer) takes back what it added and exits nonzero (3). | `ClaimExitMeansShared` (on GitHub) | 4b816e8 |
| G3 | cache | On a GitLab project whose issues keep one assignee, a claim refuses before it writes over another assignee: at its first read, and again when it reads the assignees for the assignee write (the GitLab single-assignee tests in `scripts/forge-source.gitlab.test.ts`). | `ExclusiveClaim` (on single-assignee GitLab) | 49cccb2 |
| H1 | cache | `ttt handoff --release` takes off only the releaser's assignment, reads the issue again, and takes the in-progress label off only when nobody else is assigned; a last read checks both (`scripts/lib/handoff/release.test.ts`, `scripts/handoff.test.ts`). | `ExclusiveClaim` (across a release) | 26f6575 |
| A1 | auth | A 401 for a token older than the active one replays with the active token instead of minting again. | `OneMintPerRevocation` | b668b6d |
| O1 | order-claim | The ticket joins the order under the project lock before the source write. | `RefusedClaimTouchesNothing` | 471074c |
| S1 | order-seal | `set --head` or `--review` on a sealed order reopens it. | `SealMatchesHeads` | 424e266 |
| S2 | order-seal | `drop` or `return` on a sealed order reopens it. | `SealMatchesBatch` | 424e266 |
| S3 | order-seal | `seal` refuses a ticket whose review is missing or stale. | `ReviewFreshAfterSeal` | 161297d |
| S4 | order-seal | A merged order refuses `set` and `drop`. | `MergeMatchesTickets` | 424e266 |
| W1 | order-transfer | `import` refuses a block that was not exported with `--handoff`, unless `--force`. | `SingleWriter` | 65e72fd |
| W2 | order-transfer | A handed-off copy is replaced only by a strictly newer block (the code also requires the block to carry this copy's handoff in its log). | `SingleWriter`, `NoLostWrite` | 65e72fd |
| K1 | order-close | `close` holds a process lock for the order. | `OneOrderComment` | 6194c17 |
| K2 | order-close | `close` completes tickets at the source in local mode too. | `DoneInOrderIsDoneAtSource` | a5918ad |
| D1 | order-close | `ttt done` refuses a ticket an unclosed order on this machine holds in progress or in review (`--force` overrides, outside the model; `scripts/done-order.test.ts`). | `OnlyWriterCloses` | 9f9d410 |
| P1 | order-transfer | `export --to-pr` refuses from a handed-off copy, and over the PR's block of another order or of a newer revision (`scripts/order-pr.test.ts`, `scripts/lib/order/pr-store.test.ts`). | `TakeoverPossible` | d975e50 |
| M1 | sync-merge | The merge is three-way by field owner: a ticket the sync did not fetch stays when another command changed any of its fields during the sync, and a fetched ticket takes its local-only fields from the cache at the write. | `NoLostLocalWrite` | `fix(sync): the merge is three-way by field owner` |
| M2 | sync-merge | Local intent stays over a source read until the source shows it applied or the ticket closed. | `IntentKept` | `fix(sync): the merge is three-way by field owner` |
| M3 | sync-merge | `sync --update` reads each ticket at the source before it pushes and decides from that read; a ticket closed there is not pushed. | `ClosedStaysClosed` | `fix(sync): the push decides from the source's state, and a closed ticket ends intent (A-F014)` |

`mutation/*` configs run deliberately wrong code (for example `close-takes-returned`, `hook-takes-all`) to show that a rule which holds can break; a rule no change breaks would not have been checked.

## What the models leave out

- Token expiry by time (auth), Trello and local-board auth, and Linear's rate limits.
- The sync filter inside `TicketStatus` (it assumes the ticket stays in the filter); `CycleCache` covers the filter.
- Parent-issue completion modes beyond simple and `strict_review`; `upstream_*` modes move the parent, not the ticket.
- `ttt order carry`, return notices, and `--version`; they move history between orders and do not change who writes.
- Steps an agent improvises (editing `cycle.toon` by hand, running `git` in between).
- One login claiming from two machines: the model gives each claimer its own identity. It behaves as `forge-pre-assigned`: the second claim adds no assignee, and both can hold.
- G2's undo racing a third claimer: the undo reads the issue once more and keeps the label when someone new is assigned, but a claimer assigned after that read can still lose the label.
- Forge tokens: ttt neither caches nor refreshes one. With `auth: cli` the CLI holds the login; with `auth: token` the environment's owner supplies the token, read at each request. So the token mode adds no interleaving to the `auth` model, which covers only Linear's cached OAuth token.
- GitLab's assignee write: `assignee_ids` replaces the assignees, so the claim reads them and then writes them with itself added. The model takes that read and the write as one step; a claimer assigned between the two is replaced. GitLab has no endpoint that adds one assignee.
- A release next to a claim on another machine whose assignee write lands after the release's second read: the release takes the label off, and that claim's own re-read (G2) refuses it. The model's claim does not read the label back, so it checks H1 against claims that came before the release's read.

## Results

Generated by `node docs/state-models/run.mjs`; every verdict below is the one its `configs.mjs` expects.

<!-- results:start -->
| Model | Config | States | Verdict | Broken rules |
| --- | --- | --- | --- | --- |
| auth | small | 6 | holds | - |
| auth | burst | 38 | breaks | OneMintPerRevocation |
| auth | two-processes | 84 | holds | - |
| auth | two-scopes | 37 | breaks | OneMintPerRevocation, NoSpuriousAuthFailure |
| auth | fixed-burst | 30 | holds | - |
| auth | mutation/no-refresh | 16 | breaks | NoSpuriousAuthFailure |
| auth | mutation/hook-takes-all | 11 | breaks | HookLeavesForeign |
| cache | small | 4 | holds | - |
| cache | two-claims | 23 | breaks | NoLostLocalChange |
| cache | claim-sync-local | 20 | breaks | NoLostLocalChange |
| cache | claim-sync-remote | 22 | breaks | NoLostLocalChange |
| cache | second-machine | 10 | breaks | ExclusiveClaim |
| cache | filter | 36 | breaks | NoLostLocalChange, SyncKeepsLocalWork |
| cache | trello-single | 18 | breaks | LookupFailureKeepsCache |
| cache | fixed-two-claims | 22 | holds | - |
| cache | fixed-claim-sync-local | 19 | holds | - |
| cache | fixed-claim-sync-remote | 21 | holds | - |
| cache | fixed-second-machine | 10 | breaks | ExclusiveClaim |
| cache | fixed-filter | 34 | holds | - |
| cache | fixed-trello-single | 14 | holds | - |
| cache | forge-second-machine | 31 | holds | - |
| cache | forge-pre-assigned | 30 | breaks | ExclusiveClaim |
| cache | without/G1 | 28 | breaks | ExclusiveClaim |
| cache | forge-single-assignee | 28 | holds | - |
| cache | without/G3 | 36 | breaks | ExclusiveClaim |
| cache | forge-handoff-release | 464 | holds | - |
| cache | without/H1 | 516 | breaks | ExclusiveClaim |
| cache | without/C1 | 23 | breaks | NoLostLocalChange |
| cache | without/C2 | 10 | breaks | ExclusiveClaim |
| cache | without/C3 | 34 | breaks | SyncKeepsLocalWork |
| cache | without/C4 | 18 | breaks | LookupFailureKeepsCache |
| order-claim | small | 4 | holds | - |
| order-claim | seal-races | 10 | breaks | RefusedClaimTouchesNothing |
| order-claim | fixed | 9 | holds | - |
| order-claim | mutation/ok-without-add | 10 | breaks | ClaimedIntoOrder |
| order-close | small | 11 | holds | - |
| order-close | retry | 87 | holds | - |
| order-close | blocked | 58 | holds | - |
| order-close | overlap | 291 | breaks | OneOrderComment |
| order-close | local | 13 | breaks | DoneInOrderIsDoneAtSource |
| order-close | fixed-overlap | 633 | holds | - |
| order-close | fixed-local | 15 | holds | - |
| order-close | done-on-order-ticket | 11 | holds | - |
| order-close | without/K1 | 291 | breaks | OneOrderComment |
| order-close | without/K2 | 13 | breaks | DoneInOrderIsDoneAtSource |
| order-close | without/D1 | 22 | breaks | OnlyWriterCloses |
| order-close | mutation/no-marker-check | 519 | breaks | OneOrderComment |
| order-close | mutation/finish-keeps-merged | 21 | breaks | CleanRunCloses |
| order-close | mutation/close-takes-returned | 11 | breaks | ReturnedUntouched |
| order-seal | small | 63 | breaks | SealMatchesBatch, SealMatchesHeads, ReviewFreshAfterSeal, MergeMatchesTickets |
| order-seal | two-tickets | 20,863 | breaks | SealMatchesHeads, SealMatchesBatch, ReviewFreshAfterSeal, MergeMatchesTickets |
| order-seal | fixed | 2,859 | holds | - |
| order-seal | without/S1 | 7,305 | breaks | SealMatchesHeads, ReviewFreshAfterSeal, MergeMatchesTickets |
| order-seal | without/S2 | 4,119 | breaks | SealMatchesBatch, MergeMatchesTickets |
| order-seal | without/S3 | 4,555 | breaks | ReviewFreshAfterSeal |
| order-seal | without/S4 | 10,208 | breaks | ReviewFreshAfterSeal, MergeMatchesTickets |
| order-seal | mutation/rework-keeps-seal | 3,489 | breaks | SealedBatchReviewed, SealMatchesBatch, MergeMatchesTickets |
| order-transfer | small | 14 | holds | - |
| order-transfer | handoff-only | 753 | breaks | SingleWriter, NoLostWrite |
| order-transfer | fixed-handoff-only | 53 | holds | - |
| order-transfer | plain-export | 670 | breaks | SingleWriter, NoLostWrite |
| order-transfer | reclaim | 753 | breaks | SingleWriter, NoLostWrite |
| order-transfer | force | 3,063 | breaks | NoLostWrite, SingleWriter |
| order-transfer | fixed-plain-export | 260 | holds | - |
| order-transfer | mutation/import-ignores-handoff | 260 | holds | - |
| order-transfer | mutation/import-ignores-rev | 1,175 | breaks | SingleWriter, NoLostWrite |
| order-transfer | pr-body | 114 | holds | - |
| order-transfer | without/P1 | 120 | breaks | TakeoverPossible |
| sync-merge | small | 5 | holds | - |
| sync-merge | estimate-unfetched | 14 | breaks | NoLostLocalWrite |
| sync-merge | clear-estimate | 15 | breaks | NoLostLocalWrite |
| sync-merge | claim-unfetched | 16 | holds | - |
| sync-merge | push-failed | 8 | holds | - |
| sync-merge | review-refused | 59 | breaks | IntentKept |
| sync-merge | local-work | 192 | breaks | ClosedStaysClosed, IntentKept |
| sync-merge | push-after-closed | 39 | breaks | ClosedStaysClosed |
| sync-merge | remote-work | 125 | holds | - |
| sync-merge | fixed-estimate-unfetched | 14 | holds | - |
| sync-merge | fixed-clear-estimate | 15 | holds | - |
| sync-merge | fixed-claim-unfetched | 16 | holds | - |
| sync-merge | fixed-push-failed | 8 | holds | - |
| sync-merge | fixed-review-refused | 62 | holds | - |
| sync-merge | fixed-local-work | 205 | holds | - |
| sync-merge | fixed-push-after-closed | 42 | holds | - |
| sync-merge | fixed-remote-work | 125 | holds | - |
| sync-merge | without/M1-estimate-unfetched | 14 | breaks | NoLostLocalWrite |
| sync-merge | without/M1-clear-estimate | 15 | breaks | NoLostLocalWrite |
| sync-merge | without/M2-review-refused | 62 | breaks | IntentKept |
| sync-merge | without/M3-push-after-closed | 39 | breaks | ClosedStaysClosed |
| ticket | small | 18 | holds | - |
| ticket | small-local | 33 | breaks | DoneExitMeansRecorded, LocalModeKeepsUnpushed, LocalModeSyncReadOnly, UpdateReachesDoneTarget |
| ticket | remote-linear | 1,620 | breaks | ClaimExitMeansShared, SyncFailureExits, SyncShowsSource, DoneExitMeansEvidence, UpdateReachesDoneTarget, OneCompletionComment |
| ticket | remote-trello | 485 | breaks | ClaimExitMeansShared, SyncFailureExits, SyncShowsSource, DoneExitMeansEvidence, UpdateReachesDoneTarget |
| ticket | local-linear | 465 | breaks | SyncFailureExits, DoneExitMeansRecorded, LocalModeKeepsUnpushed, LocalModeSyncReadOnly, UpdateReachesDoneTarget |
| ticket | local-trello | 307 | breaks | SyncFailureExits, LocalModeKeepsUnpushed, UpdateReachesDoneTarget |
| ticket | fixed-remote-linear | 680 | holds | - |
| ticket | fixed-remote-trello | 365 | holds | - |
| ticket | fixed-local-linear | 348 | holds | - |
| ticket | fixed-local-trello | 317 | holds | - |
| ticket | remote-forge | 653 | holds | - |
| ticket | without/F1 | 939 | breaks | ClaimExitMeansShared |
| ticket | without/F2 | 371 | breaks | DoneExitMeansEvidence, OneCompletionComment |
| ticket | without/F3 | 350 | breaks | DoneExitMeansRecorded |
| ticket | without/F4 | 330 | breaks | UpdateReachesDoneTarget |
| ticket | without/F5 | 485 | breaks | LocalModeSyncReadOnly |
| ticket | without/F6 | 358 | breaks | LocalModeKeepsUnpushed |
| ticket | without/F7 | 704 | breaks | SyncShowsSource |
| ticket | without/F8 | 680 | breaks | SyncFailureExits |
| ticket | without/G2 | 1,118 | breaks | ClaimExitMeansShared |
<!-- results:end -->
