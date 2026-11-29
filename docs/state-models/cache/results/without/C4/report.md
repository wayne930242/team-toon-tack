# CycleCache

TLC reached 18 states and 24 steps. The chart draws 12 states and 18 arrows.
The view hides 4 steps, so the chart does not draw them.

## LookupFailureKeepsCache breaks
The shortest path has 2 steps:
0. t1 to do here, Todo at the source / t2 to do here, Todo at the source
1. p2 starts and reads cycle.toon: t1 to do here, Todo at the source / t2 to do here, Todo at the source / p2 has read cycle.toon
2. p2 (ttt sync t1) lookup fails: t1 not cached here, Todo at the source / t2 to do here, Todo at the source

## Rules that hold
TypeOK, NoLostLocalChange, ExclusiveClaim, SyncKeepsLocalWork, NoDeadlock
