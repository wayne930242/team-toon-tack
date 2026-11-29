# SyncMerge

TLC reached 59 states and 96 steps. The chart draws 33 states and 64 arrows.
The view hides 19 steps, so the chart does not draw them.

## IntentKept breaks
The shortest path has 5 steps:
0. completed here (saw In Progress) / In Progress at the source
1. someone moves it to Backlog: completed here (saw In Progress) / Backlog at the source
2. ttt sync starts and reads cycle.toon: completed here (saw In Progress) / Backlog at the source / sync has read cycle.toon
3. the source refuses the push: completed here (saw In Progress) / Backlog at the source / sync has pushed
4. sync fetches the ticket: completed here (saw In Progress) / Backlog at the source / sync has fetched
5. sync writes cycle.toon: to do here (saw Backlog) / Backlog at the source / synced

## Rules that hold
TypeOK, NoLostLocalWrite, ClosedStaysClosed, NoDeadlock
