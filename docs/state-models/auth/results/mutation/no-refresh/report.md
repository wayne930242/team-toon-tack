# AuthToken

TLC reached 16 states and 24 steps. The chart draws 16 states and 24 arrows.

## NoSpuriousAuthFailure breaks
The shortest path has 3 steps:
0. p1 starting: request 1 to send / p2 starting: request 1 to send
1. p1 reads the token cache: p1 token 1 (revoked): request 1 to send / p2 starting: request 1 to send
2. p1 sends a request: p1 token 1 (revoked): request 1 sent / p2 starting: request 1 to send
3. Linear answers p1: p1 token 1 (revoked): request 1 failed: token rejected after refresh / p2 starting: request 1 to send

## Rules that hold
OneMintPerRevocation, HookLeavesForeign
