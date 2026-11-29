# CycleCache

TLC reached 10 states and 14 steps. The chart draws 7 states and 10 arrows.
The chart does not draw 1 steps that stay in one chart state.
The view hides 3 steps, so the chart does not draw them.

## ExclusiveClaim breaks
The shortest path has 4 steps:
0. t1 to do here, Todo at the source / t2 to do here, Todo at the source
1. p1 starts and reads cycle.toon: t1 to do here, Todo at the source / t2 to do here, Todo at the source / p1 has read cycle.toon
2. p1 (ttt claim) asks the source: t1 to do here, Todo at the source / t2 to do here, Todo at the source / p1 asked the source
3. machine 2 claims t1 from its own cycle.toon: t1 to do here, In Progress at the source / t2 to do here, Todo at the source / p1 asked the source
4. p1 (ttt claim) writes cycle.toon: t1 in progress here, In Progress at the source / t2 to do here, Todo at the source

## Rules that hold
TypeOK, NoLostLocalChange, SyncKeepsLocalWork, LookupFailureKeepsCache, NoDeadlock
