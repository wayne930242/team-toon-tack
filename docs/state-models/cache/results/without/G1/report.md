# CycleCache

TLC reached 28 states and 47 steps. The chart draws 20 states and 35 arrows.
The view hides 8 steps, so the chart does not draw them.

## ExclusiveClaim breaks
The shortest path has 7 steps:
0. t1 to do here, Todo at the source / t2 to do here, Todo at the source
1. machine 2 (ttt claim) asks the source: t1 to do here, Todo at the source / t2 to do here, Todo at the source / machine 2 asked the source
2. p1 starts and reads cycle.toon: t1 to do here, Todo at the source / t2 to do here, Todo at the source / p1 has read cycle.toon, machine 2 asked the source
3. p1 (ttt claim) asks the source: t1 to do here, Todo at the source / t2 to do here, Todo at the source / p1 asked the source, machine 2 asked the source
4. p1 (ttt claim) writes cycle.toon: t1 to do here, In Progress at the source / t2 to do here, Todo at the source / p1 wrote its claim, machine 2 asked the source, t1 assigned to p1
5. p1 (ttt claim) reads the issue again: t1 in progress here, In Progress at the source / t2 to do here, Todo at the source / machine 2 asked the source, t1 assigned to p1
6. machine 2 (ttt claim) adds the label and itself: t1 in progress here, In Progress at the source / t2 to do here, Todo at the source / machine 2 wrote its claim, t1 assigned to p1, m2
7. machine 2 (ttt claim) reads the issue again: t1 in progress here, In Progress at the source / t2 to do here, Todo at the source / t1 assigned to p1, m2

## Rules that hold
TypeOK, NoLostLocalChange, SyncKeepsLocalWork, LookupFailureKeepsCache, NoDeadlock
