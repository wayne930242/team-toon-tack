# OrderTransfer

TLC reached 1,175 states, more than the chart budget of 500, so the chart draws only the bug paths: 5 states and 6 arrows.

## SingleWriter breaks
The shortest path has 3 steps:
0. A writes / B has no copy
1. A exports --handoff: A read-only / B has no copy
2. A imports a block: A writes / B has no copy
3. B imports a block: A writes / B writes

## NoLostWrite breaks
The shortest path has 5 steps:
0. A writes / B has no copy
1. A exports --handoff: A read-only / B has no copy
2. A imports a block: A writes / B has no copy
3. A changes the order: A writes holding w1 / B has no copy
4. A exports --handoff: A read-only holding w1 / B has no copy
5. A imports a block: A writes / B has no copy

## Rules that hold
TypeOK
