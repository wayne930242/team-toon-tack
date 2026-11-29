# AuthToken

TLC reached 11 states and 14 steps. The chart draws 6 states and 6 arrows.
The chart does not draw 4 steps that stay in one chart state.

## HookLeavesForeign breaks
The shortest path has 2 steps:
0. p1 starting: request 1 to send
1. p1 reads the token cache: p1 token 1 (revoked): request 1 to send
2. another client's request passes the hook: p1 token 1 (revoked): request 1 to send

## Rules that hold
NoSpuriousAuthFailure, OneMintPerRevocation
