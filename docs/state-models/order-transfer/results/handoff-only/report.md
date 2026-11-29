# OrderTransfer

TLC reached 753 states, more than the chart budget of 500, so the chart draws only the bug paths: 9 states and 9 arrows.

## SingleWriter breaks
The shortest path has 3 steps:
0. A writes / B has no copy
1. A exports --handoff: A read-only / B has no copy
2. A imports a block: A writes / B has no copy
3. B imports a block: A writes / B writes

## NoLostWrite breaks
The shortest path has 8 steps:
0. A writes / B has no copy
1. A exports --handoff: A read-only / B has no copy
2. A imports a block: A writes / B has no copy
3. A changes the order: A writes holding w1 / B has no copy
4. A exports --handoff: A read-only holding w1 / B has no copy
5. B imports a block: A read-only holding w1 / B writes
6. B changes the order: A read-only holding w1 / B writes holding w2
7. B exports --handoff: A read-only holding w1 / B read-only holding w2
8. A imports a block: A writes holding w2 / B read-only holding w2

## Rules that hold
TypeOK
