# TicketStatus

TLC reached 358 states and 1551 steps. The chart draws 20 states and 67 arrows.
The chart does not draw 646 steps that stay in one chart state.

## LocalModeKeepsUnpushed breaks
The shortest path has 3 steps:
0. to do here, Todo at the source
1. ttt claim: in progress here, Todo at the source
2. ttt order review: in review here, Todo at the source
3. ttt sync: to do here, Todo at the source

## Rules that hold
TypeOK, ClaimExitMeansShared, DoneExitMeansRecorded, DoneExitMeansEvidence, OneCompletionComment, UpdateReachesDoneTarget, LocalModeSyncReadOnly, SyncFailureExits, SyncShowsSource, NoDeadlock
