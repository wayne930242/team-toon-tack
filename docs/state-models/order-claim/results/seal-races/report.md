# OrderClaim

TLC reached 10 states and 10 steps. The chart draws 10 states and 10 arrows.

## RefusedClaimTouchesNothing breaks
The shortest path has 4 steps:
0. order open, t1 Todo at the source, claim not started
1. claim checks the order: order open, t1 Todo at the source, claim checked the order
2. claim moves t1 to In Progress: order open, t1 In Progress at the source, claim moved t1 at the source
3. another session seals the order: order sealed, t1 In Progress at the source, claim moved t1 at the source
4. claim adds t1 to the order: order sealed, t1 In Progress at the source, claim exited (refused)

## Rules that hold
ClaimedIntoOrder
