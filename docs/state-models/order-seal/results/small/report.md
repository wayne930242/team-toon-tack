# OrderSeal

TLC reached 63 states and 103 steps. The chart draws 49 states and 87 arrows.
The chart does not draw 3 steps that stay in one chart state.

## SealMatchesBatch breaks
The shortest path has 4 steps:
0. open: t1 not in it
1. ttt claim t1 --order: open: t1 in progress
2. ttt order review t1: open: t1 in review
3. ttt order seal: sealed gated on t1 none: t1 in review
4. ttt order drop t1: sealed gated on t1 none: t1 dropped

## SealMatchesHeads breaks
The shortest path has 4 steps:
0. open: t1 not in it
1. ttt claim t1 --order: open: t1 in progress
2. ttt order review t1: open: t1 in review
3. ttt order seal: sealed gated on t1 none: t1 in review
4. ttt order set t1 --head: sealed gated on t1 none: t1 in review @h0

## ReviewFreshAfterSeal breaks
The shortest path has 4 steps:
0. open: t1 not in it
1. ttt claim t1 --order: open: t1 in progress
2. ttt order review t1: open: t1 in review
3. ttt order set t1 --head: open: t1 in review @h0
4. ttt order seal: sealed gated on t1 h0: t1 in review @h0

## MergeMatchesTickets breaks
The shortest path has 5 steps:
0. open: t1 not in it
1. ttt claim t1 --order: open: t1 in progress
2. ttt order review t1: open: t1 in review
3. ttt order seal: sealed gated on t1 none: t1 in review
4. ttt order drop t1: sealed gated on t1 none: t1 dropped
5. the train merges; ttt order close --merged: merged: t1 dropped

## Rules that hold
TypeOK, SealedBatchReviewed
