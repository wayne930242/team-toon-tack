# Plane Cloud source: design (draft)

Status: draft. It follows [spec.md](spec.md) (proposed). Every row of [decision.md](decision.md) is confirmed or grounded.

## Shape

Plane goes behind the existing source seam: a registry entry, an adapter, an init flow, and a sync that reuses `syncThroughAdapter`.
Two places that today import the Linear SDK directly become source-agnostic behind registry hooks, so that Plane gets them too:

- The completion modes and parent rules (`scripts/lib/done/linear-handler.ts`, `parent-issue.ts`).
- The full read-back in `done` (`scripts/done-job.ts:37,186-192,303-329` → `scripts/lib/sync/single.ts`).

Linear's behavior and tests stay as they are.
Commands still reach the source only through `TaskSourceAdapter`, `SourceCapabilities`, and registry hooks. `scripts/source-routing.test.ts` keeps failing any command that compares source names.

## New files

| File | Purpose |
|---|---|
| `scripts/lib/adapters/plane/transport.ts` | `PlaneTransport`: `fetch` against `https://api.plane.so`, header `X-Api-Key` read through an injected `readKey()` on every request, `registerSecret`, `hideToken`. Parses problem+json into `PlaneHttpError { status, code, detail }`, which `classify()` maps by status. One retry loop with two separate counters: 429 → wait `Retry-After` (seconds or HTTP date, ≤ 60 s, 3 tries, any method), and GET 5xx or network error → 2^n × 500 ms (≤ 8 s, 4 tries). It does not wrap `withRetry`, because `isTransientError` also treats 429 as transient (`scripts/lib/retry.ts:33`), which would double-count. `listAll(path, query, {max})` pages the v2 offset envelope (`data`, `next`) at `per_page=200`. `v1(path)` reaches `/api/v1/` with the same key. |
| `scripts/lib/adapters/plane/html.ts` | `textToHtml`, `htmlToText`, and `imageRefs(html)`: the codec exactly as spec §Text, a small tag scanner with no dependency. |
| `scripts/lib/adapters/plane/types.ts` | Wire types: `PlaneWorkItem`, `PlaneState`, `PlaneLabel`, `PlaneMember`, `PlaneCycle`, `PlaneComment`, `PlaneAttachment`, `PlaneProject`, `PlaneMe`, `PlaneList<T>`. |
| `scripts/lib/adapters/plane/map.ts` | Group → type (one table; `cancelled`→`canceled`), priority ↔ 0–4, row → `SourceIssue` (including `teamId = project_id`), comment → `SourceComment`, `activeCycle(cycles, now)` (spec §sync rule). |
| `scripts/lib/adapters/plane/files.ts` | `downloadPlaneFiles(issue, full, attachments, comments, outputPath)` for the sync hook: attachment list → v1 redirect download; image refs → resolver by form (spec §Files) → the existing `downloadRemoteFile` path and `downloadEmbeddedImages`. |
| `scripts/lib/adapters/plane/search.ts` | `searchPlaneText(options)`: the description-search scan (spec §show). |
| `scripts/lib/adapters/plane-adapter.ts` | `PlaneAdapter implements TaskSourceAdapter`. |
| `scripts/lib/done/modes.ts` | The mode logic moved out of `linear-handler.ts` (simple, strict_review, upstream_*, the default mode), unchanged except that every source call goes through `CompletionPort` and log lines use `port.name`. |
| `scripts/lib/done/adapter-port.ts` | `adapterCompletionPort(config)`: a `CompletionPort` over `TaskSourceAdapter`. |
| `scripts/lib/init/plane-init.ts` | `initPlane(options, paths)`. |
| `scripts/lib/sync/plane.ts` | `syncPlane`. |
| `scripts/lib/sync/cycle.ts` | `recordCurrentCycle(config, cycle: SourceCycle \| null, existingData)`, extracted from `scripts/lib/sync/linear.ts:72-124` with its messages unchanged. |
| `scripts/lib/sync/adapter-single.ts` | `fetchOneThroughAdapter(id, config)` and `syncOneThroughAdapter(id, ctx)`: the single-ticket path of the adapter sync without push. It returns the stored `Task`. |
| Tests | `scripts/lib/adapters/plane/{html,transport,map,files,search}.test.ts`, `plane-adapter.test.ts`, `scripts/lib/done/adapter-port.test.ts`, `scripts/test-support/plane-mock.ts`, `plane-workspace.ts`, `scripts/plane-source.test.ts`. |
| Live | `live/plane.live.ts`, `live/plane-sandbox.ts`. |

## Changed files

- `scripts/lib/adapters/types.ts`:
  - `"plane"` in `TaskSourceType`.
  - `SourceIssue.teamId?: string`, the team (project) the item is in, filled by Plane.
  - An optional `getChildren?(parentSourceId): Promise<{ identifier: string; state?: { name: string; type: string } }[]>`.
- `scripts/utils.ts`: `SourceConfig.plane?: { workspace: string }`.
- `scripts/lib/adapters/registry.ts`:
  - The `plane` entry and `planeWorkspaceOf(config)`.
  - New optional `SourceEntry` hooks: `completionPort?: (config) => CompletionPort` and `readBack?: { fetchOne(id, config): Promise<Task | null>; syncOne(id, ctx): Promise<Task | null> }`.
  - Linear's entry gets both: `linearCompletionPort`, wrapping `updateIssueStatus`, `updateParentStatus`, and `updateParentToTesting` from `scripts/lib/linear.ts` and `parent-issue.ts`; and `fetchIssueDetail`/`syncSingleIssue` from `sync/single.ts`, imported lazily.
  - The `searchText` doc comment stays as it is.
- `scripts/lib/done/handler.ts`: `completionModes ? handleModeCompletion(context, sourceOf(config).completionPort!(config)) : handleAdapterCompletion(context)`.
- `scripts/lib/done/linear-handler.ts`: shrinks to the Linear port. `handleUpstreamCompletion`'s existing `deps` injection becomes the port, so `linear-handler.test.ts` keeps passing with a port built from its stubs.
- `scripts/done-job.ts`: `fetchFromSource` and the post-completion read-back call `sourceOf(config).readBack` when `fullReadBack`. The verification message uses `getSourceName(config)`, not the literal "Linear".
- `scripts/lib/sync/adapter.ts`: an optional `currentCycle` hook (below). The per-ticket body becomes a helper shared with `adapter-single.ts`.
- `scripts/lib/sync/linear.ts`: `resolveCycle` maps its active cycle to `SourceCycle` and calls `recordCurrentCycle`.
- `scripts/lib/init/args.ts`: `--workspace <slug>`, a PLANE SOURCE help block, and an example.
- Docs (below).

## `CompletionPort`

```ts
export interface CompletionPort {
  /** Source name in log lines ("Linear", "Plane") */
  name: string;
  /** Move the ticket to a status of the dev team by name */
  moveTo(task: Task, statusName: string): Promise<SourceWrite>;
  /** Parent to `status` once no sibling is unfinished */
  updateParentStatus(parentId: string, childId: string, status: string): Promise<ParentUpdateResult>;
  /** Parent to its QA/PM team's testing status once siblings are finished or handed off */
  updateParentToTesting(parentId: string, childId: string, qaPmTeams: QaPmTeamConfig[], devTestingStatus?: string): Promise<ParentUpdateResult>;
}
```

`adapterCompletionPort` builds these from adapter methods:

- **`moveTo`**: `getStatuses(devTeamId)`, find the name, then `updateIssueStatus`. An unknown name is `not_found`, as in `scripts/lib/linear.ts:46-55`.
- **The parent updates**:
  1. `searchIssue(parentId)`: the parent's `teamId`.
  2. The `config.teams` entry with that id. None is `{success:false}`.
  3. For testing: the `qa_pm_teams` entry of that key. None is `{success:false}`.
  4. `getStatuses(parentTeamId)`: the target state. None is `{success:false}`.
  5. `getChildren(parent.sourceId)`: Plane's workspace list `?parent_id=&expand=state`, all pages. Then `listUnfinishedSiblings(children, childId, handoffStatuses)`. Non-empty is `{success:false, unfinishedChildren}`.
  6. `updateIssueStatus(parent.sourceId, target.id)`.
  7. Errors print `Failed to update parent issue: …` and return `{success:false}`, as `parent-issue.ts:127,210` do.

## Registry entry

```ts
plane: {
  type: "plane",
  name: "Plane",
  menu: { label: "Plane Cloud", description: "Work items, states and cycles of a Plane Cloud workspace" },
  singleIssueId: /^[A-Z0-9]+-\d+$/i,
  parseTicketInput: (input) => ({ ok: true, id: input.trim().toUpperCase() }),
  searchText: searchPlaneText,
  capabilitiesOf: () => PLANE_CAPABILITIES,          // static, spec §Capabilities
  createAdapter: (config) => new PlaneAdapter(planeWorkspaceOf(config), devTeamIdOf(config), new PlaneTransport(readPlaneKey), config.users),
  completionPort: adapterCompletionPort,
  readBack: { fetchOne: fetchOneThroughAdapter, syncOne: syncOneThroughAdapter },
  loadInit: async () => (await import("../init/plane-init.js")).initPlane,
  loadSync: async () => (await import("../sync/plane.js")).syncPlane,
  ownerIdentity: byEmail,
}
```

`devTeamIdOf` reads `local.toon` `team` through the loaded config. Without one, the adapter routes writes only by the project ids it has read (below).

## Adapter methods → endpoints

`{w}` is the workspace slug, `{p}` the project UUID, and `{i}` the work item UUID. Paths are relative to `/api/v2/workspaces/{w}/` unless they say otherwise.

| Method | Request(s) | Notes |
|---|---|---|
| `validateConnection` | `GET /api/v2/users/me/` | |
| `getTeams` | `GET projects/` | Rows with `archived_at` null |
| `getUsers` | `GET members/?expand=member` | The workspace roster, cached per process |
| `getStatuses(p)` | `GET projects/{p}/states/?order_by=sequence` | Cached per process and project |
| `getLabels(p)` | `GET projects/{p}/labels/` | Cached |
| `getCurrentCycle(p)` | `GET projects/{p}/cycles/` | `activeCycle()`; null when `cycle_view` is off |
| `getIssues(o)` | `GET projects/{p}/work-items/?expand=state,assignees,labels,parent&fields=all&state_id__in&assignee_id__in&label_id__in&cycle_id&order_by=-created_at&per_page=200` | Names become ids from the caches; an unknown name gives `[]`. `excludeLabels` and `creator` are filtered on ttt's side, before `limit`. Rows are cached for one `getIssue` each. |
| `getIssue(i)` | The cached row (consumed once), or `GET projects/{p}/work-items/{i}/?expand=…`; plus `GET projects/{p}/work-items/{i}/comments/?expand=actor&order_by=created_at&per_page=200` (all pages) | 404 → null. `hidden_at` comments are dropped. Attachments are left to the sync hook. |
| `searchIssue(id)` | `GET work-items/{identifier}/?expand=…` + comments | Never reads the cache. 404, or `archived_at` set → null. |
| `updateIssueStatus` | `PATCH projects/{p}/work-items/{i}/ {state_id}` | |
| `addComment` | `POST projects/{p}/work-items/{i}/comments/ {comment_html}` | |
| `createIssue` | `POST projects/{p}/work-items/`, then `POST projects/{p}/cycles/{c}/work-items/ {add}` | A failed second step gives `created: true` |
| `updateIssue` | `PATCH projects/{p}/work-items/{i}/` | `assignee_ids: [id]` |
| `cancelIssue` | Lowest-`sequence` `canceled`-type state → PATCH | |
| `addRelation` | `blocks`/`blocked_by`: `POST projects/{p}/work-items/{i}/dependencies/ {relation_type, work_item_ids}`. `related`: `GET work-item-relation-definitions/` → `POST projects/{p}/work-items/{i}/relations/ {relation_definition_id, direction: "relates to", work_item_ids}` | |
| `getChildren(i)` | `GET work-items/?parent_id={i}&expand=state&fields=identifier,state_id` (all pages) | Types from the group table |
| `getInitData` | Projects, members, states, labels, cycle | |

**Project routing.** Every read records `itemId → project_id` in a map. Writes take their project from the map, falling back to the dev project. Because `searchIssue` reads by identifier, a ticket from another project (a parent, or `show OTHER-3`) is routed correctly.

## Init flow

As spec §init, steps 1–10. It reuses `writeDotEnv`, `getDefaultStatusTransitions`, `buildUsersConfig`, `buildLabelsConfig`, `selectStatusMappings`, `selectDevTestingStatus`, `selectQaPmTeams`, `selectCompletionMode`, `selectLabelFilter`, and `selectStatusSource`. The Linear-typed inputs are fed Plane data mapped to `{id, name, type}`.
`selectQaPmTeams` needs a states map per project, so interactive init reads the states of each project the user selects: one request per selected project.

## Sync path

```ts
// syncPlane
await syncThroughAdapter(config, localConfig, options, {
  sourceName: "Plane", sourceType: "plane",
  noun: { one: "work item", many: "work items" },
  connectionHelp: [`Check PLANE_API_KEY (environment or .ttt/.env) and that it can read workspace ${slug}.`],
  cycleOf: (teamId, name) => ({ cycleId: `team:${teamId}`, cycleName: name ?? "Project" }),
  currentCycle: (teamId) => adapter.getCurrentCycle(teamId),
  downloadFiles: downloadPlaneFiles,
});

// syncThroughAdapter, before Phase 2, full sync only
const scope = hooks.currentCycle && !singleIssueId
  ? await recordCurrentCycle(config, await hooks.currentCycle(teamId), existingData)
  : undefined;
// getIssues({ ..., cycleId: scope?.cycleId })
// saveSynced(scope ? { cycleId: scope.cycleId ?? `team:${teamId}`, cycleName: scope.cycleName } : hooks.cycleOf(...))
```

Trello and the forges pass no `currentCycle`, so their path is unchanged.
For a single-ticket sync, a source with the hook passes `config.current_cycle` (or `team:<id>`) to `saveSynced`, the cycle a full sync last recorded.

## Description search

`searchPlaneText` runs:

1. `getUsers` (one request): assignee and creator mapping.
2. `transport.listAll("work-items/", { project_id__in, assignee filters, priority, fields, expand, order_by: "-updated_at", per_page: 200 }, { max: 2000 })`.
3. Filtering on ttt's side, in order: status substring, label substring, creator, assignee `match`, and the term in `name` or `htmlToText(description_html)`.
4. A stop at 500 matches, and the scan-cap warning when `next` was still set at 2,000 rows.

Rows map to `SourceIssue`, as `searchLinearText` returns them.

## Files

`downloadPlaneFiles` is the `downloadFiles` sync hook (`scripts/lib/sync/adapter.ts:73-80`).

- **Attachments**: `GET …/attachments/?is_uploaded=true`, then for each, `downloadRemoteFile(v1AttachmentUrl, ticketId, attachment.id, outputPath, { headers: {"X-Api-Key": key} })`.
  - `downloadRemoteFile` is today private to `files.ts`. Export it, or add a `downloadPlaneFile` beside `downloadLinearFile` (`files.ts:201-215`). The latter is preferred: one function per source, as today.
- **Images**: `imageRefs(description_html)` and `imageRefs(comment_html)` for each comment give the `src` values.
  - The resolver maps each to a download URL and headers (spec §Files).
  - `downloadEmbeddedImages` is called with a downloader that applies that mapping. It skips duplicates already listed as attachments.

## Test plan

- `html.test.ts`:
  - Round-trip over `handoffBody` and `declarationBody` fixtures with `<`, `>`, `&`, `"`, `'`, `[2]:`, CJK text, and two-space indentation.
  - A fence with no closing line, an indented fence and a `~~~` fence (not fences), and a handoff embedded in other text.
  - Stored-HTML variants: `<br>` in `<pre>`, `<span>` inside `<code>`, `&#39;`, `&nbsp;`, and `<li><p>` nesting giving one line.
  - `<p></p>` reads as empty, and `imageRefs` finds `<img>` and `<image-component>`.
  - After live slices 4 and 9, their fixtures are added.
- `transport.test.ts`, with a fake `fetch`:
  - Uses `X-Api-Key`, and reads the key on each request: change it between two calls and see the change.
  - A 401 becomes `auth`, and the key is absent from errors and echoed bodies.
  - `Retry-After: 2` and an HTTP-date `Retry-After` are waited out, through an injected clock.
  - A 429 POST is retried, a 500 POST is not, and a 500 GET is retried 4 times.
  - The 429 and 5xx budgets are counted separately.
  - Paging follows `next`, and `max` stops it.
- `map.test.ts`: the group table, priority, and `activeCycle` with inclusive day ranges, timezones (a UTC+9 cycle at 23:30 UTC), overlap tie-breaks, and undated cycles.
- `plane-adapter.test.ts`, with a fake transport:
  - The filter query, and the empty result for an unknown status.
  - The cache consumed once, and `searchIssue` uncached.
  - Hidden comments dropped, `authorId`, cancel choosing the right state or refusing, create with `created: true`, and the `addRelation` routes.
  - Project routing for a cross-project parent, and `getChildren`.
- `files.test.ts`: the resolver for each form, the key kept off other origins, and file names.
- `search.test.ts`: the term in the description only, the scan cap and its warning, the 500 cap, and the status and label substrings.
- `adapter-port.test.ts`: each mode through the adapter port with a fake adapter, mirroring `linear-handler.test.ts`. Existing `linear-handler.test.ts` and `parent-issue.test.ts` pass unchanged.
- `scripts/plane-source.test.ts`: CLI end to end against `plane-mock.ts` (routes in spec §Fake Plane API). It covers:
  - `init --json`, including unknown `--team`/`--user` → exit 7 and nothing written, and a missing key → exit 5.
  - Sync with a cycle change, the request-count bound, and files in `.ttt/output/`.
  - Claim, claim refused, claim with the read-back lost (`MOCK_PLANE_LOSE_PATCH`), and `status --set`.
  - Comment, handoff → pickup → rerun posting nothing, and declare.
  - Create in the cycle, and `MOCK_PLANE_FAIL_CYCLE_ADD` → `created: true`.
  - Edit relations, assign, and cancel.
  - Done in each mode, with read-back.
  - `show --query`, `capabilities --toon`, a 429, and the echoed key hidden.
- Updated tests:
  - `scripts/capabilities.test.ts`: `sources` gains `plane`.
  - `scripts/source-routing.test.ts`: `PROVIDER_MODULE` gains `sync\/plane`, if it names sync modules; `done-job.ts` no longer imports `sync/single.js`.
  - `scripts/machine-docs.test.ts` and `scripts/public-exports.test.ts`, where they list sources or types.

## Live script

`live/plane-sandbox.ts`:

- `createProject(slice)`: `POST projects/` with name `ttt-live-<slice>-<yyyymmddHHMM>` and identifier `TL<ddHHMM>`.
- `seed(...)` adds cycles, labels, and items over the API.
- `deleteProject(id)` refuses any name without the `ttt-live-` prefix.
- `--sweep` deletes `ttt-live-*` projects older than a day.
- The env is `PLANE_LIVE_WORKSPACE` and `PLANE_API_KEY`. The key is never printed.

`live/plane.live.ts --slice <n>` runs slices 1–10 as in the spec's §Live slices table, through `live/harness.ts`, each with its pass condition as an assertion. `bunx tsc -p live` type-checks it.

## Docs to update

- `README.md` and `README.zh-TW.md` in one commit, with matching sections:
  - The intro source list, and a "Plane" section: init and key, ticket ids, cycles, claim semantics, completion modes, files, search limits, and formatting.
  - The `ttt init` examples and the `ttt sync <id>` note.
  - The environment table (`PLANE_API_KEY`), the handoff `by` sentence (Plane: the configured email), and a Plane column in the concepts table.
- `docs/machine-interface.md` and `.zh-TW.md` together: the secret names, a Plane `init --json` row, and the `source` enum.
- `bundled-skills/managing-linear-tasks/index.md`: list Plane. Add a short `plane.md` beside `forges.md`.
- `CLAUDE.md`: the intro, the adapters row, the credentials rule (`PLANE_API_KEY`), and `scripts/lib/done/` now being shared by sources with completion modes.
- `package.json` `keywords`: add `plane`.
- `docs/state-models/README.md`: name Plane in the ticket row ("on an adapter source" and full read-back). No `configs.mjs` row.

## State models

The claim stays the adapter-source status write with a read-back (O1).
Completion and read-back reuse the logic the ticket model already checks for Linear (`ClaimExitMeansShared`, `DoneExitMeansEvidence`, `UpdateReachesDoneTarget`), now behind ports.
`sync-merge` is untouched: `saveSynced` does not change.
So no row is added. `node docs/state-models/run.mjs` reruns, because done, sync, and claim-adjacent code changes, and every verdict must stay the same.

## Rejected alternatives

- **Plane API v1 with `comment_stripped` for reading.** `comment_stripped` loses line structure under Plane's own rules, so the toon blocks cannot be guaranteed. v1 also has no identifier route, which costs extra requests under the 60/min limit, and v1 is kept only for existing integrations. ttt uses v1 only for the two download routes that v2 does not document.
- **A Plane-specific copy of the completion modes.** It is faster to write, but it would duplicate 250 lines of mode logic whose fallback rules have already needed fixes (`STRICT_FALLBACK_HINT`, `linear-handler.ts:25-26`). The port keeps one copy, and Linear's tests guard it.
- **v1 server-side search for `--query`.** It is cheaper, but its documentation contradicts itself on whether descriptions are searched (decision.md). A scan on ttt's side is predictable, and its limits are stated.
- **Forge-style claim with an assignee write.** Rejected by O1.
