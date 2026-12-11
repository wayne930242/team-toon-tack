# Plane Cloud as a task source: decisions

Branch `feat/plane-source` off `origin/main` 3d71787. Spec: [spec.md](spec.md). Design: [design.md](design.md).

## Outcome

A workspace can set `source.type: plane` and run the ttt commands it runs on Linear against the work items of a Plane Cloud project.
The commands are `init`, `sync`, `show`, `claim`, `status`, `comment`, `create`, `edit`, `assign`, `cancel`, `done`, `handoff`, `declare`, `pickup`, and cycles.
Plane is the sixth source, beside linear, trello, local, github, and gitlab.

## Actors

- **Developer or coding agent**: runs ttt in a repository and picks up, works, and hands off Plane work items.
- **Plane Cloud** (`api.plane.so`): the tracker. Every request authenticates with one personal access token (PAT), which acts as the person who created it.
- **Second machine or agent**: claims or hands off the same work items concurrently and reads handoff comments the first one posted.
- **Maintainer**: runs the mock suite and the live check against a throwaway Plane project.

## Scope

In:

- A `plane` registry entry, a Plane adapter, init, and sync (through `syncThroughAdapter`, with a current-cycle hook).
- The commands listed in Outcome, plus `show --remote` and `show --query` (title search).
- Cycles: the current cycle is recorded in `config.toon` as Linear's is, sync scopes to it, `create` adds to it, and `show --any-cycle` lifts the scope.
- Handoff, declaration, and pickup round-trip through Plane's HTML comments.
- Mock tests with a fake HTTP layer, and `live/plane.live.ts` against a throwaway project.
- Docs: `README.md` and `README.zh-TW.md` together, `docs/machine-interface*.md`, the bundled skill, and the tests that list sources.

Out:

- `ttt migrate --to plane`.
- Self-hosted Plane, and any base-URL setting.
- OAuth apps and bot tokens (`appActor`). Only a PAT is supported.
- `ttt config teams|filters|status` (Linear-only; rerunning init reconfigures) and `ttt label` (forge-only).
- The Linear-only extras in open row O2, unless the boss pulls them in.

## Scenarios

1. **Init**: `PLANE_API_KEY` is in the environment. `ttt init --source plane --workspace acme --team ENG --user me@acme.dev -y` validates the key and writes the workspace's projects as teams and its members as users. It also writes the ENG states and their status mapping, then the current cycle.
2. **Sync**: ENG has an active cycle "Sprint 12". `ttt sync` records Sprint 12 in `config.toon` and pulls ENG work items in that cycle, assigned to me and in the synced statuses, with their comments, into `cycle.toon`.
3. **Claim**: `ttt claim ENG-42` reads ENG-42 at Plane. If it is still in a todo state, the claim moves it to the in-progress state and reads it back. If another agent moved it first, the claim is refused with exit 8.
4. **Handoff and pickup**: machine A runs `ttt handoff ENG-42 ...`, which posts a comment whose `toon ttt-handoff` block survives Plane's HTML storage. Machine B runs `ttt pickup ENG-42` and finds that block signed by A's email. Rerunning A's handoff posts nothing.
5. **Create into the cycle**: `ttt create -t "Fix login" --parent ENG-40 -p high` creates ENG-57 in the current cycle under ENG-40.
6. **Cancel and done**: `ttt cancel ENG-57` moves the item to the project's cancelled-group state. `ttt done ENG-42 -m ...` moves it to the done state and comments the commit.
7. **Rate limit**: a sync of 80 work items crosses Plane's request budget. ttt waits for `Retry-After` and finishes. It never fails silently or duplicates a write.

## Decisions

| Question | Answer | Basis | Status |
|---|---|---|---|
| Scope of the adapter | Full adapter at Linear's level for init, sync, show, claim, status, comment, create, edit, cancel, handoff, declare, pickup, done, and cycles. No `ttt migrate --to plane`. | Boss: "完整 adapter，不含 migrate" | confirmed |
| Which hosts | Plane Cloud only: `https://api.plane.so`. No base-URL key in `config.toon` and no host flag. | Boss: "只支援 Plane Cloud" | confirmed |
| How it is verified | Unit and CLI tests against a fake Plane HTTP API, plus `live/plane.live.ts` against a throwaway Plane project. | Boss: "Mock 測試 + sandbox live 檢查" | confirmed |
| Delivery | The coordinator pushes and opens the PR. This run commits only. | Boss: "Push + 開 PR" | confirmed |
| API version | REST **v2** (`/api/v2/`), not v1. v2 is "the current version" and v1 "remains available for existing integrations". v2 gives the `PROJ-123` identifier route, flat `*_id` reads, `?state_group=`/`?cycle_id=`/`?assignee_id__in=` filters, problem+json errors with stable codes, and `Retry-After` on 429. v2 has no v1 route we need (its "Not yet in v2" list covers agents, importers, grouped counts, and search routes). | [v2 introduction](https://developers.plane.so/api-reference/v2/introduction.md), [Migrating from v1](https://developers.plane.so/api-reference/v2/migrating-from-v1.md) §12 | grounded |
| Credential | `PLANE_API_KEY`, read from the environment or `.ttt/.env` (which `bin/cli.ts` loads), passed through `registerSecret`, never printed, and hidden in any echoed response text. Sent as `X-Api-Key`. One PAT serves every workspace of its user, so there is no per-workspace env-name key like `linear_api_key_env`. | [v2 authentication](https://developers.plane.so/api-reference/v2/authentication.md); `scripts/lib/adapters/forge/token-transport.ts` `hideToken`; `scripts/lib/machine/redact.ts` | grounded |
| Ticket id | The Plane identifier `<PROJECT>-<sequence>` (`ENG-42`), upper-cased as typed. It is looked up with `GET /api/v2/workspaces/{slug}/work-items/{identifier}/`, so any project in the workspace resolves. | [work items overview](https://developers.plane.so/api-reference/v2/work-items/overview.md) "Two ways to identify a work item" | grounded |
| Team mapping (P5) | A Plane project is a ttt team. Init writes every workspace project the PAT can see into `config.teams`, keyed by the lower-cased project identifier, with `id` the project UUID. `local.toon` `team` picks the one dev project, as on Linear. The workspace slug goes in `config.toon` `source.plane.workspace`. | Linear init `buildTeamsConfig` (`scripts/lib/config-builder.ts`); `LocalConfig.team` (`scripts/utils.ts`) | grounded |
| Owner identity and signing (P2) | `ownerIdentity` is the configured user's email (`byEmail`), as on Linear. Comments carry `actor_id` as `SourceComment.authorId`, and `commentAuthor` maps it to the configured user with that `id`, then to that user's email. A handoff's `by` is that email. Members' emails come from `?expand=member`. | [comment object](https://developers.plane.so/api-reference/v2/work-item-comments/overview.md) `actor_id`; [expanding relations](https://developers.plane.so/api-reference/v2/expanding-relations.md) `member` shape; `scripts/lib/handoff/author.ts` | grounded; live check L7 confirms that `actor_id` equals `/users/me` `id` and that member emails are present for a non-admin PAT |
| Handoff round-trip (P1) | ttt writes comments through its own small codec. Plain lines become `<p>` and each fenced block becomes `<pre><code>` holding the fence lines verbatim, HTML-escaped. On read, `comment_html` is decoded back into lines (`<pre>` content kept byte for byte, `<p>`/`<br>`/block ends become newlines, entities decoded), so `parseHandoffs` and `parseDeclaration` find the block again. `comment_stripped` is not used. | Plane "sanitizes the HTML when it's written" ([create work item](https://developers.plane.so/api-reference/v2/work-items/create-work-item.md) `description_html`); `scripts/lib/handoff/block.ts` `BLOCK`, `readsBack`; design.md §HTML codec | grounded on docs; **must pass live check L4** (post, read back, `parseHandoffs` deep-equal, rerun posts nothing) before merge |
| Claim (P3) | See O1. | | open |
| Rate limit (P4) | v1 documents 60 requests/minute per key. v2 documents a per-token bucket and `429 rate_limited` with `Retry-After`. The transport waits `Retry-After` (capped at 60 s) and retries up to 3 times. Reads also retry on 5xx and network errors, and writes retry only on 429. Sync costs about N + 6 requests for N work items: list rows are cached for that run, so each item costs one comments request. | [v1 introduction](https://developers.plane.so/api-reference/introduction.md) "Rate limiting"; [v2 errors](https://developers.plane.so/api-reference/v2/errors.md) "Rate limiting"; `scripts/lib/retry.ts` | grounded; live check L6 measures a sync of more than 60 items |
| Status types | Plane state groups map to ttt status types: `backlog`→backlog, `unstarted`→unstarted, `started`→started, `completed`→completed, `cancelled`→canceled, `triage`→triage. Claim's "moved on" check and cancel read the type. | [states overview](https://developers.plane.so/api-reference/v2/states/overview.md) `group`; `scripts/claim/source.ts` `stillFree` | grounded |
| Archived work items | Plane hides archived items from detail reads and the identifier route, so ttt treats them as not found. ttt never archives: cancel moves to a cancelled-group state. | [get by identifier](https://developers.plane.so/api-reference/v2/work-items/get-work-item-by-identifier.md) 404 note | grounded |
| Linear-only commands | `ttt config teams/filters/status` is refused (`linearConfig: false`). Rerunning `ttt init` reconfigures. | `scripts/config.ts` `LINEAR_SUBCOMMANDS`; not in the boss's command list | grounded |
| State models | With O1 = Linear parity, Plane is an adapter source like Trello, so `configs.mjs` needs no new row. The sync change (cycle hook) still means rerunning `node docs/state-models/run.mjs`, and no verdict should move. If O1 = claim with assignee, add a row (design.md §State models). | `CLAUDE.md` "Check before a commit"; `docs/state-models/README.md` | grounded |
| **O1** Claim semantics | **Recommendation: Linear parity.** `ttt claim` reads the item, moves it to the in-progress state with one `PATCH state_id`, and reads it back. It writes no assignee and has no `claimIssue`. The two-machine window is the one Linear has (C2 narrows it and cannot close it). `handoff --release` is refused, as on Linear. Alternative: a `claimIssue` that sends `state_id` plus `assignee_ids` (current list plus me) in one PATCH, re-reads, and reports contested when the re-read lacks me and shows a newcomer. That shows the claimer on Plane boards, but Plane's `assignee_ids` replaces the list, so a claimer who writes later erases one who wrote earlier (GitLab's gap). It also needs a new state-model row and more code. | `scripts/claim/source.ts`; `scripts/lib/adapters/forge/claim.ts`; [update work item](https://developers.plane.so/api-reference/v2/work-items/update-work-item.md) `assignee_ids` | open |
| **O2** Linear-only extras | **Recommendation: leave these out of the first release.** (a) `completion_mode` strict_review/upstream_strict and parent completion rules: `done` behaves as on Trello and the local board (done state plus completion comment). (b) Downloading attachments and embedded images during sync. (c) Searching descriptions with `show --query`: v2 `?search=` matches titles only. Each is a later ticket. | `scripts/lib/done/handler.ts` (completion modes are the Linear SDK handler); [migrating](https://developers.plane.so/api-reference/v2/migrating-from-v1.md) §12 search note | open |
| **O3** Comment and description formatting | **Recommendation: the minimal codec.** Text ttt posts appears in Plane as plain paragraphs and code blocks, and Markdown syntax (`**bold**`, links, lists) stays literal. Descriptions read back as text: paragraphs, list items, and headings become lines, and code blocks are kept verbatim. Alternative: render Markdown to HTML with a new dependency. That gives rich display in Plane, but the write is lossy, so a read gives back different Markdown, and it adds a dependency (`~/.pi/agent/rules/dependencies.md`). | design.md §HTML codec | open |
| **O4** API key at init | **Recommendation: no key flag.** Init reads `PLANE_API_KEY` from the environment or `.ttt/.env`. Interactive init may prompt with masked input and offer to write `.ttt/.env`, as Trello's does. This follows the forges ("there is no flag that takes a token value") and keeps the key out of shell history. Alternative: a `--plane-key <key>` flag like Linear's `-k`. | `scripts/lib/init/args.ts` FORGE AUTH help text; `scripts/lib/init/trello-init.ts` | open |
| **O5** Live check sandbox | The workspace slug and PAT that `live/plane.live.ts` uses (env `PLANE_LIVE_WORKSPACE`, `PLANE_API_KEY`). The script creates and deletes a `ttt-live-*` project in that workspace. Blocks live verification only, not the spec. **Recommendation: a dedicated free Plane Cloud workspace for ttt live checks**, never a client workspace. | Boss: "sandbox live 檢查"; `live/sandbox.ts` pattern | open |
