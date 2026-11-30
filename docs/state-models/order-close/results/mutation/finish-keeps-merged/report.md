# OrderClose

TLC reached 21 states and 20 steps. The chart draws 13 states and 13 arrows.
The chart does not draw 2 steps that stay in one chart state.

## CleanRunCloses breaks
The shortest path has 10 steps:
0. sealed: t1 in review in the order, Review at the source; t2 in review in the order, Review at the source
1. r1 starts: close --merged: merged: t1 in review in the order, Review at the source; t2 in review in the order, Review at the source; r1 at lookup t1
2. r1 reads t1 at the source: merged: t1 in review in the order, Review at the source; t2 in review in the order, Review at the source; r1 at complete t1
3. r1 completes t1: merged: t1 in review in the order, Done at the source; t2 in review in the order, Review at the source; r1 at comment t1
4. r1 comments on t1: merged: t1 in review in the order, Done at the source, 1 comment; t2 in review in the order, Review at the source; r1 at mark t1
5. r1 marks t1 done in the order: merged: t1 done in the order, Done at the source, 1 comment; t2 in review in the order, Review at the source; r1 at lookup t2
6. r1 reads t2 at the source: merged: t1 done in the order, Done at the source, 1 comment; t2 in review in the order, Review at the source; r1 at complete t2
7. r1 completes t2: merged: t1 done in the order, Done at the source, 1 comment; t2 in review in the order, Done at the source; r1 at comment t2
8. r1 comments on t2: merged: t1 done in the order, Done at the source, 1 comment; t2 in review in the order, Done at the source, 1 comment; r1 at mark t2
9. r1 marks t2 done in the order: merged: t1 done in the order, Done at the source, 1 comment; t2 done in the order, Done at the source, 1 comment; r1 at finish
10. r1 finishes: merged: t1 done in the order, Done at the source, 1 comment; t2 done in the order, Done at the source, 1 comment

## Rules that hold
TypeOK, DoneInOrderIsDoneAtSource, OneOrderComment, ReturnedUntouched, OnlyWriterCloses
