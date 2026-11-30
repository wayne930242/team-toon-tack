# OrderTransfer

TLC reached 120 states and 200 steps. The chart draws 68 states and 106 arrows.
The chart does not draw 42 steps that stay in one chart state.

## TakeoverPossible breaks
The shortest path has 4 steps:
0. A writes / B has no copy
1. A exports --handoff --to-pr: A read-only / B has no copy / PR: A's rev 1 handoff
2. B imports --from-pr: A read-only / B writes / PR: A's rev 1 handoff
3. B exports --handoff --to-pr: A read-only / B read-only / PR: B's rev 3 handoff
4. A exports --to-pr (no --handoff): A read-only / B read-only / PR: A's rev 1 handoff

## Rules that hold
TypeOK, SingleWriter, NoLostWrite
