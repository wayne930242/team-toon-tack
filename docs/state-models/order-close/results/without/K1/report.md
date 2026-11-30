# OrderClose

TLC reached 291 states and 496 steps. The chart draws 186 states and 352 arrows.

## OneOrderComment breaks
The shortest path has 8 steps:
0. sealed: t1 in review in the order, Review at the source; t2 in review in the order, Review at the source
1. r2 starts: close --merged: merged: t1 in review in the order, Review at the source; t2 in review in the order, Review at the source; r2 at lookup t1
2. r2 reads t1 at the source: merged: t1 in review in the order, Review at the source; t2 in review in the order, Review at the source; r2 at complete t1
3. r2 completes t1: merged: t1 in review in the order, Done at the source; t2 in review in the order, Review at the source; r2 at comment t1
4. r1 starts: close --merged: merged: t1 in review in the order, Done at the source; t2 in review in the order, Review at the source; r1 at lookup t1, r2 at comment t1
5. r1 reads t1 at the source: merged: t1 in review in the order, Done at the source; t2 in review in the order, Review at the source; r1 at complete t1, r2 at comment t1
6. r2 comments on t1: merged: t1 in review in the order, Done at the source, 1 comment; t2 in review in the order, Review at the source; r1 at complete t1, r2 at mark t1
7. r1 completes t1: merged: t1 in review in the order, Done at the source, 1 comment; t2 in review in the order, Review at the source; r1 at comment t1, r2 at mark t1
8. r1 comments on t1: merged: t1 in review in the order, Done at the source, 2 comments; t2 in review in the order, Review at the source; r1 at mark t1, r2 at mark t1

## Rules that hold
TypeOK, DoneInOrderIsDoneAtSource, ReturnedUntouched, CleanRunCloses, OnlyWriterCloses
