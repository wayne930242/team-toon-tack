# CycleCache

TLC reached 23 states and 32 steps. The chart draws 18 states and 26 arrows.
The view hides 4 steps, so the chart does not draw them.

## NoLostLocalChange breaks
The shortest path has 6 steps:
0. t1 to do here, Todo at the source / t2 to do here, Todo at the source
1. p2 starts and reads cycle.toon: t1 to do here, Todo at the source / t2 to do here, Todo at the source / p2 has read cycle.toon
2. p2 (ttt claim) asks the source: t1 to do here, Todo at the source / t2 to do here, Todo at the source / p2 asked the source
3. p1 starts and reads cycle.toon: t1 to do here, Todo at the source / t2 to do here, Todo at the source / p1 has read cycle.toon, p2 asked the source
4. p1 (ttt claim) asks the source: t1 to do here, Todo at the source / t2 to do here, Todo at the source / p1 asked the source, p2 asked the source
5. p1 (ttt claim) writes cycle.toon: t1 in progress here, In Progress at the source / t2 to do here, Todo at the source / p2 asked the source
6. p2 (ttt claim) writes cycle.toon: t1 to do here, In Progress at the source / t2 in progress here, In Progress at the source

## Rules that hold
TypeOK, ExclusiveClaim, SyncKeepsLocalWork, LookupFailureKeepsCache, NoDeadlock
