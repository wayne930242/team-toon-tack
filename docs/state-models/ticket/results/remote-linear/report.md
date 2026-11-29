# TicketStatus

TLC reached 1,620 states, more than the chart budget of 500, so the chart draws only the bug paths: 8 states and 10 arrows.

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
3. ttt sync --update: in review here, Testing at the source

## OneCompletionComment breaks
The shortest path has 4 steps:
0. to do here, Todo at the source
1. ttt claim: in progress here, In Progress at the source
2. ttt done writes the status and the comment: in progress here, Done at the source, ttt done waiting to read back
3. ttt done, the read-back fails: in progress here, Done at the source
4. ttt done writes the status and the comment: in progress here, Done at the source, ttt done waiting to read back

## Rules that hold
TypeOK, DoneExitMeansRecorded, LocalModeSyncReadOnly, LocalModeKeepsUnpushed, NoDeadlock
