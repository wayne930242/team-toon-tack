# SyncMerge

TLC reached 15 states and 20 steps. The chart draws 10 states and 14 arrows.
The view hides 4 steps, so the chart does not draw them.

## NoLostLocalWrite breaks
The shortest path has 5 steps:
0. to do here (saw Todo), estimated / Todo at the source
1. ttt sync starts and reads cycle.toon: to do here (saw Todo), estimated / Todo at the source / sync has read cycle.toon
2. another ttt command writes the ticket: to do here (saw Todo) / Todo at the source / sync has read cycle.toon
3. nothing to push: to do here (saw Todo) / Todo at the source / sync has pushed
4. sync fetches the ticket: to do here (saw Todo) / Todo at the source / sync has fetched
5. sync writes cycle.toon: to do here (saw Todo), estimated / Todo at the source / synced

## Rules that hold
TypeOK, IntentKept, ClosedStaysClosed, NoDeadlock
