# OrderClose

TLC reached 11 states and 10 steps. The chart draws 11 states and 10 arrows.

## ReturnedUntouched breaks
The shortest path has 7 steps:
0. sealed: t1 in review in the order, Review at the source; t2 returned in the order, In Progress at the source
1. r1 starts: close --merged: merged: t1 in review in the order, Review at the source; t2 returned in the order, In Progress at the source; r1 at lookup t1
2. r1 reads t1 at the source: merged: t1 in review in the order, Review at the source; t2 returned in the order, In Progress at the source; r1 at complete t1
3. r1 completes t1: merged: t1 in review in the order, Done at the source; t2 returned in the order, In Progress at the source; r1 at comment t1
4. r1 comments on t1: merged: t1 in review in the order, Done at the source, 1 comment; t2 returned in the order, In Progress at the source; r1 at mark t1
5. r1 marks t1 done in the order: merged: t1 done in the order, Done at the source, 1 comment; t2 returned in the order, In Progress at the source; r1 at lookup t2
6. r1 reads t2 at the source: merged: t1 done in the order, Done at the source, 1 comment; t2 returned in the order, In Progress at the source; r1 at complete t2
7. r1 completes t2: merged: t1 done in the order, Done at the source, 1 comment; t2 returned in the order, Done at the source; r1 at comment t2

## Rules that hold
TypeOK, DoneInOrderIsDoneAtSource, OneOrderComment, CleanRunCloses, OnlyWriterCloses
