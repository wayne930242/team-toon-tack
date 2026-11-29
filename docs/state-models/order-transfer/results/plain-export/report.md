# OrderTransfer

TLC reached 670 states, more than the chart budget of 500, so the chart draws only the bug paths: 7 states and 7 arrows.

## SingleWriter breaks
The shortest path has 2 steps:
0. A writes / B has no copy
1. A exports a copy (no --handoff): A writes / B has no copy
2. B imports a block: A writes / B writes

## NoLostWrite breaks
The shortest path has 6 steps:
0. A writes / B has no copy
1. A exports a copy (no --handoff): A writes / B has no copy
2. A changes the order: A writes holding w1 / B has no copy
3. A exports --handoff: A read-only holding w1 / B has no copy
4. B imports a block: A read-only holding w1 / B writes
5. B exports --handoff: A read-only holding w1 / B read-only
6. A imports a block: A writes / B read-only

## Rules that hold
TypeOK
