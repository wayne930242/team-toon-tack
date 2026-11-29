# State models of ttt

TLA+ models of the flows in `ttt` where two actors, a retry, or a failed request can interleave. Each model checks the code as it is on `main` (`Fixes = {}`) and the proposed fixes (`Fixes` switched on), so the refactor can reuse one spec for both. The audit that produced them is [docs/audit/2026-11-29.md](../audit/2026-11-29.md).

## Models

| Directory | Spec | Lifecycle | Code it follows |
| --- | --- | --- | --- |
| `ticket/` | `TicketStatus.tla` | One ticket's local status in `cycle.toon` against its status at the source, in remote and `status_source: local` mode, on Linear and on an adapter source | `scripts/claim.ts`, `status.ts`, `done-job.ts`, `sync.ts`, `lib/done/*`, `lib/status-helpers.ts` |
| `cache/` | `CycleCache.tla` | `cycle.toon` as a cache: two processes on one machine, a second machine with a stale copy, the sync filter, a failed single lookup | `scripts/utils.ts` `saveCycleData`, `claim.ts`, `sync.ts` |
| `auth/` | `AuthToken.tla` | The Linear OAuth client_credentials token: the cache file, refresh on a 401, two processes, two scopes | `scripts/lib/linear-auth.ts` |
| `order-claim/` | `OrderClaim.tla` | `ttt claim --order` while another session seals the order | `scripts/claim.ts`, `lib/order/store.ts` |
| `order-seal/` | `OrderSeal.tla` | One order from claim to close: heads, reviews, seal, drop, return, rework, merge | `lib/order/model.ts`, `scripts/order.ts` |
| `order-transfer/` | `OrderTransfer.tla` | Who may write an order: export, `--handoff`, import, `--force`, reclaim, across two machines | `scripts/order.ts`, `lib/order/model.ts`, `lib/order/store.ts` |
| `order-close/` | `OrderClose.tla` | `ttt order close --merged`: per-ticket completion, the marker comment, crashes, reruns, overlapping runs, local mode | `scripts/order.ts` `cmdClose`, `lib/order/close.ts` |

Each directory holds the spec, `configs.mjs` (every config's constants and the verdict it must give), `view.mjs` (the words the chart and the report use), the generated `cfg/*.cfg`, and `results/<config>/{chart.mmd,report.md}` with `results/SUMMARY.md`. `results/small/chart.mmd` is the chart to confirm: one of everything, no failures.

## Rerun

```bash
node docs/state-models/run.mjs                    # every model; rewrites the table below
node docs/state-models/run.mjs ticket order-close # some models
node docs/state-models/run.mjs ticket:small       # one config
```

It needs the `statechart` skill (`~/.agents/skills/statechart/scripts/statechart`, or set `STATECHART`) and Java 11 or later; `TLA2TOOLS` points at `tla2tools.jar`. A full run takes about four minutes. The script exits 1 when a config's verdict differs from the `expect` in its `configs.mjs`, so a code change that moves a rule shows up as a failed rerun. It never copies `tlc.out`, which holds times and absolute paths.

## Rules

A rule marked *agreed* is one the code or the docs already promise; *proposed* rules are new and need the maintainer's yes before a fix changes behaviour.

| Model | Rule | Status | Meaning |
| --- | --- | --- | --- |
| ticket | `ClaimExitMeansShared` | proposed | When `ttt claim` or `ttt status --set` exits 0 in remote mode, the source took the change. |
| ticket | `DoneExitMeansRecorded` | agreed | When `ttt done` exits 0, the ticket is completed in `cycle.toon` or Done at the source. |
| ticket | `DoneExitMeansEvidence` | proposed | When `ttt done -m` exits 0 in remote mode, the source holds the completion comment. |
| ticket | `OneCompletionComment` | proposed | A completion that is retried still leaves one comment. |
| ticket | `UpdateReachesDoneTarget` | proposed | After `ttt sync --update`, a locally completed ticket is where remote-mode `ttt done` would leave it. |
| ticket | `LocalModeSyncReadOnly` | agreed | With `status_source: local`, a plain `ttt sync` writes nothing to the source. |
| ticket | `LocalModeKeepsUnpushed` | agreed | In local mode a pull never undoes a local change that still waits for `--update`. |
| ticket | `SyncFailureExits` | agreed | A sync that failed does not exit 0. |
| ticket | `SyncShowsSource` | proposed | In remote mode, after a sync exits 0, `cycle.toon` shows the source's status. |
| cache | `NoLostLocalChange` | agreed | No write of `cycle.toon` puts back a stale copy of a ticket another command changed. |
| cache | `ExclusiveClaim` | proposed | Two agents never both hold a successful claim of one ticket. |
| cache | `SyncKeepsLocalWork` | proposed | A full sync does not drop a ticket in progress or in review here while it is open at the source. |
| cache | `LookupFailureKeepsCache` | agreed | A lookup that fails removes nothing from `cycle.toon`. |
| auth | `NoSpuriousAuthFailure` | agreed | With valid credentials no request fails with an auth error. |
| auth | `OneMintPerRevocation` | proposed | One revoked token costs each process one new token. |
| auth | `HookLeavesForeign` | agreed | The 401 hook never rewrites a request that carried another credential. |
| order-claim | `RefusedClaimTouchesNothing` | agreed | A claim into an order that cannot take the ticket fails before anything is claimed. |
| order-claim | `ClaimedIntoOrder` | agreed | A claim that reports success put the ticket in the order. |
| order-seal | `SealedBatchReviewed` | agreed | A sealed order holds no ticket in progress. |
| order-seal | `SealMatchesHeads` | proposed | While sealed, every ticket in review still has the head the gate checked. |
| order-seal | `SealMatchesBatch` | proposed | While sealed, the gate checked exactly the tickets in review. |
| order-seal | `ReviewFreshAfterSeal` | proposed | From the seal on, every ticket in review or done was reviewed on its recorded head. |
| order-seal | `MergeMatchesTickets` | proposed | A ticket the order closes is Done for the head the merge carried, and the merge carried only tickets it closes or returned. |
| order-transfer | `SingleWriter` | agreed | Only one copy of an order accepts writes at a time. |
| order-transfer | `NoLostWrite` | agreed | An import never drops a write the replaced copy held. |
| order-close | `DoneInOrderIsDoneAtSource` | agreed | A ticket the order marks done is Done at the source. |
| order-close | `OneOrderComment` | agreed | Each completed ticket gets one order comment. |
| order-close | `ReturnedUntouched` | agreed | Dropped and returned tickets are untouched by close. |
| order-close | `CleanRunCloses` | agreed | A close run that ends with no failed ticket leaves the order closed. |

## Proposed fixes

Each fix is a member of the model's `Fixes` constant. The `without/<fix>` configs leave one out and show the rule it restores breaking again, so no fix is decoration.

| Fix | Model | Change | Restores |
| --- | --- | --- | --- |
| F1 | ticket | A claim or `status --set` the source refuses changes nothing and exits 1. | `ClaimExitMeansShared` |
| F2 | ticket | `ttt done` fails with "done, comment missing" when the comment fails, and a rerun posts the comment only when the ticket lacks it. | `DoneExitMeansEvidence`, `OneCompletionComment` |
| F3 | ticket | Local-mode `ttt done` on Linear records `completed` instead of copying the source status back. | `DoneExitMeansRecorded` |
| F4 | ticket | `sync --update` pushes `completed` to the done status and `in-review` to testing on every source. | `UpdateReachesDoneTarget` |
| F5 | ticket | A plain `ttt sync` never writes to the source. | `LocalModeSyncReadOnly` |
| F6 | ticket | In local mode an unpushed local status wins a pull unless the source moved since the cache saw it. | `LocalModeKeepsUnpushed` |
| F7 | ticket | In remote mode the source status wins a pull. | `SyncShowsSource` |
| F8 | ticket | A sync that throws exits 1. | `SyncFailureExits` |
| C1 | cache | Every `cycle.toon` write takes a file lock and re-reads the file, changing only its own tickets. | `NoLostLocalChange` |
| C2 | cache | Claim reads the ticket at the source and refuses one already In Progress. It narrows the window; it does not close it (`fixed-second-machine` still breaks). | `ExclusiveClaim` (partly) |
| C3 | cache | A full sync keeps a ticket in progress or in review here while it is open at the source. | `SyncKeepsLocalWork` |
| C4 | cache | A failed single lookup on Trello leaves `cycle.toon` alone, as on Linear. | `LookupFailureKeepsCache` |
| A1 | auth | A 401 for a token older than the active one replays with the active token instead of minting again. | `OneMintPerRevocation` |
| O1 | order-claim | The ticket joins the order under the project lock before the source write. | `RefusedClaimTouchesNothing` |
| S1 | order-seal | `set --head` or `--review` on a sealed order reopens it. | `SealMatchesHeads` |
| S2 | order-seal | `drop` or `return` on a sealed order reopens it. | `SealMatchesBatch` |
| S3 | order-seal | `seal` refuses a ticket whose review is missing or stale. | `ReviewFreshAfterSeal` |
| S4 | order-seal | A merged order refuses `set` and `drop`. | `MergeMatchesTickets` |
| W1 | order-transfer | `import` refuses a block that was not exported with `--handoff`, unless `--force`. | `SingleWriter` |
| W2 | order-transfer | A handed-off copy is replaced only by a strictly newer block. | `SingleWriter`, `NoLostWrite` |
| K1 | order-close | `close` holds a process lock for the order. | `OneOrderComment` |
| K2 | order-close | `close` completes tickets at the source in local mode too. | `DoneInOrderIsDoneAtSource` |

`mutation/*` configs run deliberately wrong code (for example `close-takes-returned`, `hook-takes-all`) to show that a rule which holds can break; a rule no change breaks would not have been checked.

## What the models leave out

- Token expiry by time (auth), Trello and local-board auth, and Linear's rate limits.
- The sync filter inside `TicketStatus` (it assumes the ticket stays in the filter); `CycleCache` covers the filter.
- Parent-issue completion modes beyond simple and `strict_review`; `upstream_*` modes move the parent, not the ticket.
- `ttt order carry`, return notices, and `--version`; they move history between orders and do not change who writes.
- Steps an agent improvises (editing `cycle.toon` by hand, running `git` in between).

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
| order-close | without/K1 | 291 | breaks | OneOrderComment |
| order-close | without/K2 | 13 | breaks | DoneInOrderIsDoneAtSource |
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
| ticket | without/F1 | 939 | breaks | ClaimExitMeansShared |
| ticket | without/F2 | 371 | breaks | DoneExitMeansEvidence, OneCompletionComment |
| ticket | without/F3 | 350 | breaks | DoneExitMeansRecorded |
| ticket | without/F4 | 330 | breaks | UpdateReachesDoneTarget |
| ticket | without/F5 | 485 | breaks | LocalModeSyncReadOnly |
| ticket | without/F6 | 358 | breaks | LocalModeKeepsUnpushed |
| ticket | without/F7 | 704 | breaks | SyncShowsSource |
| ticket | without/F8 | 680 | breaks | SyncFailureExits |
<!-- results:end -->
