# OrderTransfer

TLC reached 3,063 states, more than the chart budget of 500, so the chart draws only the bug paths: 7 states and 7 arrows.

## NoLostWrite breaks
The shortest path has 4 steps:
0. A writes / B has no copy
1. A exports --handoff: A read-only / B has no copy
2. B imports a block: A read-only / B writes
3. B changes the order: A read-only / B writes holding w1
4. B imports a block with --force: A read-only / B writes

## SingleWriter breaks
The shortest path has 5 steps:
0. A writes / B has no copy
1. A exports --handoff: A read-only / B has no copy
2. B imports a block: A read-only / B writes
3. B exports --handoff: A read-only / B read-only
4. A imports a block: A writes / B read-only
5. B imports a block with --force: A writes / B writes

## Rules that hold
TypeOK
