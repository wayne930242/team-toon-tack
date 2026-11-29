# SyncMerge

TLC reached 14 states and 18 steps. The chart draws 9 states and 12 arrows.
The view hides 3 steps, so the chart does not draw them.

## NoLostLocalWrite breaks
The shortest path has 5 steps:
0. to do here (saw Backlog) / Backlog at the source
1. ttt sync starts and reads cycle.toon: to do here (saw Backlog) / Backlog at the source / sync has read cycle.toon
2. another ttt command writes the ticket: to do here (saw Backlog), estimated / Backlog at the source / sync has read cycle.toon
3. nothing to push: to do here (saw Backlog), estimated / Backlog at the source / sync has pushed
4. the fetch leaves the ticket out: to do here (saw Backlog), estimated / Backlog at the source / sync has fetched
5. sync writes cycle.toon: not cached / Backlog at the source / synced

## Rules that hold
TypeOK, IntentKept, ClosedStaysClosed, NoDeadlock
