# SyncMerge

TLC reached 39 states and 59 steps. The chart draws 29 states and 44 arrows.
The view hides 11 steps, so the chart does not draw them.

## ClosedStaysClosed breaks
The shortest path has 3 steps:
0. in progress here (saw Todo) / Todo at the source
1. someone moves it to Done: in progress here (saw Todo) / Done at the source
2. ttt sync starts and reads cycle.toon: in progress here (saw Todo) / Done at the source / sync has read cycle.toon
3. sync --update pushes, reopening a closed ticket: in progress here (saw Todo) / In Progress at the source / sync has pushed

## Rules that hold
TypeOK, NoLostLocalWrite, IntentKept, NoDeadlock
