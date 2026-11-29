---- MODULE AuthToken ----
\* The Linear OAuth client_credentials token (scripts/lib/linear-auth.ts):
\* ttt processes that share the app, the token cache file (one per client id
\* and scope), Linear's token endpoint, and the fetch hook that refetches the
\* token once on a 401 and replays the request.
\*
\* Linear (linear.app/developers/oauth-2-0-authentication, 2026-11): tokens of
\* one app coexist when they carry the same scopes; requesting different
\* scopes revokes the app's existing app-actor tokens; tokens can be revoked
\* before expiry (secret rotation, cleanup). Expiry by time is left out.
EXTENDS Naturals, FiniteSets

CONSTANTS
  Procs,          \* ttt processes, e.g. {"p1"} or {"p1", "p2"}
  SameScope,      \* BOOLEAN: every process asks for the same LINEAR_OAUTH_SCOPE
  Burst,          \* BOOLEAN: p1 has two requests in flight at once (Promise.all)
  CacheFails,     \* BOOLEAN: writing the cache file can fail
  StaleCache,     \* BOOLEAN: the cache starts with a token Linear has revoked
  MaxTokens,      \* bound on tokens minted
  Fixes,          \* {} today; "A1": a 401 for a token older than the active one replays with the active one
  Mutations       \* {} normally; wrong code to show a rule is checked: "hook-takes-all"
                  \* (the hook rewrites every Linear request), "no-refresh" (a 401 fails at once)

Scope(p) == IF SameScope \/ p = "p1" THEN "rw" ELSE "r"
Scopes == {"rw", "r"}
Reqs(p) == IF Burst /\ p = "p1" THEN {1, 2} ELSE {1}

VARIABLES
  tokScope,   \* token id -> its scope (token 1 is the one already in the cache)
  valid,      \* token ids Linear accepts
  cache,      \* scope -> token id in that cache file (0: none)
  active,     \* process -> activeToken (0: none yet)
  inflight,   \* process -> a token request in flight (refreshInFlight)
  req,        \* [p][i] -> "new" | "sent" | "wait" | "retry" | "ok" | "failed" | "none"
  used,       \* [p][i] -> the token the request was sent with
  mints,      \* process -> tokens it minted
  pc,         \* process -> "start" | "minting" | "run"
  foreign     \* the hook rewrote a request that carried another credential

vars == <<tokScope, valid, cache, active, inflight, req, used, mints, pc, foreign>>

Init ==
  /\ tokScope = [k \in 1..MaxTokens |-> "rw"]
  /\ valid = IF StaleCache THEN {} ELSE {1}
  /\ cache = [s \in Scopes |-> IF s = "rw" THEN 1 ELSE 0]
  /\ active = [p \in Procs |-> 0]
  /\ inflight = [p \in Procs |-> FALSE]
  /\ req = [p \in Procs |-> [i \in 1..2 |-> IF i \in Reqs(p) THEN "new" ELSE "none"]]
  /\ used = [p \in Procs |-> [i \in 1..2 |-> 0]]
  /\ mints = [p \in Procs |-> 0]
  /\ pc = [p \in Procs |-> "start"]
  /\ foreign = FALSE

Minted == 1 + Cardinality({<<p, n>> \in Procs \X (1..MaxTokens) : n <= mints[p]})

\* Linear issues token k for scope s, revoking the app's tokens of other scopes.
Issue(k, s) ==
  /\ tokScope' = [tokScope EXCEPT ![k] = s]
  /\ valid' = {j \in valid : tokScope[j] = s} \cup {k}

\* prepareLinearAuth: the cached token for this scope, else fetch one.
Prepare(p) ==
  /\ pc[p] = "start"
  /\ IF cache[Scope(p)] # 0
       THEN /\ active' = [active EXCEPT ![p] = cache[Scope(p)]]
            /\ pc' = [pc EXCEPT ![p] = "run"]
       ELSE /\ pc' = [pc EXCEPT ![p] = "minting"] /\ UNCHANGED active
  /\ UNCHANGED <<tokScope, valid, cache, inflight, req, used, mints, foreign>>

\* fetchClientCredentialsToken: mint, then write the cache (a failed write
\* is a warning; the token is still used, bf63d63).
MintFor(p, cacheOk) ==
  LET k == Minted + 1 IN
  /\ k <= MaxTokens
  /\ Issue(k, Scope(p))
  /\ cache' = IF cacheOk THEN [cache EXCEPT ![Scope(p)] = k] ELSE cache
  /\ active' = [active EXCEPT ![p] = k]
  /\ mints' = [mints EXCEPT ![p] = @ + 1]

PrepareMint(p) ==
  /\ pc[p] = "minting"
  /\ \E ok \in IF CacheFails THEN BOOLEAN ELSE {TRUE} : MintFor(p, ok)
  /\ pc' = [pc EXCEPT ![p] = "run"]
  /\ UNCHANGED <<inflight, req, used, foreign>>

\* The hook sends the request with the active token.
Send(p, i) ==
  /\ pc[p] = "run" /\ req[p][i] = "new"
  /\ req' = [req EXCEPT ![p][i] = "sent"]
  /\ used' = [used EXCEPT ![p][i] = active[p]]
  /\ UNCHANGED <<tokScope, valid, cache, active, inflight, mints, pc, foreign>>

\* Linear answers. On a 401 the hook asks refreshToken for a new token: it
\* joins a refresh in flight or starts one. A1: if a newer token is active
\* already, replay with it instead.
Answer(p, i) ==
  /\ req[p][i] = "sent"
  /\ IF used[p][i] \in valid
       THEN /\ req' = [req EXCEPT ![p][i] = "ok"] /\ UNCHANGED inflight
       ELSE IF "A1" \in Fixes /\ active[p] # used[p][i]
         THEN /\ req' = [req EXCEPT ![p][i] = "retry"] /\ UNCHANGED inflight
         ELSE IF "no-refresh" \in Mutations
         THEN /\ req' = [req EXCEPT ![p][i] = "failed"] /\ UNCHANGED inflight
         ELSE /\ req' = [req EXCEPT ![p][i] = "wait"]
              /\ inflight' = [inflight EXCEPT ![p] = TRUE]
  /\ UNCHANGED <<tokScope, valid, cache, active, used, mints, pc, foreign>>

\* The refresh lands: every request waiting on it replays.
RefreshDone(p) ==
  /\ inflight[p]
  /\ \E ok \in IF CacheFails THEN BOOLEAN ELSE {TRUE} : MintFor(p, ok)
  /\ inflight' = [inflight EXCEPT ![p] = FALSE]
  /\ req' = [req EXCEPT ![p] = [i \in 1..2 |-> IF @[i] = "wait" THEN "retry" ELSE @[i]]]
  /\ UNCHANGED <<used, pc, foreign>>

\* The replay; a second 401 fails the command with LinearAuthError.
Replay(p, i) ==
  /\ req[p][i] = "retry"
  /\ req' = [req EXCEPT ![p][i] = IF active[p] \in valid THEN "ok" ELSE "failed"]
  /\ UNCHANGED <<tokScope, valid, cache, active, inflight, used, mints, pc, foreign>>

\* A request in the same process that carries another credential (a client
\* built with an API key): the hook lets it through (bf63d63).
ForeignRequest ==
  /\ ~foreign /\ "hook-takes-all" \in Mutations /\ \E p \in Procs : pc[p] = "run"
  /\ foreign' = TRUE
  /\ UNCHANGED <<tokScope, valid, cache, active, inflight, req, used, mints, pc>>

Next ==
  \/ \E p \in Procs : Prepare(p)
  \/ \E p \in Procs : PrepareMint(p)
  \/ \E p \in Procs, i \in 1..2 : Send(p, i)
  \/ \E p \in Procs, i \in 1..2 : Answer(p, i)
  \/ \E p \in Procs : RefreshDone(p)
  \/ \E p \in Procs, i \in 1..2 : Replay(p, i)
  \/ ForeignRequest

Spec == Init /\ [][Next]_vars

\* Agreed (the module comment: "a second 401 fails fast" is for bad
\* credentials). With valid credentials no request fails with an auth error.
NoSpuriousAuthFailure == \A p \in Procs, i \in 1..2 : req[p][i] # "failed"

\* Agreed 2026-11-29 (A1). One revoked token costs each process one new token.
OneMintPerRevocation == \A p \in Procs : mints[p] <= 1

\* Agreed (bf63d63). The hook never rewrites a request that carried another credential.
HookLeavesForeign == ~foreign
====
