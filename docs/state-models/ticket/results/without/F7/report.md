# TicketStatus

TLC reached 704 states, more than the chart budget of 500, so the chart draws only the bug paths: 3 states and 3 arrows.

## SyncShowsSource breaks
The shortest path has 3 steps:
0. to do here, Todo at the source
1. ttt claim: in progress here, In Progress at the source
2. someone moves it to Todo: in progress here, Todo at the source
3. ttt sync: in progress here, Todo at the source

## Rules that hold
TypeOK, ClaimExitMeansShared, DoneExitMeansRecorded, DoneExitMeansEvidence, OneCompletionComment, UpdateReachesDoneTarget, LocalModeSyncReadOnly, LocalModeKeepsUnpushed, SyncFailureExits, NoDeadlock
