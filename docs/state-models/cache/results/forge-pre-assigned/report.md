# CycleCache

TLC reached 30 states and 49 steps. The chart draws 18 states and 34 arrows.
The view hides 9 steps, so the chart does not draw them.

## ExclusiveClaim breaks
The shortest path has 7 steps:
0. t1 to do here, Todo at the source / t2 to do here, Todo at the source / t1 assigned to m2
1. machine 2 (ttt claim) asks the source: t1 to do here, Todo at the source / t2 to do here, Todo at the source / machine 2 asked the source, t1 assigned to m2
2. p1 starts and reads cycle.toon: t1 to do here, Todo at the source / t2 to do here, Todo at the source / p1 has read cycle.toon, machine 2 asked the source, t1 assigned to m2
3. p1 (ttt claim) asks the source: t1 to do here, Todo at the source / t2 to do here, Todo at the source / p1 asked the source, machine 2 asked the source, t1 assigned to m2
4. machine 2 (ttt claim) adds the label and itself: t1 to do here, In Progress at the source / t2 to do here, Todo at the source / p1 asked the source, machine 2 wrote its claim, t1 assigned to m2
5. machine 2 (ttt claim) reads the issue again: t1 to do here, In Progress at the source / t2 to do here, Todo at the source / p1 asked the source, t1 assigned to m2
6. p1 (ttt claim) writes cycle.toon: t1 to do here, In Progress at the source / t2 to do here, Todo at the source / p1 wrote its claim, t1 assigned to p1, m2
7. p1 (ttt claim) reads the issue again: t1 in progress here, In Progress at the source / t2 to do here, Todo at the source / t1 assigned to p1, m2

## Rules that hold
TypeOK, NoLostLocalChange, SyncKeepsLocalWork, LookupFailureKeepsCache, NoDeadlock
