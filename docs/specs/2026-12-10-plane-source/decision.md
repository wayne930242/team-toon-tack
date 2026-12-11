# Plane Cloud as a task source: decisions

Branch `feat/plane-source` off `origin/main` 3d71787. Spec: [spec.md](spec.md). Design: [design.md](design.md).
Round 2 (2026-12-10): the boss answered O1–O5, and the fresh reader's guesses are folded into spec.md.

## Outcome

A workspace can set `source.type: plane` and run the ttt commands it runs on Linear against the work items of a Plane Cloud workspace.
That includes Linear's completion modes and parent rules, attachment and image download, and description search.
Plane becomes the sixth source, beside linear, trello, local, github, and gitlab.

## Actors

- **Developer or coding agent**: runs ttt in a repository and picks up, works, and hands off Plane work items.
- **Plane Cloud** (`api.plane.so`): the tracker. Every request authenticates with one personal access token (PAT), which acts as the person who created it.
- **Second machine or agent**: claims or hands off the same work items concurrently, and reads the handoff comments the first one posted.
- **QA/PM project**: another Plane project whose parent items the completion modes move to its testing state.
- **Maintainer**: runs the mock suite, and runs the live check against a throwaway project in the boss's dedicated sandbox workspace.

## Scope

In:

- A `plane` registry entry, an adapter, init, and sync through `syncThroughAdapter` with a current-cycle hook.
- `init`, `sync`, `show` (with `--remote`, `--any-cycle`, `--query`), `claim`, `status`, `comment`, `create`, `edit`, `assign`, `cancel`, `done`, `handoff`, `declare`, `pickup`, and cycles.
- Completion modes (`simple`, `strict_review`, `upstream_strict`, `upstream_not_strict`), `qa_pm_teams`, `dev_testing_status`, and the parent completion rules.
  These are generalized so that they no longer require the Linear SDK.
- Full read-back after `done` and in `done --from-remote`, generalized the same way.
- Downloading work item attachments and the images embedded in descriptions and comments to `.ttt/output/`, as Linear does.
- Description search in `show --query`.
- Handoff, declaration, and pickup round-trip through Plane's HTML comments.
- Mock tests against a fake HTTP API, and `live/plane.live.ts` against a throwaway project.
- Docs: `README.md` and `README.zh-TW.md` together, `docs/machine-interface*.md`, the bundled skill, `CLAUDE.md`, and the tests that list sources.

Out:

- `ttt migrate --to plane`.
- Self-hosted Plane and any base-URL setting.
- OAuth apps and bot tokens. Only a PAT is supported.
- `ttt config teams|filters|status` (Linear-only; rerunning init reconfigures) and `ttt label` (forge-only).
- `handoff --release`.
- Plane modules, epics, work item types, custom properties, intake, and pages.

## Scenarios

1. **Init**: `PLANE_API_KEY` is in the environment, and the user runs `ttt init --source plane --workspace acme --team ENG --user me@acme.dev -y`. ttt checks the key and writes the workspace's projects as teams and its members as users. It also writes ENG's states and status mapping, the current cycle, and `completion_mode: simple`.
2. **Sync**: ENG's active cycle is "Sprint 12". `ttt sync` records Sprint 12 in `config.toon` and pulls the ENG work items in that cycle that are assigned to me and in a synced status. Each item comes with its comments, and its attachments and embedded images are downloaded to `.ttt/output/`.
3. **Claim**: `ttt claim ENG-42` reads ENG-42 at Plane. If it is still pending, ttt moves it to In Progress and reads it back. If another agent already moved it, the claim is refused with exit 8.
4. **Handoff and pickup**: machine A runs `ttt handoff ENG-42 ...`, which posts a comment whose `toon ttt-handoff` block survives Plane's HTML storage. Machine B runs `ttt pickup ENG-42` and finds that block signed by A's email. Rerunning A's handoff posts nothing.
5. **Upstream completion**: ENG-42 is a child of QA-7 in project QA, which is configured in `qa_pm_teams` with testing status "Testing". `completion_mode` is `upstream_strict`. `ttt done ENG-42 -m ...` moves ENG-42 to Done. Once QA-7 has no unfinished children, ttt moves it to Testing. ttt comments the commit, reads ENG-42 back, and records it.
6. **Description search**: `ttt show --query "redirect loop"` finds ENG-31, whose title does not contain the phrase but whose description does.
7. **Create into the cycle**: `ttt create -t "Fix login" --parent ENG-40 -p high` creates ENG-57 in the current cycle, under ENG-40.
8. **Rate limit**: a sync of 80 work items exceeds Plane's request budget. ttt waits out `Retry-After` and finishes, without failing silently and without repeating a write.

## Decisions

| Question | Answer | Basis | Status |
|---|---|---|---|
| Scope of the adapter | A full adapter at Linear's level: init, sync, show, claim, status, comment, create, edit, cancel, handoff, declare, pickup, done, and cycles. No `ttt migrate --to plane`. | Boss: "完整 adapter，不含 migrate" | confirmed |
| Which hosts | Plane Cloud only, at `https://api.plane.so`. No base-URL key and no host flag. | Boss: "只支援 Plane Cloud" | confirmed |
| How it is verified | Unit and CLI tests against a fake Plane HTTP API, plus `live/plane.live.ts` against a throwaway project. | Boss: "Mock 測試 + sandbox live 檢查" | confirmed |
| Delivery | The coordinator pushes and opens the PR. This run only commits. | Boss: "Push + 開 PR" | confirmed |
| O1 Claim semantics | Linear parity. A claim reads the item, moves it to the in-progress state with one `PATCH state_id`, and reads it back. It writes no assignee and has no `claimIssue`. `handoff --release` is refused. | Boss: "只移到 In Progress (Recommended)" | confirmed |
| O2 Linear-only extras | All three ship in the first release: completion modes with parent rules (generalized behind a `CompletionPort`, with `completionModes: true` and `fullReadBack: true` for Plane); attachment and embedded-image download; and description search (scanned on ttt's side, since v2 `?search=` matches titles only). | Boss: "都做" | confirmed |
| O3 Formatting | The built-in minimal codec. ttt posts plain paragraphs and code blocks; Markdown syntax stays literal. | Boss: "內建小轉換器 (Recommended)" | confirmed |
| O4 API key at init | The key comes only from `PLANE_API_KEY`, in the environment or `.ttt/.env`. Interactive init prompts for it with masked input and may write `.ttt/.env`. There is no key flag. | Boss: "我開專用 sandbox workspace (Recommended)" (answer covering O4 and O5) | confirmed |
| O5 Live sandbox | The boss creates a dedicated Plane Cloud workspace for live checks. The script reads `PLANE_LIVE_WORKSPACE` and `PLANE_API_KEY`. | Boss: "我開專用 sandbox workspace (Recommended)" | confirmed |
| API version | REST **v2** (`/api/v2/`) for everything except two v1 download routes (next row). v2 is "the current version", and v1 "remains available for existing integrations". | [v2 introduction](https://developers.plane.so/api-reference/v2/introduction.md), [Migrating from v1](https://developers.plane.so/api-reference/v2/migrating-from-v1.md) §12 | grounded |
| v1 for downloads | Attachments are downloaded through v1 `GET …/work-items/{id}/attachments/{pk}/`, which redirects to a presigned URL. Image assets are resolved through v1 `GET /assets/{id}/`, which returns a presigned URL. v2's `asset_url` is documented only as "the asset's relative path", and v2 has no documented download route. The two versions "can run side by side … The same API key authenticates both". | [v1 attachment detail](https://developers.plane.so/api-reference/issue-attachments/get-attachment-detail.md); [v1 workspace asset](https://developers.plane.so/api-reference/assets/get-workspace-asset.md); [v2 workspace assets](https://developers.plane.so/api-reference/v2/workspace-assets/overview.md); migrating §12 | grounded; live slice 9 confirms (premise P6) |
| Credential | `PLANE_API_KEY` is read from the environment, which `bin/cli.ts` loads from `.ttt/.env`, on every request, as `TokenTransport` does. ttt passes it to `registerSecret`, never prints it, and hides it in any echoed text. It is sent as `X-Api-Key`, and only to `api.plane.so`. | [v2 authentication](https://developers.plane.so/api-reference/v2/authentication.md); `scripts/lib/adapters/forge/token-transport.ts:28,52-57` | grounded |
| Ticket id | `<PROJECT>-<sequence>`, looked up with `GET /api/v2/workspaces/{slug}/work-items/{identifier}/`, so an id from any project in the workspace resolves. | [work items overview](https://developers.plane.so/api-reference/v2/work-items/overview.md) | grounded |
| Team mapping (P5) | A Plane project is a ttt team, keyed by its lower-cased identifier, with the project UUID as `id`. `local.toon` `team` selects the dev project. The workspace slug is `source.plane.workspace`. | `scripts/lib/config-builder.ts:45-58`; `scripts/utils.ts:268-285` | grounded |
| Owner identity (P2) | `ownerIdentity` is the email (`byEmail`). A comment's `actor_id` becomes `SourceComment.authorId`, and the existing `commentAuthor` maps it to a configured user's email. That rule is shared and unchanged; Plane only fills `authorId`. | `scripts/lib/handoff/author.ts:20-29`; [comment object](https://developers.plane.so/api-reference/v2/work-item-comments/overview.md) | grounded; live slice 7 confirms |
| Handoff round-trip (P1) | ttt's own codec writes `<p>` and `<pre><code>`, with fence lines inside the code element, and decodes `comment_html`. The spec defines it exactly. | spec.md §Text; `scripts/lib/handoff/block.ts:96-100,159-163` | grounded; **live slice 4 must pass before merge** |
| Rate limit (P4) | On 429, ttt waits `Retry-After` (seconds or an HTTP date; at most 60 s) up to 3 times. GETs also retry 5xx and network errors up to 4 times. The two retry budgets are separate. Writes retry only on 429. Sync costs ≈ 4 + ⌈N/200⌉ + 2N + F requests. | [v1 rate limit](https://developers.plane.so/api-reference/introduction.md) (60/min); [v2 errors](https://developers.plane.so/api-reference/v2/errors.md); `scripts/lib/retry.ts:39-60` | grounded; live slice 6 measures |
| Status types | One mapping, used everywhere ttt names a type: Plane group `backlog`→`backlog`, `unstarted`→`unstarted`, `started`→`started`, `completed`→`completed`, `cancelled`→`canceled`, `triage`→`triage`. Plane's own spelling `cancelled` appears only in requests to Plane. | [states overview](https://developers.plane.so/api-reference/v2/states/overview.md); `scripts/claim/resolve.ts:97-105`; `scripts/lib/done/parent-issue.ts:12` | grounded |
| Completion modes, how they generalize | The mode logic in `linear-handler.ts` takes a `CompletionPort`: move a ticket by status name, update a parent to a status, and update a parent to testing. Linear's port wraps the existing Linear functions, so its behavior is unchanged. A new adapter port implements the same three operations through `TaskSourceAdapter`, adding a `getChildren` method and `teamId` on `SourceIssue`. The registry gives each source its port, so `completionModes` is true exactly when a source has one. | `scripts/lib/done/linear-handler.ts:15-23,137-282`; `scripts/lib/done/parent-issue.ts:20-40` (`listUnfinishedSiblings` is already pure) | grounded |
| Full read-back, how it generalizes | `done-job.ts` imports `fetchIssueDetail` and `syncSingleIssue` from `sync/single.ts`, which is Linear-only. Instead, the registry gives each source `fetchOne` and `syncOne`. Linear's are the existing functions. Plane's read through the adapter, and `syncOne` runs the single-ticket path of the adapter sync. | `scripts/done-job.ts:37,186-192,303-329`; `scripts/lib/sync/single.ts:33` | grounded |
| Description search mechanism | One workspace-wide list per page (`GET work-items/?project_id__in=…`, 200 rows, `fields` including `description_html`, ordered `-updated_at`). The term is matched case-insensitively as a substring of the title or the decoded description. ttt scans at most 2,000 work items and keeps at most 500 matches; when the scan cap cuts, it warns. | [list workspace work items](https://developers.plane.so/api-reference/v2/work-items/list-workspace-work-items.md); migrating §12 (v2 `?search=` matches names only); `scripts/lib/adapters/linear-text-search.ts` (500 cap via `MAX_FETCHED_ISSUES`) | grounded |
| Why not v1 server-side search | v1's search docs contradict themselves: "names, sequence IDs, and project identifiers" versus "name, description, or identifier". ttt cannot rely on v1 to search descriptions. | [v1 search work items](https://developers.plane.so/api-reference/issue/search-issues.md) | grounded |
| Archived work items | Not found (exit 7). ttt never archives. | [get by identifier](https://developers.plane.so/api-reference/v2/work-items/get-work-item-by-identifier.md) | grounded |
| Init with an unknown `--team` or `--user` | Exit 7 and write nothing. Linear instead falls back silently to the first team or user (`linear-prompts.ts:198-224`, `prompts.ts:51-57`). Plane follows fail-fast, which guards against claiming in the wrong project. | `~/.pi/agent/AGENTS.md` "fail fast"; forge init refuses an unknown repo | grounded |
| State models | O1 parity keeps Plane's claim on the adapter-source path. The generalized completion and read-back give Plane what the ticket model already checks for Linear. No `configs.mjs` row is added. Rerun `node docs/state-models/run.mjs`, because done, sync, and claim code changes; no verdict may move. | `CLAUDE.md`; `docs/state-models/README.md` | grounded |
| P6 Plane image and attachment references | The forms Plane uses for embedded image references (`<img src>` or `<image-component src>`, and a UUID, relative path, or absolute URL), and that v1 attachment detail redirects for a PAT. The codec handles all of these forms. | design.md §Files | grounded on docs; live slice 9 confirms and saves a fixture |
