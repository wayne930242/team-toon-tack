# OrderClose

TLC reached 22 states and 23 steps. The chart draws 14 states and 16 arrows.

## OnlyWriterCloses breaks
The shortest path has 1 step:
0. sealed: t1 in review in the order, Review at the source; t2 in review in the order, Review at the source
1. someone runs ttt done t1: sealed: t1 in review in the order, Done at the source; t2 in review in the order, Review at the source

## Rules that hold
TypeOK, DoneInOrderIsDoneAtSource, OneOrderComment, ReturnedUntouched, CleanRunCloses
