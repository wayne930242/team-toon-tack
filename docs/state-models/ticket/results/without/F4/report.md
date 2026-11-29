# TicketStatus

TLC reached 330 states and 1386 steps. The chart draws 20 states and 65 arrows.
The chart does not draw 599 steps that stay in one chart state.

## UpdateReachesDoneTarget breaks
The shortest path has 3 steps:
0. to do here, Todo at the source
1. ttt claim: in progress here, Todo at the source
2. ttt status --set completed: completed here, Todo at the source
3. ttt sync --update: in review here, Testing at the source

## Rules that hold
TypeOK, ClaimExitMeansShared, DoneExitMeansRecorded, DoneExitMeansEvidence, OneCompletionComment, LocalModeSyncReadOnly, LocalModeKeepsUnpushed, SyncFailureExits, SyncShowsSource, NoDeadlock
