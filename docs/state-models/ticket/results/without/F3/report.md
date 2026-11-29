# TicketStatus

TLC reached 350 states and 1517 steps. The chart draws 20 states and 66 arrows.
The chart does not draw 657 steps that stay in one chart state.

## DoneExitMeansRecorded breaks
The shortest path has 3 steps:
0. to do here, Todo at the source
1. ttt claim: in progress here, Todo at the source
2. ttt done writes the status and the comment: in progress here, Todo at the source, ttt done waiting to read back
3. ttt done reads the ticket back: to do here, Todo at the source

## Rules that hold
TypeOK, ClaimExitMeansShared, DoneExitMeansEvidence, OneCompletionComment, UpdateReachesDoneTarget, LocalModeSyncReadOnly, LocalModeKeepsUnpushed, SyncFailureExits, SyncShowsSource, NoDeadlock
