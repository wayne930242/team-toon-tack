# Plane Cloud source: design (draft)

Status: draft. It follows [spec.md](spec.md) (proposed) and assumes the recommended answers to O1–O4 in [decision.md](decision.md). A different answer changes the sections marked **(O<n>)**.

## Shape

Plane goes behind the existing source seam. It gets one registry entry, one adapter, one init flow, and one sync that reuses `syncThroughAdapter`. Commands do not change: they reach Plane through `TaskSourceAdapter` and `SourceCapabilities`, and `scripts/source-routing.test.ts` already fails any command that compares source names.

### New files

| File | Purpose |
|---|---|
| `scripts/lib/adapters/plane/transport.ts` | `PlaneTransport`: `fetch` against `https://api.plane.so/api/v2/`, header `X-Api-Key` read from `PLANE_API_KEY` at each request, `registerSecret`, `hideToken` on response text. It parses problem+json into `PlaneHttpError { status, code, detail }`, which `classify()` maps by `status`. Retries: 429 waits `Retry-After` (≤ 60 s, 3 tries) on any method, and GETs also go through `withRetry` on 5xx and network errors. `listAll(path, query)` pages the offset envelope (`data`, `next`) with `per_page=100`. |
| `scripts/lib/adapters/plane/html.ts` | The codec: `textToHtml(body)` and `htmlToText(html)` (spec §Text). It is a small tag scanner with no dependency **(O3)**. |
| `scripts/lib/adapters/plane/types.ts` | Wire types: `PlaneWorkItem`, `PlaneState`, `PlaneLabel`, `PlaneMember`, `PlaneCycle`, `PlaneComment`, `PlaneProject`, `PlaneMe`, `PlaneList<T>`. |
| `scripts/lib/adapters/plane/map.ts` | Plane → ttt mapping: state group → status type, priority string ↔ 0–4, work item row → `SourceIssue`, comment → `SourceComment`, current-cycle choice. |
| `scripts/lib/adapters/plane-adapter.ts` | `PlaneAdapter implements TaskSourceAdapter`. |
| `scripts/lib/init/plane-init.ts` | `initPlane(options, paths)`. |
| `scripts/lib/sync/plane.ts` | `syncPlane` = `syncThroughAdapter` with the cycle hook. |
| `scripts/lib/sync/cycle.ts` | `recordCurrentCycle(config, cycle, existingData)`, extracted from `scripts/lib/sync/linear.ts` `resolveCycle` (lines 72–124). Linear's sync calls it with its active cycle mapped to `SourceCycle`. Its behavior does not change. |
| `scripts/lib/adapters/plane/html.test.ts`, `transport.test.ts`, `plane-adapter.test.ts` | Unit tests (see Test plan). |
| `scripts/test-support/plane-mock.ts`, `plane-workspace.ts` | Preloaded fake Plane API and workspace builder for CLI tests, after `trello-mock.ts`/`trello-workspace.ts`. |
| `scripts/plane-source.test.ts` | CLI end-to-end tests. |
| `live/plane.live.ts`, `live/plane-sandbox.ts` | Live check (see Live script). |

### Changed files

- `scripts/lib/adapters/types.ts`: add `"plane"` to `TaskSourceType`.
- `scripts/utils.ts`: `SourceConfig.plane?: { workspace: string }`.
- `scripts/lib/adapters/registry.ts`: the `plane` entry (below) and `planeWorkspaceOf(config)`, which throws naming `ttt init --source plane --workspace <slug>` when the key is missing.
- `scripts/lib/sync/adapter.ts`: optional hook `currentCycle?: (teamId) => Promise<SourceCycle | null>` (below).
- `scripts/lib/sync/linear.ts`: `resolveCycle` delegates to `sync/cycle.ts`.
- `scripts/lib/init/args.ts`: `--workspace <slug>`, a PLANE SOURCE help block, and an example line.
- `scripts/lib/machine/redact.ts` or the docs list of secret names: `PLANE_API_KEY`.

## Registry entry

```ts
plane: {
  type: "plane",
  name: "Plane",
  menu: { label: "Plane Cloud", description: "Work items, states and cycles of a Plane Cloud workspace" },
  singleIssueId: /^[A-Z0-9]+-\d+$/i,
  parseTicketInput: keyedPlaneTicketInput,   // trim + upper-case, like keyedTicketInput but digits allowed in the key
  searchText: searchPlaneText,               // title search over config.teams projects
  capabilitiesOf: () => PLANE_CAPABILITIES,  // static: spec §Capabilities
  createAdapter: (config) => new PlaneAdapter(planeWorkspaceOf(config), new PlaneTransport(...), config.users),
  loadInit: async () => (await import("../init/plane-init.js")).initPlane,
  loadSync: async () => (await import("../sync/plane.js")).syncPlane,
  ownerIdentity: byEmail,
}
```

`missingCapability` is absent: no capability depends on config.

## Adapter methods → Plane v2 endpoints

`{w}` is the workspace slug, `{p}` the project UUID, and `{i}` the work item UUID. Every path is under `/api/v2/workspaces/{w}/` except `/users/me/`.

| Method | Request(s) | Notes |
|---|---|---|
| `validateConnection` | `GET /api/v2/users/me/` | 401 throws `PlaneHttpError(401)`, so the error is `auth` (exit 5). |
| `getTeams` | `GET projects/` (all pages) | → `{ id, name }`. Init also reads `identifier` and `cycle_view`. |
| `getUsers(p)` | `GET members/?expand=member` (workspace roster) | → `{ id: member.id, email, displayName: display_name }`. Results are cached per run, since creator and assignee mapping need the workspace roster. |
| `getStatuses(p)` | `GET projects/{p}/states/?order_by=sequence` | → `{ id, name, type: group→type, position }`. Cached per run. |
| `getLabels(p)` | `GET projects/{p}/labels/` | Cached per run. |
| `getCurrentCycle(p)` | `GET projects/{p}/cycles/` (all pages) | Picks the cycle with `start_date ≤ now < end_date`, the later `start_date` on overlap. Returns null when `cycle_view` is off or no cycle matches. The cycle's `timezone` is applied to its timestamps before comparing. |
| `getIssues(opts)` | `GET projects/{p}/work-items/?expand=state,assignees,labels,parent&fields=all&state_id__in=…&assignee_id__in=…&label_id__in=…&cycle_id=…&order_by=-created_at` | Names are resolved to ids through the cached states, labels, and members. A name the project lacks returns `[]` for that filter, never an unfiltered list. `excludeLabels` and `creator` are applied on ttt's side (`created_by_id` → member). Each row is cached as `rowCache[id]` for one `getIssue`. |
| `getIssue(i)` | The cached row (consumed once) or `GET projects/{p}/work-items/{i}/?expand=state,assignees,labels,parent`, plus `GET projects/{p}/work-items/{i}/comments/?expand=actor&order_by=created_at&per_page=200` (all pages) | A 404 returns null. Other errors throw (Linear/Trello contract). Comments with `hidden_at` set are dropped. `body = htmlToText(comment_html)`, `user = actor.display_name`, `authorId = actor_id`. Parent identifier = `<project identifier>-<parent.sequence_id>`. A parent in another project costs one more GET for its `identifier`. |
| `searchIssue(id)` | `GET work-items/{identifier}/?expand=state,assignees,labels,parent` + comments | Always fresh: never the row cache. Claim and pickup rely on that. |
| `updateIssueStatus(i, s)` | `PATCH projects/{p}/work-items/{i}/` `{ state_id }` | A write: retried only on 429. |
| `addComment(i, body)` | `POST projects/{p}/work-items/{i}/comments/` `{ comment_html: textToHtml(body) }` | Succeeds only on 201. |
| `createIssue(o)` | `POST projects/{p}/work-items/` `{ name, description_html, priority, state_id, parent_id, assignee_ids, label_ids, estimate }`; then, when `o.cycleId` is set, `POST projects/{p}/cycles/{c}/work-items/` `{ add: [id] }` | A failed cycle add returns `{ success:false, created:true, issue }` (spec §create). `parentIssueId` arrives as a UUID (`create.ts` resolves the parent first). `estimate` is the human input (point value). |
| `updateIssue(i, f)` | `PATCH projects/{p}/work-items/{i}/` with the given fields (`assignee_ids:[id]` for `assigneeId`, `parent_id`, `label_ids`, `estimate`) | One request. |
| `cancelIssue(i)` | Cached states → the lowest-`sequence` `cancelled` group state → `PATCH { state_id }` | No such state is a refusal. |
| `addRelation(i, type, j)` | `blocks`: `POST projects/{p}/work-items/{i}/dependencies/` `{ relation_type: "blocking", work_item_ids:[j] }`. `blocked_by`: same with `"blocked_by"`. `related`: `GET work-item-relation-definitions/` (the active definition whose `outward` label is "relates to"), then `POST projects/{p}/work-items/{i}/relations/` `{ relation_definition_id, direction: "relates to", work_item_ids:[j] }` | Endpoint names per [dependencies](https://developers.plane.so/api-reference/v2/work-item-dependencies/overview.md) and [relations](https://developers.plane.so/api-reference/v2/work-item-relations/overview.md). The definitions list is per [relation definitions](https://developers.plane.so/api-reference/v2/work-item-relation-definitions/overview.md). An existing identical relation is skipped by Plane without error. |
| `getInitData(p)` | Projects, members, states, labels, current cycle | Init uses it. |
| `claimIssue`, `claimTargetOf`, `pullRequestOf`, `readPullBody`, `writePullBody` | Absent | **(O1)**: the claim is the status write and read-back in `scripts/claim/source.ts` `pushRemoteStatus`. |
| `supportsEstimate` | `true` | |

Project of an item: the adapter is built for the workspace. Methods that take only an item UUID use the dev project (`config.teams[local.team].id`), passed in the constructor. For items in other projects (a parent, `show` of another project's id), `searchIssue` reads through the identifier route and keeps the item's `project_id`, so later writes go to the right project path. `sourceId` stays the bare UUID. A `Map<itemId, projectId>` filled by every read routes writes, falling back to the dev project.

## Init flow (`plane-init.ts`)

1. Key: `PLANE_API_KEY` from the environment. When it is missing and the session is interactive, prompt with masked input and offer to write `.ttt/.env` (Trello's flow); otherwise exit 5 naming the variable **(O4)**.
2. `--workspace` (required headless) → `validateConnection`, then `GET projects/` and `GET members/?expand=member`.
3. Dev project: `--team` matches the identifier (case-insensitive) or the name. Interactive init offers a select list. If the workspace has no projects, exit 7.
4. Current user: `--user` email, else the `/users/me` email. It must be in the roster.
5. States of the dev project → default status mapping (spec §init). Interactive init offers Linear's `selectStatusMappings` prompts, fed `SourceStatus` with the mapped types.
6. Labels, label filter (`selectLabelFilter`), status source (`selectStatusSource`).
7. Current cycle (`getCurrentCycle`) → `config.current_cycle`.
8. Write `config.toon` and `local.toon` through the existing file-ops helpers, then print the `--json` result (spec §init).

## Sync path

`syncPlane` calls `syncThroughAdapter` with:

- `sourceName: "Plane"`, `sourceType: "plane"`, `noun: { one: "work item", many: "work items" }`
- `connectionHelp: ["Check PLANE_API_KEY (environment or .ttt/.env) and that it can read workspace <slug>."]`
- `currentCycle: (teamId) => adapter.getCurrentCycle(teamId)`, the new optional hook.

The change to `syncThroughAdapter`, kept small:

```ts
// before Phase 2
let cycleScope: { cycleId?: string; cycleName: string } | undefined;
if (hooks.currentCycle) {
  const cycle = await hooks.currentCycle(teamId);
  cycleScope = await recordCurrentCycle(config, cycle, existingData);   // sync/cycle.ts, Linear's rules
}
// getIssues({... cycleId: cycleScope?.cycleId })
// saveSynced(cycleScope ? { cycleId: cycleScope.cycleId ?? `team:${teamId}`, cycleName: cycleScope.cycleName } : hooks.cycleOf(...))
```

Trello and the forges pass no hook, so their path is unchanged. `cycleOf` stays required. Plane gives `cycleOf: (teamId, name) => ({ cycleId: `team:${teamId}`, cycleName: name ?? "Project" })`, which is used only if the hook is removed.

The row cache makes Phase 3's `adapter.getIssue(issue.sourceId)` cost one comments request per item (spec §Rate limiting).

## HTML codec **(O3)**

```text
textToHtml(body):
  for each line, tracking fence state (a line matching /^```/ toggles it):
    in fence or on a fence line → append escape(line) + "\n" to the current <pre><code> buffer
    blank line                 → close nothing; paragraphs are per line
    other                      → "<p>" + escape(line) + "</p>"
  each fence buffer → "<pre><code>" + buffer (without the final "\n") + "</code></pre>"
escape: & → &amp;  < → &lt;  > → &gt;  " → &quot;

htmlToText(html):
  scan tags; inside <pre>…</pre>: drop tags, <br> → "\n", decode entities, keep every other char
  outside: </p> </div> </li> </h1-6> </blockquote> <br> → "\n"; drop other tags; decode entities
  normalize "\r\n" → "\n"; collapse 3+ "\n" → 2; trim
decode: &amp; &lt; &gt; &quot; &#39; &#x27; &nbsp;(→ space) and numeric &#NNN; / &#xHH;
```

Why the fence lines go inside `<pre>`: `parseHandoffs` finds the block by its fence line (`toon ttt-handoff`, with a space), and a `class` attribute cannot carry that and may be stripped by the sanitizer. With the fence inside the code element, the HTML needs only `<p>`, `<pre>`, and `<code>`, which a sanitizer for a rich-text editor keeps. A reader in Plane sees the fence lines inside the code block, which is acceptable for machine blocks.

Plane rewrites stored HTML (it sanitizes on write), so the codec is tested twice. Unit tests check `htmlToText(textToHtml(b)) ⊇ b`'s blocks for generated handoff and declaration bodies, including values with `<`, `>`, `&`, quotes, `:`, `[2]:`, unicode, and two-space indentation. Live slice 4 then checks the same property after the round trip through Plane: `parseHandoffs(htmlToText(stored.comment_html))` deep-equals the posted block. If Plane turns newlines in `<pre>` into `<br>` or wraps lines in `<span>`, the decoder already handles it. If live shows another rewrite, the decoder gets a case and a regression test from the stored HTML.

## Test plan

Mock transport, as the forge tests do (`scripts/lib/adapters/forge/transport.test.ts`, `scripts/test-support/forge-mock.ts`):

- `html.test.ts`: codec round-trip property over `handoffBody` and `declarationBody` fixtures. Decoding stored-HTML variants (`<br>` inside `<pre>`, `<span>`-wrapped code, `&#39;`, `&nbsp;`). `<p></p>` reads as empty.
- `transport.test.ts`, with a fake `fetch`: the header is `X-Api-Key`. A 401 becomes `auth` and the key never appears in the error. Echoed key text is hidden. 429 with `Retry-After: 2` is waited out (timer injected) and retried. A 429 on POST is retried and a 500 on POST is not. A 500 on GET is retried. problem+json `code`/`detail` appear in the message. Pagination follows `next` until `null`.
- `plane-adapter.test.ts`, with a fake transport recording requests: group → type mapping, priority mapping, `getIssues` filter query, the empty result for an unknown status name, the row cache consumed once, `searchIssue` using the identifier route, hidden comments dropped, `authorId = actor_id`, cancel choosing the cancelled-group state and refusing without one, create plus a failed cycle add giving `created: true`, `addRelation` endpoints, and the cross-project parent identifier.
- `scripts/test-support/plane-mock.ts`: a `bun --preload` fake of the v2 routes above over a JSON state file (projects, states, members, cycles, items, comments). It stores `comment_html` after a sanitizer-like rewrite (`\n` in `<pre>` → `<br>`) so the CLI tests exercise the decoder. It has failure switches like `MOCK_TRELLO_*` (`MOCK_PLANE_FAIL_PATCH`, `MOCK_PLANE_429_ONCE`, `MOCK_PLANE_LOSE_PATCH`).
- `scripts/plane-source.test.ts` (CLI via `runCli`): `init --json`, sync into the current cycle with a cycle change moving history, claim success, claim refused when moved on (exit 8), claim when the read-back disagrees, `status --set`, comment, handoff → pickup → rerun posting nothing, declare, create into the cycle, edit relations, assign, cancel, done, `capabilities --toon`, and a missing `PLANE_API_KEY` exiting 5.
- Updated tests: `scripts/capabilities.test.ts` (`sources` gains `plane`), `scripts/source-routing.test.ts` (`PROVIDER_MODULE` regex gains `sync\/plane` if the test lists sync modules by name), `scripts/machine-docs.test.ts` (docs list `plane`), `scripts/public-exports.test.ts` if `TaskSourceType` is in the public surface.

## Live script outline (`live/plane.live.ts --slice <n>`)

Env: `PLANE_API_KEY`, `PLANE_LIVE_WORKSPACE` **(O5)**. `live/plane-sandbox.ts` creates a project named `ttt-live-<slice>-<yyyymmddHHMM>` with identifier `TL<ddHHMM>`, seeds it over the API (states exist by default; it adds a cycle spanning today, labels, and items), and deletes it in a `finally`. The delete refuses any project whose name lacks the `ttt-live-` prefix. `--sweep` deletes `ttt-live-*` projects older than a day. The key is never printed. Each slice runs real `ttt` in a temp workspace (`live/harness.ts`).

1. Auth and init: `init --source plane --workspace … --team TL… -y --json`. The output shape matches. A bad key exits 5.
2. Sync and cycle: items in and out of the cycle, assigned and not. `cycle.toon` holds exactly the in-cycle assigned ones, and `config.current_cycle` matches.
3. Claim, status, done: a claim moves the item and reads it back, a second claim is refused with exit 8, `status --set in-review` works, and `done` reaches the done state with its comment.
4. **P1** handoff round-trip: post a handoff whose values contain `<`, `&`, `"`, `:`, unicode, and blockers. Read `comment_html` raw over the API and save it as a fixture. `parseHandoffs(htmlToText(...))` deep-equals the block, `pickup` lists it, rerunning the handoff posts nothing (comment count unchanged), and `declare` followed by a `latestRisk` read returns the risk.
5. Create, edit, assign, cancel: parent, priority, labels, estimate, `--blocks`, and `--related` read back through the API. Cancel lands in the cancelled group.
6. **P4** rate limit: seed 70 assigned items, then `ttt sync`. It completes, the log shows any 429 waits, and the request count is ≤ N + 10.
7. **P2** identity: a comment's `actor_id` equals `/users/me` `id`, the roster has an email for each member, and the browse URL format (`https://app.plane.so/<slug>/browse/<identifier>/`) opens.

`bunx tsc -p live` type-checks it. It is not shipped.

## Docs to update

- `README.md` and `README.zh-TW.md` in one commit, with matching sections: the intro source list, a "Plane" section (init, key, ticket ids, cycles, claim semantics, formatting limits), the `ttt init` examples, the `ttt sync <id>` note, the environment variable table (`PLANE_API_KEY`), the handoff "A block's `by` is…" sentence (Plane: configured email, as Linear), and the concepts table (add a Plane column: workspace, project, state + group, cycle, work item, label, member).
- `docs/machine-interface.md` and `.zh-TW.md` together: the secret names list (line ~103), the `init --json` table (a Plane row), and the `source` enum (line ~170).
- `bundled-skills/managing-linear-tasks/index.md`: list Plane among the sources. Add a short `plane.md` if the forge note has a counterpart.
- `CLAUDE.md`: the intro sentence and the adapters row ("Linear, Trello, local board, GitHub, GitLab, Plane"), and `PLANE_API_KEY` in the credentials rule.
- `package.json` `keywords`: add `plane`.
- `docs/state-models/README.md`: mention Plane under "an adapter source" in the ticket row. No `configs.mjs` row **(O1)**.

## State models

With O1 = Linear parity, a Plane claim is the adapter-source claim (status write + read-back) that `ticket/` models for Trello. Cycles and the sync hook do not change the merge (`sync-merge/` models one ticket through `saveSynced`, which is unchanged). So no `configs.mjs` row is added. `node docs/state-models/run.mjs` reruns because `sync/adapter.ts` changes, and every verdict must stay the same.

If O1 = claim with assignee, add `cache/configs.mjs` rows `plane-claim` and `without/P1`. They model the PATCH of `state_id` plus `assignee_ids` as one step with replace semantics and the re-read's contested rule. Like `forge-single-assignee`, they would break `ExclusiveClaim` when both reads precede both writes, and the README would document that.

## Rejected alternative

**Plane API v1 with `comment_stripped` for reading.** v1 is what the brief named and what most community clients use. It has `cycle_view=current` on the cycles list, which saves the date comparison. It was rejected for three reasons:

1. `comment_stripped` is Plane's tag-stripped text. It drops the line structure of `<p>` blocks and is derived by Plane's own rules, so ttt cannot guarantee a `toon` block reads back byte-equal. Decoding `comment_html` with ttt's own codec keeps that guarantee under ttt's control.
2. v1 embeds full objects and has no identifier route in its reference, so each identifier lookup costs extra requests (search or project resolution) under a 60/minute budget.
3. v2 is documented as current, with stable problem+json `code`s and `Retry-After`. v1 is kept only "for existing integrations".

**Also rejected: forge-style claim (`claimIssue`) by default.** See O1. It adds an assignee write whose replace semantics cannot make the claim exclusive, plus a state-model row, for no gain over Linear's documented window.
