# AuthToken

TLC reached 37 states and 51 steps. The chart draws 37 states and 51 arrows.

## OneMintPerRevocation breaks
The shortest path has 9 steps:
0. p1 starting: request 1 to send / p2 starting: request 1 to send
1. p2 reads the token cache: p1 starting: request 1 to send / p2 fetching a token: request 1 to send
2. p1 reads the token cache: p1 token 1: request 1 to send / p2 fetching a token: request 1 to send
3. p2 fetches a token: p1 token 1 (revoked): request 1 to send / p2 token 2: request 1 to send
4. p2 sends a request: p1 token 1 (revoked): request 1 to send / p2 token 2: request 1 sent
5. p1 sends a request: p1 token 1 (revoked): request 1 sent / p2 token 2: request 1 sent
6. Linear answers p1: p1 token 1 (revoked): request 1 got 401, waits for a new token / p2 token 2: request 1 sent
7. p1 gets a new token: p1 token 3: request 1 replays / p2 token 2 (revoked): request 1 sent
8. Linear answers p2: p1 token 3: request 1 replays / p2 token 2 (revoked): request 1 got 401, waits for a new token
9. p2 gets a new token: p1 token 3 (revoked): request 1 replays / p2 token 4: request 1 replays

## NoSpuriousAuthFailure breaks
The shortest path has 10 steps:
0. p1 starting: request 1 to send / p2 starting: request 1 to send
1. p2 reads the token cache: p1 starting: request 1 to send / p2 fetching a token: request 1 to send
2. p1 reads the token cache: p1 token 1: request 1 to send / p2 fetching a token: request 1 to send
3. p2 fetches a token: p1 token 1 (revoked): request 1 to send / p2 token 2: request 1 to send
4. p2 sends a request: p1 token 1 (revoked): request 1 to send / p2 token 2: request 1 sent
5. p1 sends a request: p1 token 1 (revoked): request 1 sent / p2 token 2: request 1 sent
6. Linear answers p1: p1 token 1 (revoked): request 1 got 401, waits for a new token / p2 token 2: request 1 sent
7. p1 gets a new token: p1 token 3: request 1 replays / p2 token 2 (revoked): request 1 sent
8. Linear answers p2: p1 token 3: request 1 replays / p2 token 2 (revoked): request 1 got 401, waits for a new token
9. p2 gets a new token: p1 token 3 (revoked): request 1 replays / p2 token 4: request 1 replays
10. p1 replays the request: p1 token 3 (revoked): request 1 failed: token rejected after refresh / p2 token 4: request 1 replays

## Rules that hold
HookLeavesForeign
