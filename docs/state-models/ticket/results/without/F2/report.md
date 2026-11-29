# TicketStatus

TLC reached 371 states and 1482 steps. The chart draws 20 states and 47 arrows.
The chart does not draw 676 steps that stay in one chart state.

## DoneExitMeansEvidence breaks
The shortest path has 3 steps:
0. to do here, Todo at the source
1. ttt claim: in progress here, In Progress at the source
2. ttt done, the comment fails: in progress here, Done at the source, ttt done waiting to read back
3. ttt done reads the ticket back: completed here, Done at the source

## OneCompletionComment breaks
The shortest path has 6 steps:
0. to do here, Todo at the source
1. ttt claim: in progress here, In Progress at the source
2. ttt done writes the status and the comment: in progress here, Done at the source, ttt done waiting to read back
3. ttt done reads the ticket back: completed here, Done at the source
4. someone moves it to InProgress: completed here, In Progress at the source
5. ttt sync: in progress here, In Progress at the source
6. ttt done writes the status and the comment: in progress here, Done at the source, ttt done waiting to read back

## Rules that hold
TypeOK, ClaimExitMeansShared, DoneExitMeansRecorded, UpdateReachesDoneTarget, LocalModeSyncReadOnly, LocalModeKeepsUnpushed, SyncFailureExits, SyncShowsSource, NoDeadlock
