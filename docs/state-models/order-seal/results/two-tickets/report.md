# OrderSeal

TLC reached 20,863 states, more than the chart budget of 500, so the chart draws only the bug paths: 10 states and 9 arrows.

## SealMatchesHeads breaks
The shortest path has 4 steps:
0. open: t1 not in it; t2 not in it
1. ttt claim t1 --order: open: t1 in progress; t2 not in it
2. ttt order review t1: open: t1 in review; t2 not in it
3. ttt order seal: sealed gated on t1 none, t2 out: t1 in review; t2 not in it
4. ttt order set t1 --head: sealed gated on t1 none, t2 out: t1 in review @h0; t2 not in it

## SealMatchesBatch breaks
The shortest path has 4 steps:
0. open: t1 not in it; t2 not in it
1. ttt claim t1 --order: open: t1 in progress; t2 not in it
2. ttt order review t1: open: t1 in review; t2 not in it
3. ttt order seal: sealed gated on t1 none, t2 out: t1 in review; t2 not in it
4. ttt order drop t1: sealed gated on t1 none, t2 out: t1 dropped; t2 not in it

## ReviewFreshAfterSeal breaks
The shortest path has 4 steps:
0. open: t1 not in it; t2 not in it
1. ttt claim t1 --order: open: t1 in progress; t2 not in it
2. ttt order set t1 --head: open: t1 in progress @h0; t2 not in it
3. ttt order review t1: open: t1 in review @h0; t2 not in it
4. ttt order seal: sealed gated on t1 h0, t2 out: t1 in review @h0; t2 not in it

## MergeMatchesTickets breaks
The shortest path has 5 steps:
0. open: t1 not in it; t2 not in it
1. ttt claim t1 --order: open: t1 in progress; t2 not in it
2. ttt order review t1: open: t1 in review; t2 not in it
3. ttt order seal: sealed gated on t1 none, t2 out: t1 in review; t2 not in it
4. ttt order drop t1: sealed gated on t1 none, t2 out: t1 dropped; t2 not in it
5. the train merges; ttt order close --merged: merged: t1 dropped; t2 not in it

## Rules that hold
TypeOK, SealedBatchReviewed
