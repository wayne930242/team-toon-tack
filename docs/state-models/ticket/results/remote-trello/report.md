# TicketStatus

TLC reached 485 states and 2012 steps. The chart draws 20 states and 62 arrows.
The chart does not draw 914 steps that stay in one chart state.

## ClaimExitMeansShared breaks
The shortest path has 1 step:
0. to do here, Todo at the source
1. ttt claim, the source refuses: in progress here, Todo at the source

## SyncFailureExits breaks
The shortest path has 1 step:
0. to do here, Todo at the source
1. ttt sync fails: to do here, Todo at the source

## SyncShowsSource breaks
The shortest path has 2 steps:
0. to do here, Todo at the source
1. ttt claim, the source refuses: in progress here, Todo at the source
2. ttt sync: in progress here, Todo at the source

## DoneExitMeansEvidence breaks
The shortest path has 3 steps:
0. to do here, Todo at the source
1. ttt claim: in progress here, In Progress at the source
2. ttt done, the comment fails: in progress here, Done at the source, ttt done waiting to read back
3. ttt done reads the ticket back: completed here, Done at the source

## UpdateReachesDoneTarget breaks
The shortest path has 3 steps:
0. to do here, Todo at the source
1. ttt claim: in progress here, In Progress at the source
2. ttt status --set completed, the source refuses: completed here, In Progress at the source
3. ttt sync --update, the push is refused: completed here, In Progress at the source

## Rules that hold
TypeOK, DoneExitMeansRecorded, OneCompletionComment, LocalModeSyncReadOnly, LocalModeKeepsUnpushed, NoDeadlock
