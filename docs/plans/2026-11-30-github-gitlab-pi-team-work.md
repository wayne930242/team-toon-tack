# GitHub and GitLab sources, headless init, handoffs, and pi-team-work

Base: `feat/github-adapter` at `3245af0` (v3.17.1). Source of intent: the approved plan "ttt 接 GitHub／GitLab，與 pi-team-work 的規劃" (2026-11-29) and the decisions recorded under [Fixed decisions](#fixed-decisions).

## Intent

ttt becomes the interface to tickets that persist, on GitHub and GitLab as well as Linear, Trello, and the local board.
pi-team-work is a thin pi package with one tool and one skill: it starts work from a ticket and leaves enough verified evidence on the ticket that a fresh session on another machine can finish the work without the first session's `.ttt`, transcript, or sb.

## Fixed decisions

The boss decided these. The plan builds on them and does not reopen them.

| Topic | Decision |
| --- | --- |
| Pilot | GitHub first, with Skald's usage (`gh issue create --repo wayne930242/skald -a wayne930242`) as the compatibility target. Writes are verified in a throwaway repo first, then in Skald. GitLab plain issues come next. Both platforms are claimed as supported only after that. |
| Status | Closed and open come from the platform. In Progress and In Review are existing labels the user names in config. A repo without mapped labels can read, create, comment, and close; claim is refused there, never faked. Init never creates labels. |
| Handoff | A preview is shown to the user and posted to the issue or PR only on confirmation. It holds verified evidence, blockers, and the next step only. Nothing posts in the background; a todo replay or compaction never posts. |
| Closer | A ticket on a train is closed by the current work-order holder (the integrator) after the merge. A standalone ticket is closed by the main agent. The todo panel and the sb board never close tickets. |
| Auth | A token or OAuth only. An env token serves unattended runs; interactive runs reuse the logged-in `gh`/`glab` account through `gh api`/`glab api` without extracting the token. |
| Scope of ids | One repo per workspace in v1. PR and MR ids are refused as ticket ids, and so are ids from another host or repo. The assignee is matched by platform login, not email. A claim keeps the other assignees. Parent and child links are written only where the platform supports them, otherwise refused. |
| sb | The sb board stays the live presence layer derived from todos; it never copies ticket content. |
| Claim | Check the source first. Refuse when the ticket is In Progress, unless the source assignee is the current user. The claim succeeds only when the source accepted it, re-read after the write. |
| pi-team-work | One tool with four actions (start, handoff, pickup read-only, close through ttt) and one skill. It works without sb and checks the installed ttt's version and capabilities first. |

## Scope

- In: a GitHub source (read, then write), a GitLab plain-issue source, headless init with token or CLI-login auth, a machine-readable ttt interface, a `ttt handoff` command, the pi-team-work package, work orders stored in PR and MR descriptions, the closer rule in ttt and in the skills, and the two-machine acceptance scenario.
- Out: milestones as cycles (v1 has no cycle; a manual milestone comes later), GitHub Projects fields, GitLab epics, incidents and work items, several repos per workspace, priority and estimate writes on forges, ttt creating labels, sb changes.

## Acceptance criteria

- [ ] On GitHub, `ttt init`, `sync`, `show`, `create`, `claim`, `comment`, `status --set`, `done -m`, and `cancel` work against a throwaway repo and then in Skald (`bun live/github.live.ts --slice 2` exits 0; Skald trial recorded).
- [ ] A repo without mapped labels refuses claim, review, and `status --set in-progress` with the config key to set, and init creates no label (unit tests and the slice 2 live check).
- [ ] A claim exits 0 only when the re-read shows the label and the current user's assignment and no new claimer; `node docs/state-models/run.mjs cache ticket` shows `ExclusiveClaim` and `ClaimExitMeansShared` holding for the forge configs.
- [ ] PR, MR, cross-repo, and cross-host ids are refused by every command (`scripts/lib/adapters/ticket-ref.test.ts`).
- [ ] GitLab plain issues pass the same suites on the fake; the live check passes once the boss supplies a token.
- [ ] `ttt init -y` and non-TTY runs never prompt and fail listing missing flags; token mode never prints the token (`scripts/init-modes.test.ts`).
- [ ] A handoff posts only after the user's confirmation in pi, holds only verified evidence, and posts once per head and next step (slice 5 and 6 tests).
- [ ] The two-machine acceptance scenario passes (`bun live/acceptance.live.ts` exits 0): B recovers the next step, confirms the reviewed head is still the branch head, and finishes with one claim each and one completion comment.
- [ ] Train tickets are closed only by the order's writer, and the anchorloop and ttt skills say so in the same words.
- [ ] No `ttt-live-` repo remains after any live run.

## Where the code stands (what changes the suggested slices)

The suggested slice 1 assumed sync, init, id parsing, and assignee lookup still route by name. Most routing already moved into `scripts/lib/adapters/registry.ts` (commits `1c4f444`, `dfcd627`): sync and init dispatch through `SOURCES[type].loadSync/loadInit`, `singleIssueId` is per source, owner identity is `ownerIdentity`, and `scripts/source-routing.test.ts` fails on a new name check outside the adapters.
What still ties generic code to Linear or to email:

| Leak | Where | Why it blocks a forge |
| --- | --- | --- |
| `getStatusTransitions` lives in the Linear module | `scripts/lib/linear.ts`, imported by `claim.ts`, `show.ts`, `status.ts`, `done-job.ts`, `order/batch.ts`, `order/leave.ts`, `lib/order/remote.ts`, `lib/done/adapter-handler.ts`, `lib/sync/single.ts` | Every command loads the Linear SDK module for a pure config read |
| `mapLocalStatusToLinear` | `scripts/lib/linear.ts`, used by `status.ts:216` | Generic mapping under a Linear name |
| Owner identity is email | `getUserEmails()` in `utils.ts:284`, used by `claim.ts:663`, `show.ts:484`, `sync/linear.ts:457`, `sync/trello.ts:159`; `SourceIssue.assigneeEmail`; `sourceIssueToTask` sets `assignee` from it; `UserConfig.email` required | GitHub hides most emails; the boss's rule is match by login |
| One assignee per ticket | `SourceIssue.assigneeEmail`, `Task.assignee` | A forge issue has several; "the source assignee is me" needs the set |
| Id parsing per command | `findTaskByIssueId` (`utils.ts:417`), `toUpperCase()` lookups in `show.ts:588`, `assign.ts:52`, `edit.ts:190`, `cancel.ts:43`, the id test in `show.ts:459` | `#42`, `owner/repo#42`, and issue URLs must normalize in one place, and PR, MR, and cross-host ids must be refused in one place |
| Static capabilities | `SourceEntry.capabilities` | "Claim" on a forge depends on config (a mapped In Progress label) |
| Init menu and help text | `lib/init/prompts.ts:30,37` default `linear`; `lib/init/args.ts:151` lists three types | A new source needs a registry entry only |
| Trello sync holds the generic adapter sync | `scripts/lib/sync/trello.ts` (push, fetch, keep local work, merge) with Trello attachments mixed in | GitHub and GitLab sync are the same phases; copying it a third time repeats the audit's 3.4 duplication |
| Linear-only `ttt config` subcommands | `scripts/config/teams.ts`, `filters.ts`, `status.ts` call `getLinearClient()` | On a forge they must refuse by capability, not crash in the Linear SDK |
| `claim.ts` is 751 lines | `scripts/claim.ts` | The forge claim must not grow it past the ~600-line limit |

Two more adjustments to the suggested slices, each for a reason in the code:

- **The machine interface and `ttt handoff` are ttt work, before the package.** pi-team-work must not call platform APIs (anchorloop and the package only call ttt), and ttt already owns the fenced block formats (`toon ttt-order`, `toon ttt-return`). So `show --remote --toon`, `comment --file`, `ttt capabilities`, and the `toon ttt-handoff` block land in ttt (slices 4 and 5); the package (slice 6) only orchestrates and confirms.
- **The acceptance scenario lands with the package (slice 6), not with work orders.** The scenario is a standalone ticket: it needs handoff, pickup, claim, and done, but no order. Slice 7 adds the train variant.

That makes seven slices instead of six.

## Design

### Ticket ids

A forge ticket's display id is `<KEY>-<number>`, for example `SKALD-42`, where `KEY` is `source.github.key` (default: the repo name upper-cased, non-alphanumerics removed).
Reasons: `#42` starts a comment in bash and is a glob operator under zsh `extended_glob`, so `ttt claim #42` silently loses its argument; `KEY-n` already fits `findTaskByIssueId` (a bare `42` resolves), branch names, work-order blocks, and `cycle.toon` without a format change, which the audit's section 5.2 asks for.
Next to `id`, a forge ticket carries a structured `ref` (`{ provider, host, project, number }`) in `cycle.toon`, as the audit's section 5.3 asks.

Input forms, normalized by the registry entry's new `parseTicketInput(input, config)`:

| Input | Result |
| --- | --- |
| `42`, `#42` (quoted), `SKALD-42`, `skald-42` | `SKALD-42` |
| `wayne930242/skald#42`, `https://github.com/wayne930242/skald/issues/42` | `SKALD-42` |
| Another repo or another host | refused: "SKALD workspaces take wayne930242/skald on github.com only" |
| `.../pull/42`, `!42`, `.../merge_requests/42`, or a number the platform answers as a PR or MR | refused: "is a pull request; ttt tickets are issues" |

### Status on a forge

The adapter derives statuses from the issue state and the mapped labels, so `getStatuses` returns a synthetic list and every existing command keeps working through `status_transitions`:

| Status name | Type | Issue at the platform |
| --- | --- | --- |
| `Open` | unstarted | open, no mapped label |
| `<labels.in_progress>` | started | open, that label (only when mapped) |
| `<labels.in_review>` | started | open, that label, which wins over in-progress (only when mapped) |
| `Closed` | completed | closed as completed |
| `Not planned` | canceled | GitHub: closed as `not_planned` or `duplicate`. GitLab: closed with `labels.canceled` (only when mapped) |

Moving to a status adds its label and removes the other mapped label, then sets the state.
A capability `claims` is true only when `labels.in_progress` is mapped, `reviews` only when `labels.in_review` is mapped, and `cancels` on GitLab only when `labels.canceled` is mapped.
`claim`, `status --set in-progress`, `order review`, and `cancel` check the capability first and refuse with the config key to set, before any read or write.

### Claim protocol on a forge

`stillFree` and `readAtSource` stay as they are, reading the issue's synthetic status and its assignee set.
The write is `adapter.claimIssue(issue, me)`, a new optional adapter method; sources without it keep `updateIssueStatus`.

1. Pre-read: the issue, its labels, and its assignees `A0`.
2. Add the in-progress label, then add `me` as an assignee (GitHub `POST .../assignees`, which keeps the others; GitLab `assignee_ids` = `A0 ∪ {me}`).
3. Re-read. The claim holds only when the label is present, `me` is in the assignees, and no login outside `A0 ∪ {me}` appeared.
4. A contested re-read (another new assignee) removes only `me` and exits 1 with "contested by <login>"; the label stays, because the other claimer added it too. A partial write (label added, assignee refused, which GitHub does silently for a login without access) removes the label when `A0`'s read did not have it, and exits 1.
5. On GitLab Free, one assignee only: a ticket that already has another assignee is refused before any write, because adding `me` would replace them.

With reads that see completed writes, step 3 closes the two-machine window the cache model's `fixed-second-machine` config still shows open on Linear: two claimers that interleave both see each other and both back off, or the later one sees the earlier one.
The same re-read (step 3, status only) is added for Linear and Trello claims in its own commit; it costs one read and makes "the source accepted it" mean what the boss's rule says.

### Auth and transport

`scripts/lib/adapters/forge/transport.ts` defines `ForgeTransport.request(method, path, body?)` with two implementations:

- `cli`: spawns `gh api --hostname <host> -X <method> <path> --input -` (or `glab api`). ttt never reads the token. Pages are fetched with `per_page=100&page=n` until a short page, which works on every `gh` version.
- `token` (slice 4): `fetch` against `https://api.github.com`, `https://<host>/api/v3`, or `https://<host>/api/v4` with `Authorization: Bearer $<token_env>`. The token is read from the environment or `.ttt/.env` at the request and never written, printed, or put in an error (the Trello gateway-echo test pattern applies).

`local.toon` names the mode (`auth: cli | token`, `token_env: GH_TOKEN`); there is no silent fallback from one to the other. The token mode accepts personal, fine-grained, and GitHub App installation tokens, and GitLab personal, project, and OAuth tokens: any bearer token. "OAuth" in the interactive mode is the platform CLI's own login (`gh auth login`, `glab auth login`).
A GitHub installation token has no user (`GET /user` answers 403), so init with one needs `--user <login>`, and then skips that read; ttt acts as the app on that login's behalf (its comments and issues are the app's, a claim assigns the `--user` login). Claims and comments under the person's own name need a user token. Installation tokens are not in the live check.
Absent is not failed: a 404 on an issue after `validateConnection` read the repo is `null`; 401, 403, 429, 5xx, and network errors throw.

### Config and cache schema

`config.toon` gains a provider block; other files keep their shape.

```toon
source:
  type: github
  github:
    host: github.com
    repo: wayne930242/skald
    key: SKALD
    labels:
      in_progress: "status: in progress"
      in_review: "status: in review"
teams:
  skald:
    id: wayne930242/skald
    name: skald
users:
  wayne930242:
    id: "1234567"
    login: wayne930242
    email: ""
    displayName: Wei Hung
status_transitions:
  todo: Open
  in_progress: "status: in progress"
  testing: "status: in review"
  done: Closed
```

GitLab uses `source.gitlab: { host, project, key, labels: { in_progress, in_review, canceled }, multi_assignee }` and the numeric project id in `teams.<key>.id`; `multi_assignee` is detected at init.
`UserConfig` gains `login?`; `email` stays required in the type and may be empty for forge users, and the registry's `ownerIdentity` for a forge returns `login`.
`local.toon` gains `auth` and `token_env`.
`Task` gains `ref?` and `assignees?: string[]` (owner identities); `assignee` keeps its meaning (the current user when among the assignees, else the first) so 3.17 readers still work.
`SourceIssue` gains `assignees: string[]`, `ref?`, and `isPullRequest?`; `assigneeEmail` stays.
Old files stay readable: a config without `source` is still Linear, and `linearId` stays beside `sourceId`.

### The handoff block

`ttt handoff` posts one comment: a short human summary (next step, blockers) followed by a fenced `toon ttt-handoff` block.

```toon
ticket: SKALD-42
by: wayne930242
at: 2026-11-30T10:00:00+08:00
branch: feat/skald-42
head: 2b3c4d5e...
reviewed_head: 2b3c4d5e...
review: P0/P1=0
tests[1]{command,sha,result}:
  bun test tests/unit/lib,2b3c4d5e...,pass
blockers[0]:
next: Merge after the boss reads the preview
pr: 51
order: skald/2026-11-30-a
released: true
```

Each value is verified before the preview: `head` is `origin/<branch>` after `git fetch origin <branch>`, `reviewed_head` and each test `sha` are ancestors of or equal to `head`, `pr` is an open PR whose head branch is `branch`, and `order` is a local order holding the ticket.
A value that fails verification is refused, never posted as "reported".
The marker is the block's `ticket`, `head`, and `next`: a rerun with the same values posts nothing.
Only a block whose comment author is its `by` (case-insensitive) counts; with a GitHub app installation token (`auth: token`, init with `--user`), a comment by the app's bot counts too, only when `source.github.app_slug` (init `--app-slug`) names the app and the comment's `performed_via_github_app.slug` equals it and its author is `<slug>[bot]`; without the setting, no app counts (an installation token cannot read its own app). A block anyone else posted is ignored by the marker check and by `show --remote --toon`, so it can neither pre-empt a real post nor be picked up.
`--release` removes the current user's assignment, and the in-progress label when nobody else is assigned (H1), before the post, re-reads, and refuses for a ticket a local order holds (hand the order off with `ttt order export --handoff` instead). A refused release posts nothing; a release whose post then fails exits 1 and says to preview again without `--release`.
`pr` must also come from the configured repo, not a fork. `next` and each blocker are one line, and a block that would not decode back to the same values (the TOON decoder misreads `[n]:` inside a value) is refused before the preview.

## Risks and open questions

- **Read-after-write consistency.** The claim proof (step 3) needs the issue `GET` to see the writes. GitHub's REST issue endpoint does; search does not, so the adapter never uses search for claim, done, or handoff reads. The live check in slice 2 runs two claimers in parallel against the sandbox 20 times and expects exactly one winner or two refusals.
- **GitHub sub-issues.** The adapter uses the sub-issues REST endpoints for parent links. If the sandbox shows them unavailable for the account, parents become a refused capability, as the boss's rule allows.
- **GitLab multi-assignee detection.** Detected at init by reading the plan and confirmed on the first two-assignee write; until the boss supplies a GitLab token, only the fake checks it.
- **Machine B in the acceptance scenario is simulated** on this Mac with a separate `HOME`, a fresh clone, and pi without sb (`-ne`). A second physical machine is optional (see open questions).
- **`ttt done` on a ticket in an unclosed local order.** Today it warns in the skill only. Slice 7 proposes a refusal; that changes who may close, so it waits for the boss (open question 3).

## Tasks

Every slice: its own branch off the previous slice's merged commit, refactor commits apart from behaviour commits, each behaviour commit preceded by its red test, files under ~600 lines, `README.md` and `README.zh-TW.md` in the same commit, and the gate below on the final commit.

```bash
bun run type && bun run lint && bun test
node docs/state-models/run.mjs <models the slice names>   # only when the slice names models
```

Live checks run from `live/*.live.ts` (outside `tsconfig.json`'s `include`, so not shipped, and not matched by `bun test`); `live/tsconfig.json` extends the root with `noEmit`, checked by `bunx tsc -p live`.
Each live run creates its own private sandbox `wayne930242/ttt-live-<slice>-<yyyymmddHHMM>` with `gh repo create`, seeds labels and issues with `gh` (the harness may create labels; ttt never does), and deletes the repo in a `finally` with `gh repo delete --yes`; the delete refuses any name outside the `wayne930242/ttt-live-` prefix. `bun live/sandbox.ts --sweep` deletes leftover `ttt-live-*` repos older than one day. `gh` here is logged in as `wayne930242` with `repo` and `delete_repo` scopes. If a safety hook blocks `gh repo delete`, hand that one command to the boss through `robot_hand`.

### 1. Source seam cleanup, then GitHub read-only

- **Files/area:**
  - Refactor commits (no behaviour change): move `getStatusTransitions` and `mapLocalStatusToLinear` (renamed `targetStatusOf`) to `scripts/lib/status-helpers.ts`, re-exported from `lib/linear.ts` for compatibility; split `scripts/claim.ts` into `scripts/claim/{args,resolve,source}.ts` plus the command; extract the adapter sync phases of `scripts/lib/sync/trello.ts` into `scripts/lib/sync/adapter.ts` with Trello's attachment download as a hook; unify `TaskSourceType` in `lib/adapters/types.ts` (re-exported from `utils.ts`).
  - Behaviour commits: `SourceEntry.parseTicketInput`, `SourceEntry.capabilitiesOf(config)` (replacing the static field, `sourceCapabilities(config)` keeps its signature), `getUserIdentities(config)` through `ownerIdentity` (`getUserEmails` stays as a deprecated export), `SourceIssue.assignees` filled by every existing adapter, one `resolveTicketInput` used by `claim`, `show`, `sync`, `done`, `comment`, `assign`, `edit`, `cancel`, `status`, `estimate`, and `order` ticket arguments; init menu, `--source` errors, and help listing types from `SOURCES`; `ttt config teams|filters|status` refusing on a source without `linearConfig` capability.
  - GitHub: `scripts/lib/adapters/forge/{transport,ticket-ref,status-map}.ts`, `scripts/lib/adapters/github-adapter.ts` (reads: `validateConnection`, `getTeams`, `getUsers` (assignable users), `getStatuses`, `getLabels`, `getIssues` (PRs filtered out, all pages), `getIssue`, `searchIssue` (by number, never the search API), comments on every page), a `github` entry in `registry.ts`, `scripts/lib/init/github-init.ts` and `forge-prompts.ts` (CLI auth only in this slice), sync through `lib/sync/adapter.ts`.
  - Tests: `scripts/test-support/forge-mock.ts` (state file, REST subset, request log, failure switches like the Trello mock), `scripts/test-support/bin/gh` (a fake `gh` that answers `gh api` from the mock, put first on `PATH` by `github-workspace.ts`), `scripts/lib/adapters/github-adapter.test.ts`, `scripts/lib/adapters/ticket-ref.test.ts`, `scripts/github-source.test.ts`.
- **Adapter interface:** `SourceIssue.assignees`, `ref`, `isPullRequest`; `SourceEntry.parseTicketInput`, `capabilitiesOf`; capabilities gain `claims`, `reviews`, `cancels`, `priorities`, `multiAssignee`, `linearConfig`.
- **Schema:** `source.github`, `UserConfig.login`, `Task.ref`, `Task.assignees` as in [Config and cache schema](#config-and-cache-schema).
- **Errors and refusals:** PR ids, other repos, other hosts; `gh` missing or not logged in to the host (the message names `gh auth login --hostname <host>`); a repo the login cannot read (throws at `validateConnection`, never "not found"); every write command refuses on `github` in this slice with "GitHub writes arrive in the next release", so no write half-works.
- **State models:** none change; the slice adds no write. `cache` keeps `LookupFailureKeepsCache` by test: a failed single lookup on GitHub leaves `cycle.toon` alone (the C4 test, ported).
- **Tests:** existing suites unchanged and green (the refactor commits' check); new unit tests for every input row in [Ticket ids](#ticket-ids), synthetic statuses with and without mapped labels, PR filtering, paging over 100 issues and 100 comments, 404 vs 401/403/429, login matching with several assignees, and `ttt sync`, `ttt show`, `ttt show --remote`, `ttt sync SKALD-3` through the fake `gh`.
- **Live check:** `bun live/github.live.ts --slice 1`: sandbox created, 3 issues and 1 PR seeded, `ttt init --source github --repo <sandbox>`, `ttt sync`, `ttt show 2 --remote`, `ttt sync <pr number>` refused, sandbox deleted. Then read-only against Skald in a temp dir: `ttt init --source github --repo wayne930242/skald`, `ttt sync`, `ttt show 5 --remote`; nothing is written to Skald.
- **Docs:** README pair: "GitHub (read-only preview)" section with init and id forms; `bundled-skills/managing-linear-tasks/github.md` for agents; CLAUDE.md "Where things live" names the forge modules.
- **Acceptance:** `bun test scripts/source-routing.test.ts scripts/github-source.test.ts scripts/lib/adapters/github-adapter.test.ts scripts/lib/adapters/ticket-ref.test.ts` green; the gate green; `bun live/github.live.ts --slice 1` exits 0 and `gh repo list wayne930242 --json name -q '.[].name' | grep -c '^ttt-live-'` prints 0.
- **Depends on:** none (base `3245af0`).
- **Workspace:** sequential, branch `feat/github-read`.

### 2. GitHub writes

- **Files/area:** `github-adapter.ts` writes split into `scripts/lib/adapters/github-writes.ts` (`createIssue` with assignees by login and labels by name, `addComment`, `updateIssue`, `updateIssueStatus` via `status-map`, `cancelIssue` as `not_planned`, `addRelation` refused, parent via sub-issues); `scripts/lib/adapters/forge/claim.ts` (the [claim protocol](#claim-protocol-on-a-forge)); `scripts/claim/source.ts` calls `claimIssue` when present; a separate commit adds the status re-read for Linear and Trello claims; `create`, `assign`, `edit`, `cancel`, `status --set`, `done -m`, `comment` unblocked for `github`.
- **Adapter interface:** `claimIssue?(issue, me): Promise<ClaimOutcome>` with `ClaimOutcome = claimed | reclaimed | contested(login) | refused(reason)`.
- **Schema:** none beyond slice 1.
- **Errors and refusals:** claim, `status --set in-progress`, and review without `labels.in_progress`/`in_review` (names the config key and the existing labels); a label in config the repo does not have (refused at the command, listing the repo's labels); `--priority` and `--estimate` (no field); `--parent` when sub-issues are unavailable; contested and partial claims exit 1 as in the protocol; `done` on an issue closed as `not_planned` refuses to reopen it.
- **State models:** `cache` adds `Source = "forge"` and fix **G1** (re-read refuses a contested claim): config `forge-second-machine` holds with G1, `without/G1` breaks `ExclusiveClaim`. `ticket` adds `remote-forge` with a two-step write that can apply in part, and fix **G2** (a partial claim undoes its own label and exits 1): `remote-forge` holds `ClaimExitMeansShared`, `without/G2` breaks it. Update `CycleCache.tla`, `TicketStatus.tla`, both `configs.mjs`, and the README tables (rules, fixes, results). Replay tests `scripts/state-model-forge.replay.test.ts` red before G1 and G2.
- **Tests:** unit tests for every claim outcome through the mock (contested via a mock switch that adds a second assignee between write and re-read, silent assignee refusal, partial label write), `create -a <login>` matching `gh issue create -a`, completion comment once across a rerun with 120 prior comments, `cancel` as `not_planned`, `status --set` label swap.
- **Live check:** `bun live/github.live.ts --slice 2`: sandbox with mapped labels; create, claim, re-claim (no write: the timeline shows one `labeled` and one `assigned` event), comment, `status --set in-review`, `done -m`, rerun `done -m` (one completion comment), cancel; 20 rounds of two parallel claims from two workspaces (one winner or two refusals, never two winners); a sandbox issue with a second collaborator is not possible with one account, so the "keeps other assignees" case runs on the mock only; sandbox deleted.
- **Carried from slice 1's review:**
  - rv1-F003: `ttt estimate 42 3` reads a bare number as hours, not a ticket; make the forge ticket forms unambiguous there (or refuse a bare number when a second number follows).
  - rv1-F005: `getIssues` filters assignees client-side and stops at 500 issues (`MAX_FETCHED_ISSUES`) silently; pass `assignee=<login>` to the REST list when one user is configured, and warn at the cap as Linear's sync does.
- **Skald trial (after the live check passes):** on the next real Skald ticket, use `ttt create -t ... -a wayne930242`, `ttt comment`, and `ttt done -m` in place of `gh issue create`; claim waits for open question 1. No synthetic issue is created in Skald.
- **Docs:** README pair: GitHub section loses "read-only preview"; label mapping and what a repo without labels can do; the claim proof and its two refusals.
- **Acceptance:** `bun test scripts/state-model-forge.replay.test.ts scripts/github-source.test.ts scripts/claim.test.ts` green; `node docs/state-models/run.mjs cache ticket` exits 0 with the new verdicts; the gate green; `bun live/github.live.ts --slice 2` exits 0 and no `ttt-live-` repo remains.
- **Depends on:** slice 1 merged (its SHA on `main`).
- **Workspace:** sequential, branch `feat/github-write`.

### 3. GitLab plain issues

- **Files/area:** `scripts/lib/adapters/gitlab-adapter.ts` and `gitlab-writes.ts` over the same `forge/` modules (`glab api` transport, project path URL-encoded, IIDs, `issue_type=issue` only), `scripts/lib/init/gitlab-init.ts`, a `gitlab` registry entry, `scripts/test-support/bin/glab`, `forge-mock.ts` GitLab routes.
- **Adapter interface:** none new; `multiAssignee` false on Free makes `claimIssue` refuse a ticket with another assignee.
- **Schema:** `source.gitlab` as in the schema section.
- **Errors and refusals:** MR ids (`!12`, `/merge_requests/`), incidents and work items, another project or host, `cancel` without `labels.canceled`, `--parent` (refused in v1: GitLab child items need the work-items API), a token without `api` scope (names the scope).
- **State models:** `cache` adds config `forge-single-assignee` (fix **G3**: refuse before writing over another assignee), `without/G3` breaks `ExclusiveClaim`.
- **Tests:** the slice 1 and 2 forge suites parameterized over both providers (`scripts/forge-source.cases.ts` run by a GitHub and a GitLab test file), plus IID vs id, nested groups, single-assignee refusal.
- **Live check:** waits on the boss: `glab` is not logged in and `GITLAB_TOKEN` is invalid on this Mac. `bun live/gitlab.live.ts --slice 3` is written and type-checked now and run when the boss provides a token (it creates and deletes `ttt-live-*` projects in the token owner's namespace). Until it passes, README calls GitLab "preview" and `package.json` keywords do not add `gitlab`.
- **Docs:** README pair GitLab section; `bundled-skills/managing-linear-tasks/github.md` becomes `forges.md` covering both.
- **Acceptance:** `bun test scripts/forge-source.github.test.ts scripts/forge-source.gitlab.test.ts` green; `node docs/state-models/run.mjs cache` exits 0; the gate green. Live: `GITLAB_TOKEN=<boss token> bun live/gitlab.live.ts --slice 3` exits 0 (pending).
- **Depends on:** slice 2 merged.
- **Workspace:** sequential, branch `feat/gitlab-issues`.

### 4. Headless init and the machine interface

- **Files/area:** `forge/transport.ts` token transport; `scripts/lib/init/args.ts` (forge flags; split into `args.ts` and `args-forge.ts` if it passes 300 lines); every init flow: with `-y`, or when stdin is not a TTY, it never prompts and fails listing each missing flag; GitHub and GitLab init infer `--repo`/`--project` from `git remote get-url origin` when the host matches; `scripts/capabilities.ts` (`ttt capabilities [--toon]`, offline, no lease); `show --remote --toon` (status, state, labels, assignees, url, comments, parsed handoff blocks once slice 5 lands); `comment --file <path|->`.
- **Flags:** `--source github|gitlab`, `--repo`, `--project`, `--host`, `--key`, `--in-progress-label`, `--in-review-label`, `--canceled-label`, `--auth cli|token`, `--token-env <NAME>`, `--user <login>` (default: the authenticated login). There is no flag that takes a token value, because argv is visible to other processes.
- **Schema:** `local.toon` `auth`, `token_env`.
- **Errors and refusals:** `--auth token` with an empty env var, `--auth cli` when the CLI is not logged in, a label flag naming a label the repo lacks (lists the repo's labels, creates none), a non-TTY run without required flags.
- **State models:** none. The `auth` model covers Linear's cached OAuth token; forge tokens are not cached or refreshed by ttt (the CLI or the env owner does), so no new interleaving exists. The README's "What the models leave out" gains that sentence.
- **Tests:** init matrix through the fakes (each source × `-y`/non-TTY × missing flag), token never in output or errors (mock echoes the Authorization header in a 502, as the Trello gateway test does), `capabilities --toon` shape pinned by a snapshot, `show --remote --toon` decodes with `@toon-format/toon`.
- **Live check:** `bun live/github.live.ts --slice 4`: sandbox; in a temp `HOME`, `GH_TOKEN="$(gh auth token)" ttt init --source github -y --auth token --token-env GH_TOKEN --in-progress-label "status: in progress" </dev/null` (the harness passes the token through the child's environment only), then `ttt sync` and `ttt show 1 --remote --toon`; sandbox deleted.
- **Docs:** README pair: headless setup, auth modes, `ttt capabilities`.
- **Acceptance:** `bun test scripts/init-modes.test.ts scripts/capabilities.test.ts scripts/show.test.ts` green; the gate green; `bun live/github.live.ts --slice 4` exits 0.
- **Depends on:** slice 3 merged.
- **Workspace:** sequential, branch `feat/headless-init`.

### 5. `ttt handoff`

- **Files/area:** `scripts/handoff.ts` (command and help), `scripts/lib/handoff/{block,verify,release}.ts`, `bin/cli.ts` (new command, takes a lease), `show --remote --toon` parses `toon ttt-handoff` blocks.
- **Command:** `ttt handoff <ticket> --branch <b> --head <sha> --next <text> [--reviewed-head <sha> --review <verdict>] [--tests "<cmd> @ <sha> = <result>"]... [--blocker <text>]... [--pr <n>] [--order <id>] [--release] [--dry-run] [--toon] [--digest <d> --at <time>]`. `--dry-run --toon` prints the exact comment body, its `digest`, and `at`; a post with `--digest` and `--at` rebuilds the body from the same arguments and refuses when the digest differs, so what posts is what was previewed.
- **Adapter interface:** none new; `addComment`, `searchIssue`, and slice 2's label and assignee writes.
- **Errors and refusals:** each failed verification in [The handoff block](#the-handoff-block); a ticket the current user is not assigned to with `--release`; `--release` on a ticket a local order holds; a source without `claims` refuses `--release` (nothing to release).
- **State models:** `cache` adds the release step (fix **H1**: release removes only the releaser's assignment and the label, then re-reads) and config `forge-handoff-release`: A claims, A releases, B claims; `ExclusiveClaim` holds; `without/H1` (release removes every assignee) breaks it.
- **Tests:** block round-trip; each verification refusal against a temp git repo with a bare remote; marker dedupe (a rerun posts nothing); digest mismatch refused; release re-read; `show --toon` lists handoffs newest first.
- **Live check:** `bun live/github.live.ts --slice 5`: sandbox with a pushed branch; claim, handoff `--dry-run`, handoff with digest, rerun (no second comment), handoff `--release`, `ttt show --remote --toon` shows the block and no assignee; sandbox deleted.
- **Docs:** README pair: `ttt handoff`; `bundled-skills/managing-linear-tasks/handoff.md`.
- **Acceptance:** `bun test scripts/handoff.test.ts scripts/lib/handoff` green; `node docs/state-models/run.mjs cache` exits 0; the gate green; the live check exits 0. Release ttt after this slice (minor version) so the package can require it; the release itself is a separate step.
- **Depends on:** slice 4 merged.
- **Workspace:** sequential, branch `feat/handoff`.

### 6. The pi-team-work package and the acceptance scenario

- **Where it lives:** its own public repo `~/projects/pi-team-work`, `wayne930242/pi-team-work` on GitHub, npm `pi-team-work` (both free on 2026-11-30), following `publishing-pi-extensions` with `~/projects/pi-robot-hand` as the template. Every pi package here is its own repo; versioning apart from ttt is safe because the tool checks ttt's capabilities at run time.
- **Layout:**

  ```text
  package.json          # keywords: pi-package; pi.extensions ./src/index.ts; pi.skills ./skills
  src/index.ts          # registers the team_work tool, nothing else
  src/ttt.ts            # finds ttt (TTT_BIN or PATH), runs it, checks `ttt capabilities --toon`
  src/actions/{start,handoff,pickup,close}.ts
  src/git.ts            # fetch and compare the branch head (read-only)
  skills/team-work/SKILL.md
  tests/{tool,ttt,actions}.test.ts
  README.md, README.zh-TW.md, LICENSE, .github/workflows/publish.yml
  ```

- **Tool schema (`team_work`):**

  | Action | Arguments | Does | Never |
  | --- | --- | --- | --- |
  | `start` | `ticket`, `order?` (`auto` or an id), `project?` | `ttt show --remote --toon`, then `ttt claim` (with `--order` when given); returns the ticket summary, the latest handoff, and a todo seed (scope, anchor placeholder, next step from the handoff) for the agent to add with `todo` | writes todos itself, or retries a refused claim |
  | `handoff` | `ticket`, `branch`, `head`, `next`, `reviewedHead?`, `review?`, `tests?[]`, `blockers?[]`, `pr?`, `order?`, `release?` | `ttt handoff --dry-run --toon`, shows the body with `ctx.ui.confirm`, and on yes posts with `--digest`/`--at`; without a UI it returns the preview and posts nothing | posts without the user's yes |
  | `pickup` | `ticket` | `ttt show --remote --toon`, the latest handoff, `git fetch origin <branch>` and whether `head` and `reviewedHead` are still `origin/<branch>` (or how many commits came after) | claims, comments, or writes to the tracker |
  | `close` | `ticket`, `message`, `mergedSha?` | a ticket in a local order: runs `ttt order close <order> --merged <sha>` only when this copy is the order's writer, else refuses naming the writer; a standalone ticket: `ttt done <ticket> -m <message>` | closes a ticket an order holds from a copy that is not its writer |

  Every action first runs `ttt capabilities --toon` once per session and refuses, naming the required version and `npm i -g team-toon-tack@^<version>`, when `handoff`, `show-toon`, or the configured source is missing. The machine's installed ttt is 3.14.1, so the tool refuses there until it is upgraded.
- **Guards that make the decisions hard to break:** `src/index.ts` registers one tool and no event handler (a test fails on any `pi.on(...)`), so a todo replay, compaction, or session event cannot post; `handoff` is the only action that writes a comment, and only after `ctx.ui.confirm` returned true in the same call; the tool needs neither sb nor any `PI_SUBAGENT_*` variable (a test runs it with them unset).
- **Skill outline (`skills/team-work/SKILL.md`):** when to use (a tracker ticket to start, hand off, pick up, or close); the four actions and their order; evidence rules (only what `ttt handoff` verified; no transcript); the closer rule (order writer for train tickets, main agent for standalone; todo and sb never close); what to do on each refusal (contested claim, missing labels, old ttt); working without sb; never call `gh`/`glab` issue commands directly.
- **Public content the boss sees before publishing:** README pair, `SKILL.md`, the package description, and the tool's description string, opened with `show_doc`; nothing is pushed public or published before his yes. The first npm publish is his (security key), per `publishing-pi-extensions` step 5.
- **Acceptance scenario (e2e):** `live/acceptance.live.ts` in the ttt repo (it drives both ttt and the package):
  1. Sandbox repo with mapped labels and one issue; machine A = `$TMP/a` (own `HOME`, clone, `ttt init --source github -y`).
  2. A: pi in tmux (`pi --no-session -ne -e ~/projects/pi-team-work/src/index.ts`) runs `team_work start`, commits and pushes a branch, records a test run, runs `team_work handoff` with `release: true`; the harness answers the confirm with `tmux send-keys`.
  3. Machine B = `$TMP/b`: new `HOME`, fresh clone, no `.ttt` (asserted), no sb (`-ne`), no A transcript (`--no-session`); `ttt init --source github -y` with B's own login.
  4. B: `team_work pickup <number>` reports A's next step and that the reviewed head is still `origin/<branch>`; `team_work start` claims; B finishes with `team_work close` (standalone, so `ttt done -m`).
  5. Checks through `gh api`: exactly one `assigned` event per claimer and no claim refused as contested, one handoff comment, one completion comment after rerunning `close`, the issue closed as completed. Then a variant without `release` (same login on A and B): B's start is a re-claim with no write. Sandbox deleted.
- **State models:** none; the package calls only ttt, whose rules slices 2 and 5 checked.
- **Tests:** package unit tests with a fake `ttt` binary (records argv, answers from fixtures): each action's happy path and refusals, confirm declined posts nothing, no-UI posts nothing, capability check refusing 3.14.1.
- **Acceptance:** in `~/projects/pi-team-work`: `npm run check && npm test` green and `npm pack --dry-run` lists only `src`, `skills`, the READMEs, and `LICENSE`; in ttt: `bun live/acceptance.live.ts` exits 0 and no `ttt-live-` repo remains; the boss approved the public content.
- **Depends on:** slice 5 released (the tool requires that ttt version).
- **Workspace:** the new repo `~/projects/pi-team-work`; the acceptance script on ttt branch `feat/acceptance-e2e`.

### 7. Work orders on PRs and MRs, and the closer rule

- **Files/area:** `scripts/lib/order/pr-store.ts` (read and replace the fenced `toon ttt-order` block between `<!-- ttt-order:start -->` and `<!-- ttt-order:end -->` in a PR or MR description, keeping the rest of the body), `scripts/order/transfer.ts` (`export --to-pr <n>`, `import --from-pr <n>`), adapter methods `readPullBody?(n)`/`writePullBody?(n, body)` on both forges (PR numbers are accepted here because they name a PR, not a ticket), capability `pullDescriptions`; `bundled-skills/managing-linear-tasks/orders-coordinator.md` and `orders-integrator.md`; in `~/projects/anchorloop`, `skills/integrating/SKILL.md` line 62 and the hand-over step in `skills/anchorloop/SKILL.md`.
- **The conflict and its resolution:** anchorloop's integrating skill says "The coordinator closes its ticket on the notice"; the ttt order skills say the integrator's `ttt order close` closes the batch. Following both closes a ticket twice. The boss's rule (the order writer closes) becomes the text in both places:
  - anchorloop `integrating`: "When the car's tickets ride a work order, the order's current writer closes them after the merge (`ttt order close`), and the coordinator only confirms on the notice that they are closed. A ticket outside any order is closed by the coordinator. The todo panel and the board never close tickets."
  - ttt `orders-coordinator.md`: on the integrator's "landed" notice, confirm with `ttt show <ticket> --remote` that the order closed it; never run `ttt done` on it.
  - pi-team-work's `close` already enforces it (slice 6).
- **Errors and refusals:** `export --to-pr` from a copy that is handed off or read-only; replacing a PR block whose `rev` is newer than the local copy's or whose order id differs; `import --from-pr` of a block not exported with `--handoff` (W1 already applies); a PR in another repo.
- **State models:** `order-transfer` adds the PR description as a shared place (fix **P1**: export to a PR refuses from a non-writable copy and over a newer block): config `pr-body` holds with P1, `without/P1` breaks `TakeoverPossible`: W1 and W2 already keep one writer and every write, so what P1 prevents is a stale copy replacing the receiver's newer handoff in the description with a block no machine can import. If the boss says yes to open question 3, `order-close` adds rule `OnlyWriterCloses` with fix **D1** (`ttt done` refuses a ticket an unclosed local order holds), config `done-on-order-ticket` and `without/D1`.
- **Tests:** block replace keeps the rest of the body byte-identical; stale and handed-off exports refused; round-trip export to PR then import on a second workspace; the train variant of the acceptance flow on the mock.
- **Live check:** `bun live/github.live.ts --slice 7`: sandbox with a PR; workspace A opens an order, claims, `export --handoff --to-pr`; workspace B `import --from-pr`, seals, merges the PR with `gh pr merge`, `order close --merged`; one order comment per ticket; A's `export --to-pr` refused; sandbox deleted. GitLab's MR variant waits on the boss's token.
- **Docs:** `docs/work-orders.md` and `docs/work-orders.zh-TW.md` together (orders on PRs and MRs, who closes); README pair; the anchorloop change in its own repo and commit, shown to the boss before its release.
- **Acceptance:** `bun test scripts/order.test.ts scripts/lib/order` green; `node docs/state-models/run.mjs order-transfer order-close` exits 0; the gate green; `bun live/github.live.ts --slice 7` exits 0; anchorloop's own checks pass on its branch.
- **Depends on:** slice 6 merged (pi-team-work's `close` and the skills must agree), slice 3 for MRs.
- **Workspace:** sequential, ttt branch `feat/orders-on-prs`; anchorloop branch `docs/closer-rule` in `~/projects/anchorloop`.

## Order and effort

Slices run in order 1 → 7, each merged before the next starts, because 2–5 change the same claim, init, and adapter modules. The only parallel option: the pi-team-work repo scaffold and its fake-ttt tests can start once slice 5's command interface is merged, before the release.
Estimate: slice 1 three days, 2 two to three, 3 two, 4 one, 5 two, 6 two to three, 7 one and a half, about 13–16 working days, inside the approved 10–16.
GitHub is announced as supported after slice 2's Skald trial; "GitHub and GitLab" only after slice 3's live check passes.

## Open questions for the boss

1. **Skald's In Progress and In Review labels.** Skald has only GitHub's default labels plus `released`, so claim is refused there until labels are mapped, and ttt will not create them. Name two existing labels, or create them yourself (for example `status: in progress`, `status: in review`), before the Skald trial of claim.
2. **A GitLab token** for the slice 3 and 7 live checks (scope `api`, a namespace where ttt may create and delete `ttt-live-*` projects).
3. **`ttt done` on a ticket an unclosed local order holds:** refuse (recommended: it makes your closer rule hard to break; `--force` overrides) or keep today's skill-only warning. This changes who may close a ticket, so it waits for you.
4. **Second login and second machine for the acceptance scenario.** The scenario runs B as the same GitHub account on a simulated second machine. A real second account (or a second Mac or VPS) would also test "keeps other assignees" and a cross-account handoff live; without it those run on the mock only.
