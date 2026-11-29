# AuthToken

TLC reached 38 states and 52 steps. The chart draws 30 states and 48 arrows.

## OneMintPerRevocation breaks
The shortest path has 7 steps:
0. p1 starting: request 1 to send, request 2 to send
1. p1 reads the token cache: p1 token 1 (revoked): request 1 to send, request 2 to send
2. p1 sends a request: p1 token 1 (revoked): request 1 to send, request 2 sent
3. Linear answers p1: p1 token 1 (revoked): request 1 to send, request 2 got 401, waits for a new token
4. p1 sends a request: p1 token 1 (revoked): request 1 sent, request 2 got 401, waits for a new token
5. p1 gets a new token: p1 token 2: request 1 sent, request 2 replays
6. Linear answers p1: p1 token 2: request 1 got 401, waits for a new token, request 2 replays
7. p1 gets a new token: p1 token 3: request 1 replays, request 2 replays

## Rules that hold
NoSpuriousAuthFailure, HookLeavesForeign
