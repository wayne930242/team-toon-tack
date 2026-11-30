# OrderClose

TLC reached 519 states, more than the chart budget of 500, so the chart draws only the bug paths: 10 states and 9 arrows.

## OneOrderComment breaks
The shortest path has 9 steps:
0. sealed: t1 in review in the order, Review at the source; t2 in review in the order, Review at the source
1. r1 starts: close --merged: merged: t1 in review in the order, Review at the source; t2 in review in the order, Review at the source; r1 at lookup t1
2. r1 reads t1 at the source: merged: t1 in review in the order, Review at the source; t2 in review in the order, Review at the source; r1 at complete t1
3. r1 completes t1: merged: t1 in review in the order, Done at the source; t2 in review in the order, Review at the source; r1 at comment t1
4. r1 comments on t1: merged: t1 in review in the order, Done at the source, 1 comment; t2 in review in the order, Review at the source; r1 at mark t1
5. r1 dies: merged: t1 in review in the order, Done at the source, 1 comment; t2 in review in the order, Review at the source
6. r1 starts: close --merged: merged: t1 in review in the order, Done at the source, 1 comment; t2 in review in the order, Review at the source; r1 at lookup t1
7. r1 reads t1 at the source: merged: t1 in review in the order, Done at the source, 1 comment; t2 in review in the order, Review at the source; r1 at complete t1
8. r1 completes t1: merged: t1 in review in the order, Done at the source, 1 comment; t2 in review in the order, Review at the source; r1 at comment t1
9. r1 comments on t1: merged: t1 in review in the order, Done at the source, 2 comments; t2 in review in the order, Review at the source; r1 at mark t1

## Rules that hold
TypeOK, DoneInOrderIsDoneAtSource, ReturnedUntouched, CleanRunCloses, OnlyWriterCloses
