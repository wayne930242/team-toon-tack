# OrderSeal

TLC reached 10,208 states, more than the chart budget of 500, so the chart draws only the bug paths: 7 states and 6 arrows.

## ReviewFreshAfterSeal breaks
The shortest path has 5 steps:
0. open: t1 not in it; t2 not in it
1. ttt claim t1 --order: open: t1 in progress; t2 not in it
2. ttt order review t1: open: t1 in review; t2 not in it
3. ttt order seal: sealed gated on t1 none, t2 out: t1 in review; t2 not in it
4. the train merges; ttt order close --merged: merged: t1 in review; t2 not in it
5. ttt order set t1 --head: merged: t1 in review @h0; t2 not in it

## MergeMatchesTickets breaks
The shortest path has 5 steps:
0. open: t1 not in it; t2 not in it
1. ttt claim t1 --order: open: t1 in progress; t2 not in it
2. ttt order review t1: open: t1 in review; t2 not in it
3. ttt order seal: sealed gated on t1 none, t2 out: t1 in review; t2 not in it
4. the train merges; ttt order close --merged: merged: t1 in review; t2 not in it
5. ttt order drop t1: merged: t1 dropped; t2 not in it

## Rules that hold
TypeOK, SealedBatchReviewed, SealMatchesHeads, SealMatchesBatch
