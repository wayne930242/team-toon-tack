# OrderClose

TLC reached 13 states and 16 steps. The chart draws 13 states and 16 arrows.

## DoneInOrderIsDoneAtSource breaks
The shortest path has 3 steps:
0. sealed: t1 in review in the order, In Progress at the source; t2 in review in the order, In Progress at the source
1. r1 starts: close --merged: merged: t1 in review in the order, In Progress at the source; t2 in review in the order, In Progress at the source; r1 at lookup t1
2. r1 reads t1 at the source: merged: t1 in review in the order, In Progress at the source; t2 in review in the order, In Progress at the source; r1 at mark t1
3. r1 marks t1 done in the order: merged: t1 done in the order, In Progress at the source; t2 in review in the order, In Progress at the source; r1 at lookup t2

## Rules that hold
TypeOK, OneOrderComment, ReturnedUntouched, CleanRunCloses, OnlyWriterCloses
