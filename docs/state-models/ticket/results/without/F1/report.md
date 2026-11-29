# TicketStatus

TLC reached 939 states, more than the chart budget of 500, so the chart draws only the bug paths: 2 states and 1 arrows.

## ClaimExitMeansShared breaks
The shortest path has 1 step:
0. to do here, Todo at the source
1. ttt claim, the source refuses: in progress here, Todo at the source

## Rules that hold
TypeOK, DoneExitMeansRecorded, DoneExitMeansEvidence, OneCompletionComment, UpdateReachesDoneTarget, LocalModeSyncReadOnly, LocalModeKeepsUnpushed, SyncFailureExits, SyncShowsSource, NoDeadlock
