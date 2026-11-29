# OrderSeal

TLC reached 3,489 states, more than the chart budget of 500, so the chart draws only the bug paths: 6 states and 5 arrows.

## SealedBatchReviewed breaks
The shortest path has 4 steps:
0. open: t1 not in it; t2 not in it
1. ttt claim t1 --order: open: t1 in progress; t2 not in it
2. ttt order review t1: open: t1 in review; t2 not in it
3. ttt order seal: sealed gated on t1 none, t2 out: t1 in review; t2 not in it
4. ttt order rework t1: sealed gated on t1 none, t2 out: t1 in progress; t2 not in it

## SealMatchesBatch breaks
The shortest path has 4 steps:
0. open: t1 not in it; t2 not in it
1. ttt claim t1 --order: open: t1 in progress; t2 not in it
2. ttt order review t1: open: t1 in review; t2 not in it
3. ttt order seal: sealed gated on t1 none, t2 out: t1 in review; t2 not in it
4. ttt order rework t1: sealed gated on t1 none, t2 out: t1 in progress; t2 not in it

## MergeMatchesTickets breaks
The shortest path has 5 steps:
0. open: t1 not in it; t2 not in it
1. ttt claim t1 --order: open: t1 in progress; t2 not in it
2. ttt order review t1: open: t1 in review; t2 not in it
3. ttt order seal: sealed gated on t1 none, t2 out: t1 in review; t2 not in it
4. ttt order rework t1: sealed gated on t1 none, t2 out: t1 in progress; t2 not in it
5. the train merges; ttt order close --merged: merged: t1 in progress; t2 not in it

## Rules that hold
TypeOK, SealMatchesHeads, ReviewFreshAfterSeal
