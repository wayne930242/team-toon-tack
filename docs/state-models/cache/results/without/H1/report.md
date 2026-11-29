# CycleCache

TLC reached 516 states, more than the chart budget of 500, so the chart draws only the bug paths: 13 states and 12 arrows.

## ExclusiveClaim breaks
The shortest path has 12 steps:
0. t1 to do here, Todo at the source / t2 to do here, Todo at the source
1. p1 starts and reads cycle.toon: t1 to do here, Todo at the source / t2 to do here, Todo at the source / p1 has read cycle.toon
2. p1 (ttt claim) asks the source: t1 to do here, Todo at the source / t2 to do here, Todo at the source / p1 asked the source
3. p2 starts and reads cycle.toon: t1 to do here, Todo at the source / t2 to do here, Todo at the source / p1 asked the source, p2 has read cycle.toon
4. p2 (ttt claim) asks the source: t1 to do here, Todo at the source / t2 to do here, Todo at the source / p1 asked the source, p2 asked the source
5. p1 (ttt claim) writes cycle.toon: t1 to do here, In Progress at the source / t2 to do here, Todo at the source / p1 wrote its claim, p2 asked the source, t1 assigned to p1
6. p1 (ttt claim) reads the issue again: t1 in progress here, In Progress at the source / t2 to do here, Todo at the source / p1 fetched, p2 asked the source, t1 assigned to p1
7. p2 (ttt claim) writes cycle.toon: t1 in progress here, In Progress at the source / t2 to do here, Todo at the source / p1 fetched, p2 wrote its claim, t1 assigned to p1, p2
8. Release: t1 to do here, Todo at the source / t2 to do here, Todo at the source / p2 wrote its claim
9. p2 (ttt claim) reads the issue again: t1 in progress here, Todo at the source / t2 to do here, Todo at the source
10. machine 2 (ttt claim) asks the source: t1 in progress here, Todo at the source / t2 to do here, Todo at the source / machine 2 asked the source
11. machine 2 (ttt claim) adds the label and itself: t1 in progress here, In Progress at the source / t2 to do here, Todo at the source / machine 2 wrote its claim, t1 assigned to m2
12. machine 2 (ttt claim) reads the issue again: t1 in progress here, In Progress at the source / t2 to do here, Todo at the source / t1 assigned to m2

## Rules that hold
TypeOK, NoLostLocalChange, SyncKeepsLocalWork, LookupFailureKeepsCache, NoDeadlock
