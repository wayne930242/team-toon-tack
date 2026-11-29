# TicketStatus

TLC reached 307 states and 1243 steps. The chart draws 20 states and 61 arrows.
The chart does not draw 574 steps that stay in one chart state.

## SyncFailureExits breaks
The shortest path has 1 step:
0. to do here, Todo at the source
1. ttt sync fails: to do here, Todo at the source

## LocalModeKeepsUnpushed breaks
The shortest path has 3 steps:
0. to do here, Todo at the source
1. ttt claim: in progress here, Todo at the source
2. ttt order review: in review here, Todo at the source
3. ttt sync: to do here, Todo at the source

## UpdateReachesDoneTarget breaks
The shortest path has 3 steps:
0. to do here, Todo at the source
1. ttt claim: in progress here, Todo at the source
2. ttt status --set completed: completed here, Todo at the source
3. ttt sync --update, the push is refused: completed here, Todo at the source

## Rules that hold
TypeOK, ClaimExitMeansShared, DoneExitMeansRecorded, DoneExitMeansEvidence, OneCompletionComment, LocalModeSyncReadOnly, SyncShowsSource, NoDeadlock
