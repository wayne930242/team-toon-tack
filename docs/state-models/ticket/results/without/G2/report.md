# TicketStatus

TLC reached 1,118 states, more than the chart budget of 500, so the chart draws only the bug paths: 4 states and 3 arrows.

## ClaimExitMeansShared breaks
The shortest path has 3 steps:
0. to do here, Todo at the source
1. ttt claim adds the in-progress label: to do here, In Progress at the source, ttt claim added the label
2. ttt claim, the claimer is dropped: to do here, In Progress at the source, ttt claim waiting to read back
3. ttt claim reads the ticket back: in progress here, In Progress at the source

## Rules that hold
TypeOK, DoneExitMeansRecorded, DoneExitMeansEvidence, OneCompletionComment, UpdateReachesDoneTarget, LocalModeSyncReadOnly, LocalModeKeepsUnpushed, SyncFailureExits, SyncShowsSource, NoDeadlock
