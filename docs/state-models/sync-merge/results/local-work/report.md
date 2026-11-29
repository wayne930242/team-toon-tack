# SyncMerge

TLC reached 192 states and 363 steps. The chart draws 67 states and 178 arrows.
The view hides 73 steps, so the chart does not draw them.

## ClosedStaysClosed breaks
The shortest path has 3 steps:
0. in progress here (saw Todo) / Todo at the source
1. someone moves it to Done: in progress here (saw Todo) / Done at the source
2. ttt sync starts and reads cycle.toon: in progress here (saw Todo) / Done at the source / sync has read cycle.toon
3. sync --update pushes, reopening a closed ticket: in progress here (saw Todo) / In Progress at the source / sync has pushed

## IntentKept breaks
The shortest path has 5 steps:
0. in progress here (saw Todo) / Todo at the source
1. someone moves it to Backlog: in progress here (saw Todo) / Backlog at the source
2. ttt sync starts and reads cycle.toon: in progress here (saw Todo) / Backlog at the source / sync has read cycle.toon
3. the source refuses the push: in progress here (saw Todo) / Backlog at the source / sync has pushed
4. sync fetches the ticket: in progress here (saw Todo) / Backlog at the source / sync has fetched
5. sync writes cycle.toon: to do here (saw Backlog) / Backlog at the source / synced

## Rules that hold
TypeOK, NoLostLocalWrite, NoDeadlock
