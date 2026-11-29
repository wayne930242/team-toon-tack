# TicketStatus

TLC reached 465 states and 1945 steps. The chart draws 20 states and 68 arrows.
The chart does not draw 710 steps that stay in one chart state.

## SyncFailureExits breaks
The shortest path has 1 step:
0. to do here, Todo at the source
1. ttt sync fails: to do here, Todo at the source

## DoneExitMeansRecorded breaks
The shortest path has 3 steps:
0. to do here, Todo at the source
1. ttt claim: in progress here, Todo at the source
2. ttt done writes the status and the comment: in progress here, Todo at the source, ttt done waiting to read back
3. ttt done reads the ticket back: to do here, Todo at the source

## LocalModeKeepsUnpushed breaks
The shortest path has 3 steps:
0. to do here, Todo at the source
1. ttt claim: in progress here, Todo at the source
2. ttt order review: in review here, Todo at the source
3. ttt sync: to do here, Todo at the source

## LocalModeSyncReadOnly breaks
The shortest path has 3 steps:
0. to do here, Todo at the source
1. ttt claim: in progress here, Todo at the source
2. ttt status --set completed: completed here, Todo at the source
3. ttt sync: completed here, Testing at the source

## UpdateReachesDoneTarget breaks
The shortest path has 3 steps:
0. to do here, Todo at the source
1. ttt claim: in progress here, Todo at the source
2. ttt status --set completed: completed here, Todo at the source
3. ttt sync --update: in review here, Testing at the source

## Rules that hold
TypeOK, ClaimExitMeansShared, DoneExitMeansEvidence, OneCompletionComment, SyncShowsSource, NoDeadlock
