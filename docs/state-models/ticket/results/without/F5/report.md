# TicketStatus

TLC reached 485 states and 2040 steps. The chart draws 20 states and 69 arrows.
The chart does not draw 822 steps that stay in one chart state.

## LocalModeSyncReadOnly breaks
The shortest path has 3 steps:
0. to do here, Todo at the source
1. ttt claim: in progress here, Todo at the source
2. ttt status --set completed: completed here, Todo at the source
3. ttt sync: completed here, Testing at the source

## Rules that hold
TypeOK, ClaimExitMeansShared, DoneExitMeansRecorded, DoneExitMeansEvidence, OneCompletionComment, UpdateReachesDoneTarget, LocalModeKeepsUnpushed, SyncFailureExits, SyncShowsSource, NoDeadlock
