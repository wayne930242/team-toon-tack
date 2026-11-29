# CycleCache

TLC reached 36 states and 55 steps. The chart draws 18 states and 31 arrows.
The view hides 10 steps, so the chart does not draw them.

## NoLostLocalChange breaks
The shortest path has 6 steps:
0. t1 to do here, Todo at the source / t2 to do here, Todo at the source
1. p2 starts and reads cycle.toon: t1 to do here, Todo at the source / t2 to do here, Todo at the source / p2 has read cycle.toon
2. p1 starts and reads cycle.toon: t1 to do here, Todo at the source / t2 to do here, Todo at the source / p1 has read cycle.toon, p2 has read cycle.toon
3. p1 (ttt claim) asks the source: t1 to do here, Todo at the source / t2 to do here, Todo at the source / p1 asked the source, p2 has read cycle.toon
4. p2 (ttt sync) fetches the source: t1 to do here, Todo at the source / t2 to do here, Todo at the source / p1 asked the source, p2 fetched
5. p1 (ttt claim) writes cycle.toon: t1 in progress here, In Progress at the source / t2 to do here, Todo at the source / p2 fetched
6. p2 (ttt sync) writes cycle.toon: t1 to do here, In Progress at the source / t2 to do here, Todo at the source

## SyncKeepsLocalWork breaks
The shortest path has 7 steps:
0. t1 to do here, Todo at the source / t2 to do here, Todo at the source
1. p1 starts and reads cycle.toon: t1 to do here, Todo at the source / t2 to do here, Todo at the source / p1 has read cycle.toon
2. p1 (ttt claim) asks the source: t1 to do here, Todo at the source / t2 to do here, Todo at the source / p1 asked the source
3. p1 (ttt claim) writes cycle.toon: t1 in progress here, In Progress at the source / t2 to do here, Todo at the source
4. someone sends t1 to review: t1 in progress here, Review at the source / t2 to do here, Todo at the source
5. p2 starts and reads cycle.toon: t1 in progress here, Review at the source / t2 to do here, Todo at the source / p2 has read cycle.toon
6. p2 (ttt sync) fetches the source: t1 in progress here, Review at the source / t2 to do here, Todo at the source / p2 fetched
7. p2 (ttt sync) writes cycle.toon: t1 not cached here, Review at the source / t2 to do here, Todo at the source

## Rules that hold
TypeOK, ExclusiveClaim, LookupFailureKeepsCache, NoDeadlock
