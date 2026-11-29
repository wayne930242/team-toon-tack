# CycleCache

TLC reached 20 states and 29 steps. The chart draws 12 states and 22 arrows.
The view hides 3 steps, so the chart does not draw them.

## NoLostLocalChange breaks
The shortest path has 6 steps:
0. t1 to do here, Todo at the source / t2 to do here, Todo at the source
1. p2 starts and reads cycle.toon: t1 to do here, Todo at the source / t2 to do here, Todo at the source / p2 has read cycle.toon
2. p1 starts and reads cycle.toon: t1 to do here, Todo at the source / t2 to do here, Todo at the source / p1 has read cycle.toon, p2 has read cycle.toon
3. p1 (ttt claim) asks the source: t1 to do here, Todo at the source / t2 to do here, Todo at the source / p1 asked the source, p2 has read cycle.toon
4. p1 (ttt claim) writes cycle.toon: t1 in progress here, Todo at the source / t2 to do here, Todo at the source / p2 has read cycle.toon
5. p2 (ttt sync) fetches the source: t1 in progress here, Todo at the source / t2 to do here, Todo at the source / p2 fetched
6. p2 (ttt sync) writes cycle.toon: t1 to do here, Todo at the source / t2 to do here, Todo at the source

## Rules that hold
TypeOK, ExclusiveClaim, SyncKeepsLocalWork, LookupFailureKeepsCache, NoDeadlock
