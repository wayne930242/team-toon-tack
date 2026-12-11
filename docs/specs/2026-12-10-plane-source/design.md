# Plane Cloud source: design (draft)

Status: draft. It follows [spec.md](spec.md) (proposed).
Every row of [decision.md](decision.md) is confirmed or grounded, O6 included (boss: "Owner/admin only (Recommended)"). Review findings F001–F026 are folded in (round 3), the first re-check's F001–F030 (round 4), the second re-check's open items plus F031–F032 (round 5), the third re-check's open items plus F033 (round 6), and the fourth re-check's open items plus F034, with the boss's trusted-host decision (round 7), the fifth re-check's open items plus F035–F036 (round 8), and the sixth re-check's open items plus F037–F038, keeping the three-policy design (round 9), the seventh re-check's F030 and F039 (round 10), and the eighth re-check's F030, F039, and F040, with a built-in storage-host set (round 11), and the ninth re-check's F030, F041, and F042 (round 12).

## Shape

Plane plugs in behind the existing source seam: a registry entry, an adapter, an init flow, and a sync through `syncThroughAdapter`.
Several shared paths change so that they no longer assume Linear or a done-named closure. Each change keeps existing sources' behavior:

- The completion modes and parent rules go behind a `CompletionPort`. Linear keeps a compatibility wrapper.
- `done`'s full read-back goes behind registry `readBack` hooks.
- The adapter sync gets a closure predicate (F012) and a current-cycle hook.
- Comment trust gets an `authorUnproven` flag (F002), checked by the shared trust functions.
- Declare and done dedupe use an optional adapter `canonicalBody` method (F015), and the unsigned marker checks skip unproven comments (F028).
- Claim reads classify by the item's own state type when the source reports it (F014).
- `create` reports partial creates with the identifier (F023).
- Credential names, the shared-project allowlist, the target pin, and capabilities learn about Plane (F010, F011, F018).

Commands reach the source only through `TaskSourceAdapter`, `SourceCapabilities`, and registry hooks. `scripts/source-routing.test.ts` keeps passing.

## New files

| File | Purpose |
|---|---|
| `scripts/lib/adapters/plane/transport.ts` | `PlaneTransport`. **Origin rule (F001):** the key is attached only when the parsed URL's origin is exactly `https://api.plane.so` and its path starts with `/api/v1/` or `/api/v2/`. Requests use `redirect: "manual"`, and a redirect is never followed while the key is attached; resolution steps return the `Location` instead. The key is read through `readKey()` on each request and registered with `registerSecret` before use; `hideToken` cleans bodies and thrown fetch errors (F018). problem+json becomes `PlaneHttpError {status, code, detail}`; its `detail` and message pass key redaction, then `strict` (F030). Network and other thrown errors are wrapped the same way, keeping their classification. **Retries:** one loop, two counters. 429: wait `Retry-After` (delta or HTTP date) up to 3 times; above 60 s, throw at once (exit 6). GET 5xx or network: 2^n × 500 ms, up to 4 times. It does not use `withRetry`, whose `isTransientError` treats 429 as transient too (`retry.ts:33`). **Paging (F021):** `listAll(path, query)` uses `paginate=cursor` with a cursor-safe `order_by`, follows `next_cursor` while `has_more`, resends every filter, `order_by`, and `per_page` with each cursor, deduplicates by id, and throws `IncompleteTraversal` on a failure midway. It promises no snapshot. `scanOffset(path, query, {max})` is offset paging for the bounded search only. |
| `scripts/lib/adapters/plane/html.ts` | `textToHtml`, `htmlToText`, `canonical(x) = htmlToText(textToHtml(x))`, and `imageRefs(html, slug) → ImageRef[]` (spec §Text, §Files). `imageRefs(html, slug, policy)` classifies each `src` into `asset`, `attachment`, or `external` and returns only `{kind, id/path, display}`, where an external ref's `display` is `display(src, policy)` (F036); the raw `src` never leaves the function (F030). `htmlToText` takes the display refs from it. URL policy (spec §URL policy, F030, F033, F034) lives in its own module, `plane/urls.ts`, imported here. The module imports nothing from `utils` or the registry. |
| `scripts/lib/adapters/plane/net.ts` | `fetchStorage(fetchUrl, outPath)` (F017): `https:` with no userinfo; one `dns.lookup(host, {all: true})`, refusing if any address is not globally routable (spec list, including IPv4-mapped, NAT64, 6to4, and Teredo forms); then `https.request` with a `lookup` override that returns only the validated address, and `servername` = host, so the socket connects to the checked address and TLS verifies the hostname. Each hop, the first included, runs one per-hop request function in this order: `isStorageHost(host)` (refuse, no resolution, no dial; F041), then the scheme, userinfo, resolution, and address checks, then the connection. A redirect is followed by calling that same function again (at most 10). Streams into the file with a 25 MiB cap and a 30 s `AbortSignal`; **never sends a key**. On failure it returns a reason with any URL reduced to its origin, so storage stays best-effort (F026, F030). `fetchUrl` is never logged or returned. |
| `scripts/lib/adapters/plane/urls.ts` | `urlTokens(text)` (trailing punctuation excluded); `normalizeHost`; `STORAGE_HOSTS` (the built-in constant: `assets.plane.so`, `uploads.plane.so`, `*.amazonaws.com`, `storage.googleapis.com`, `*.blob.core.windows.net`); `isStorageHost(host)`; `UrlPolicy {trusted: Set}` built from `local.toon` `plane_trusted_hosts` only (validated, exit 2 on a bad entry), so the policy needs no network client and no host file (F030); `display(text, policy)` (storage → `https://<host>/`, trusted → unchanged, userinfo/query/fragment → dropped, otherwise byte-identical; no marker, idempotent); `strict(text)` (every URL token → canonical bare origin `https://<host>/` unless already exactly that; no policy input); `hasNonBareUrl(text)`; `unusableName(name)` (`hasNonBareUrl`, or starts with `<unnamed:`); `displayDeep(value, policy)` walking every string of an object; `evidenceAdmissible(body)` (checks the raw fence bytes: every URL token is a canonical bare origin or `https://github.com|gitlab.com|app.plane.so/<path>` with no port, userinfo, `?`, or `#`; both forms are byte-identical under every display policy (a bare origin is also unchanged by `strict`; an evidence path link is not, and `strict` is never applied to fences); depends on no machine state). Unit property tests, for every fixture and every display policy: `display(display(x)) = display(x)`, `strict(strict(x)) = strict(x)`, `display(strict(x)) = strict(x)`; every canonical bare origin is unchanged by `display` and `strict`; every admissible evidence token is unchanged by `display` (no evidence host in the storage set). `evidenceAdmissible` is tested on original decoded fences only, never on strict output, and `strict` of an evidence path link is its bare origin (F030, F033, F034). Imports nothing from `utils` or the registry. |
| `scripts/lib/adapters/plane/types.ts` | Wire types, including `PlaneComment.edited_at` and `updated_by_id`, and `PlaneMember.member_id`. |
| `scripts/lib/adapters/plane/map.ts` | Group → type (`cancelled` → `canceled`), `statusType`, `closed`, priority, row → `SourceIssue` (composite `sourceId`, `statusType`, `closed`, `imageRefs` from description and non-hidden comments, deduplicated by display ref), comment → `SourceComment` (`authorUnproven` rule), `activeCycle(cycles, now)` by timestamps (F020). |
| `scripts/lib/adapters/plane/ids.ts` | `sourceId` encode and decode (`<project>:<item>`). `decodeWireId` is the one decoder for every id the adapter receives (method `sourceId`s, `CreateIssueOptions.parentIssueId`, `addRelation`'s second operand); it refuses a missing `:` or a component that is not a UUID (F009). |
| `scripts/lib/adapters/plane/files.ts` | `downloadPlaneFiles` sync hook, reading `fullIssue.imageRefs` and `fullIssue`'s attachments (F013). **Stage 1** (transport, keyed): attachment list (cursor); v1 attachment detail → must be a 3xx, taking `Location`; v1 asset lookup → `asset_url`. No other API path is requested (F017). **Stage 2:** `fetchStorage` with the ephemeral storage URL. Skips `external` refs (listed with their display ref, without `localPath`). Caps: 20 per ticket and 200 per sync. `Attachment.url` is always the display ref (F030). A redirect `Location` or `asset_url` whose host fails `isStorageHost` is refused before any transfer (warning, no `localPath`, no request to that host); nothing is learned (F030). |
| `scripts/lib/adapters/plane/parent.ts` | `resolveParent(child, parentRef)` (F006): probe `<IDENT>-<sequence_id>` in the child's project first, then the other configured projects, accepting only when the returned `id` equals `parent_id`. Cached by UUID for the process. `childrenComplete(parentSourceId)` (F007, O6): effective workspace relation (`permissions/me/`, owner or admin), the project set (`projects/?include_archived=true`), unconditional `workitem:view` in each active project (`projects/{p}/permissions/me/`), and the inclusive children listing (`archived=true&is_draft=false`) filtered on ttt's side, with unknown projects failing completeness; returns `{complete: true, children}` or `{complete: false, reason}`. The roster role is never consulted. |
| `scripts/lib/adapters/plane/search.ts` | `searchPlaneText(options, config)` (spec §show). |
| `scripts/lib/adapters/plane-adapter.ts` | `PlaneAdapter implements TaskSourceAdapter`, including `principalIdentity()`, `childrenComplete()`, `canonicalBody()` (codec then `display` with the current policy), and `evidenceAdmissible()`. Every returned issue, comment, and attachment passes `displayDeep`; every comment whose fence fails `evidenceAdmissible`, or whose fence `display` would change, gets `authorUnproven`. `getStatuses`, `getLabels`, and `getTeams` return names unchanged for matching, and **omit** every entry whose name is unusable (`unusableName`: a non-bare URL, or the reserved prefix `<unnamed:`), on every call, so no placeholder string ever enters a list; the adapter methods keep returning plain arrays (`adapters/types.ts:304,314,319`). Init uses Plane's raw-list helper, `listRaw(kind)`, which returns `{usable, omitted}`, to detect unusable names before filtering. Work item mapping omits unusable expanded label names too, so `Task.labels` never holds one (F030, F039). A work item in such a state gets `status: "<unnamed: <state id>>"` for display; config can never hold that prefix, so it never matches. Init refuses unusable names. `getUsers` display names and `getCurrentCycle` names are returned in `strict` form (F030). |
| `scripts/lib/done/modes.ts` | The mode logic moved from `linear-handler.ts`, with every source call through `CompletionPort` and log lines prefixed with `port.name`. |
| `scripts/lib/done/adapter-port.ts` | `adapterCompletionPort(context)`. |
| `scripts/lib/init/plane-init.ts` | `initPlane` (spec §init, steps 1–11, write boundary last). |
| `scripts/lib/sync/plane.ts` | `syncPlane`. |
| `scripts/lib/sync/cycle.ts` | `recordCurrentCycle(config, cycle, existingData, { clearWhenNone })`, extracted from `linear.ts:72-124`. Linear passes `false`, so its behavior is unchanged. |
| `scripts/lib/sync/adapter-single.ts` | Plane's `readBack.verify(id, ctx)` (fresh `searchIssue`, ignoring filter and cache; null → `TttError("not_found")`; then `writeTickets("done", …)` with an explicit list of observed fields, never `attachments`, F029, plus `localStatus` derived by `mapRemoteToLocalStatus` with the terminal-`statusType` rule, F032) and `readBack.fetch(id, config)` (`searchIssue` + `sourceIssueToTask`). |
| Tests | Listed in the test plan below. |
| Live | `live/plane.live.ts`, `live/plane-sandbox.ts`. |

## Changed shared files

| File | Change | Finding |
|---|---|---|
| `scripts/lib/adapters/types.ts` | `"plane"` in `TaskSourceType`. Optional `SourceIssue.closed`, `SourceIssue.statusType`, `SourceIssue.imageRefs`, `SourceComment.authorUnproven`. Optional adapter methods `principalIdentity(): Promise<string>`, `childrenComplete(parentSourceId)`, `canonicalBody(text): string`, and `evidenceAdmissible(body): boolean`. | F002, F003, F007, F012, F013, F014, F015, F033 |
| `scripts/utils.ts` | `SourceConfig.plane?: { workspace: string }` | |
| `scripts/lib/adapters/registry.ts` | The `plane` entry and `planeWorkspaceOf`. New optional hooks: `loadCompletionPort()`, `loadReadBack()`, `workspaceReport(config, localTeam)`. The two loaders are **lazy** (`async () => (await import(…))`), like `loadInit`/`loadSync`, so the registry never statically imports `done/*`, `sync/linear.ts`, or `sync/single.ts`; an eager import would close `registry → linear-handler/linear → utils → registry` and fail the cycle guard in `source-routing.test.ts:99-117`. `searchText` gains a `config` parameter. Linear gets both loaders (wrapping the current functions with `localConfig.team`, and `fetchIssueDetail`/`syncSingleIssue` with their null behavior). | F004, F005, F010 |
| `scripts/lib/handoff/block.ts`, `declaration.ts`, `scripts/declare.ts` | `trustedHandoffs`, `latestRisk`, and the declare dedupe skip `authorUnproven` comments. The declare dedupe compares `canon(c.body) === canon(body)` with `canon = adapter.canonicalBody ?? identity`, exact as today. `signedBy`'s rule is unchanged. | F002, F015 |
| `scripts/handoff.ts`, `scripts/declare.ts` | Before posting: if the adapter has `principalIdentity`, compare it with `by` (case-insensitive), and refuse with exit 3 on a mismatch. In `buildHandoff` (after `readsBack`, `handoff.ts:233`) and the declaration builder: if the adapter has `evidenceAdmissible` and it returns false, refuse with exit 3 before preview, digest, or post, naming the flag and never the URL. The adapter is created without requests, so `--dry-run` gets the same check. | F003, F033 |
| `scripts/lib/done/comment.ts` | `hasMarker` skips `authorUnproven` comments, which also covers `order/close.ts:134`. The message-only dedupe skips them too and compares `canon(c.body).trim() === canon(body).trim()`, with `canon` from the adapter it already receives, so all three callers get it without new parameters. | F015, F028 |
| `scripts/claim/resolve.ts`, `scripts/claim/source.ts` | A shared helper `observedLocalStatus(issue, statuses, transitions, localConfig)`: a terminal `issue.statusType` returns `completed` first; otherwise today's `localStatusOfType(type, mapRemoteToLocalStatus(…))` with `type = issue.statusType ?? <dev-project lookup>`. `fetchRemoteTask`, `readAtSource`, and `stillFree` call it. Claim's `readBackStatus` (`source.ts:79-93`) also returns the shown `statusType`, and the claim holds only when the name and, if set, the group match the target. | F014 |
| `scripts/lib/order/remote.ts`, `scripts/lib/order/close.ts` | `observedType(issue, remote.statuses) = issue.statusType ?? <name lookup>` at `remote.ts:160` (order review) and `close.ts:100` (order close). With a `statusType`, the done-name checks at `remote.ts:174` and `close.ts:106` are skipped: only the group decides. `close.ts:170` checks ttt's own target name and is unchanged. | F014 |
| `scripts/lib/done/handler.ts` | `completionModes ? handleModeCompletion(context, (await sourceOf(config).loadCompletionPort!())(context)) : handleAdapterCompletion(context)` | F004 |
| `scripts/lib/done/linear-handler.ts` | Becomes the Linear port and a **compatibility wrapper**. It keeps exporting `CompletionDeps` and `handleUpstreamCompletion(context, strict, deps)`, adapting `deps.updateIssueStatus` and `deps.updateParentToTesting` into a port, so `linear-handler.test.ts` compiles and passes unchanged. | F008 |
| `scripts/done-job.ts` | With `fullReadBack`, call `(await sourceOf(config).loadReadBack!())`. The mismatch message uses `getSourceName`. Plane's `verify` throws not-found itself, so Linear's `if (syncedTask)` path (`done-job.ts:315`) is untouched. | F005 |
| `scripts/lib/sync/adapter.ts` | `closed = read.closed ?? read.status === transitions.done` at `:176`, `:259`, `:322`. The optional `currentCycle` hook calls `recordCurrentCycle(…, {clearWhenNone: true})`. Retained-work rereads count in the request log. New hook flag `singleReadIsFull`: in a single-ticket sync, the held object (the `searchIssue` result, or after a push the fresh reread at `:234-237`) is used as both row and detail, and `:300` is skipped. With the flag, a missing post-write reread does **not** fall back to the pre-write object (`:234-237` `?? singleIssue`): a null reread throws `TttError("not_found")` (exit 7), any other error propagates as thrown, and both reach the existing `catch` at `:367-370`, so `recordPushedReviews` still records a review push. Without the flag, behavior is unchanged. New pure function `projectPlaneTask(task, policy)` in `plane/urls.ts`, re-applying `display` with the built-in storage set and `policy.trusted`. `updateCycleData` calls it inside the lock, immediately before `saveCycleData`, for every task with `sourceType: "plane"`, with a policy it resolves **there** by reading the effective `local.toon` from disk (`readUrlPolicy()`; an unreadable file or invalid list gives an empty trusted list). It never uses the caller's loaded configs, so a stale sync and a config-less `estimate` both write with the current list (F030) to source-owned text fields only. Applied (F030, F037): (1) by `updateCycleData`, the single serialization point, to every Plane ticket of the final snapshot before `saveCycleData`, for **every** writer and under the lock, with the policy read from `local.toon` inside that lock; (2) by the new `loadCycleView()`, to detached copies for output. `loadCycleData()` returns the file as on disk for the merge base (`:132`), the locked current row (`cycle-cache.ts:66`), retention checks, and every writer. There is no discovery rewrite and no host file: the storage set is a constant (F030, F040). | F012, F020, F030, F031 |
| `scripts/lib/sync/linear.ts` | `resolveCycle` delegates to `recordCurrentCycle` with `clearWhenNone: false`. | |
| `scripts/show.ts` | Passes `config` to `searchText`. Reads cached tickets for output through `loadCycleView()`; pickup keeps its forced `--remote` (`show.ts:315-325`). | F010, F037, F038 |
| `scripts/lib/cycle-cache.ts` | New `loadCycleView()` (detached copies, `projectPlaneTask` applied with a policy read at call time). `updateCycleData` reads the effective `local.toon` inside the lock with `readUrlPolicy()` (empty trusted list if unreadable or invalid) and applies `projectPlaneTask` to every `sourceType: "plane"` task of the final snapshot, immediately before `saveCycleData`, for every writer, touching only source-owned text. `loadCycleData()` is unchanged and returns the file as on disk. | F030, F037 |
| `scripts/lib/sync/merge.ts` | For Plane source-owned text fields, the change test at `:159-176` compares `display(local)` with `display(base)` under the current policy, so a projection-only difference is not a local edit. Other sources and local fields are unchanged. | F037 |
| `scripts/utils.ts` `loadConfig`, `loadLocalConfig` | In a Plane workspace, validate the **effective** objects after the personal and portable overlays (`projectConfig`, `projectLocal`), before returning, so every command that loads config through them, offline ones such as `config show` included, gets the check; `capabilities.ts`, which reads `effectiveConfig` directly, runs the same pure validator (row above). Refuse (exit 2, naming the key, never the value) an unusable name in `Config` (`statuses`, `status_transitions`, `labels`, `teams` names) or `LocalConfig` (`dev_testing_status`, `qa_pm_teams[].testing_status`, `labels`, `exclude_labels`, `team`). Other sources skip the check. | F039 |
| `scripts/capabilities.ts` | Reads the effective `local.toon` `team` offline (no credentials) and merges `sourceOf(config).workspaceReport?.(config, localTeam)`; the forge branch is unchanged, and Plane's report has no `auth`. The human-readable line (`capabilities.ts:113`) prints `auth …` only when `"auth" in ws`, not when `"project" in ws`, so Plane shows `Source: Plane (ENG)` instead of `auth undefined`. `capabilities.ts` reads `effectiveConfig` directly (`:47-59`), not through `loadConfig`, so it runs the same pure validator (`validatePlaneNames`) on what it read and reports an invalid Plane config as `workspace: { source: plane, error: "invalid config: <key>" }` without the value. It resolves no status and writes nothing. | F010, F039 |
| `scripts/create.ts` | In `submitCreate`, when `created.created && created.issue`: fail with `Created <id>, but <error>. Do not recreate it; …` and details `{created:true, id, sourceId}`. | F023 |
| `scripts/lib/credential-names.ts` | `PLANE_API_KEY` in `credentialNames()` | F018 |
| `scripts/lib/project-settings.ts`, `scripts/lib/init/personal-target.ts`, `scripts/lib/init/share-project.ts` | A `plane` branch in `sourceFields` (workspace slug validated as `[a-z0-9-]+`). `targetPin` hashes `["plane", workspace, dev UUID, sorted QA/PM UUIDs]`; `targetDescription` adds the workspace. `assertPersonalTarget` and the changed-pin check accept `--workspace`/`--team` for Plane and run before any request. `personalOptions` passes `plane: {workspace, projectId, identifier}` to `initPlane`. `plane_trusted_hosts` is a personal `local.toon` field: excluded from portable fields, never copied by `personalOptions`, and refused in `project.toon` by `verifyPublishable`. For `source.type === "plane"` only, `verifyPublishable` also refuses (exit 3, naming field and key, never the value) any portable free-text field for which `hasNonBareUrl` holds, before `project-store.ts:82-87` writes anything (F035). Other sources' init, project-store, and migration paths keep their current checks. | F011, F030 |
| `scripts/lib/init/args.ts` | `--workspace`; `-k`/`--api-key`/`--trello-*` with `--source plane` → usage error in both parse paths (`:131-132`, `:173-174`); help block. | F025 |

## Ids and cross-project writes (F009)

`sourceId = "<project uuid>:<work item uuid>"`, and every adapter write decodes it.
`updateIssueStatus(sourceId, statusId)` and the `label_ids` writes check the given id against the per-project caches:

- **Same project**: send it.
- **Another project's state or label**: look up the same **name** in the item's project (one states or labels request, cached), and send that id. A state must also be in the **same group** as the one it replaces; otherwise refuse with exit 3 before the PATCH (F014).
- **Missing there**: refuse with exit 7, `project <IDENT> has no state "<name>"`.

`cancelIssue` uses the item's project's `canceled`-type state.
Commands are unchanged: they pass the cached `sourceId`, which works from any process.

## `CompletionPort` (F004, F007, F008)

```ts
export interface CompletionPort {
  name: string;                                             // "Linear" | "Plane"
  moveTo(task: Task, statusName: string): Promise<SourceWrite>;
  updateParentStatus(parentId: string, childId: string, status: string): Promise<ParentUpdateResult>;
  updateParentToTesting(parentId: string, childId: string, qaPmTeams: QaPmTeamConfig[], devTestingStatus?: string): Promise<ParentUpdateResult>;
}
// built per completion: (await loadCompletionPort())(context) — context carries config and localConfig (localConfig.team)
```

`adapterCompletionPort(context)`:

- **`moveTo`.** `getStatuses(config.teams[localConfig.team].id)`, find the name, then `updateIssueStatus` (with the cross-project translation above). An unknown name is `{success:false, errorCode:"not_found"}`, as `linear.ts:46-55` gives.
- **Loading.** `handler.ts` awaits `sourceOf(config).loadCompletionPort!()` and calls the result with the context, so the port module loads only on `done`.
- **Parent updates:**
  1. The parent comes from the child's resolved `parentIssueId` (F006). If it is unset, return `{success:false}` with a reason line.
  2. `searchIssue(parent)` gives the parent's project from its `sourceId`.
  3. That project must be in `config.teams`, and for testing in `qa_pm_teams`.
  4. Find the target state in the parent's project.
  5. `childrenComplete(parentSourceId)` (F007). `{complete:false, reason}` returns `{success:false}` with the matching `Parent <id> unchanged (…)` line, which `modes.ts` treats as "the parent did not move".
  6. `listUnfinishedSiblings` (`parent-issue.ts:20-40`).
  7. PATCH the parent.
  8. Errors print `Failed to update parent issue: …` and return `{success:false}`, as `parent-issue.ts:127,210` do.

`modes.ts` keeps Linear's branch order and outcomes exactly (`linear-handler.ts:163-282`, F027):

- **strict, no hand-off destination, testing status exists**: testing only; that write decides.
- **strict, no testing status**: the general path, writing Done.
- **strict, parent did not move and is not waiting**: testing fallback; that write decides, even after a failed Done write.
- **parent waiting on siblings**: keep Done.
- **otherwise**: a failed Done write fails the completion.

The compatibility wrapper is the same code, so `linear-handler.test.ts` pins the order.

## Registry entry

```ts
plane: {
  type: "plane", name: "Plane",
  menu: { label: "Plane Cloud", description: "Work items, states and cycles of a Plane Cloud workspace" },
  singleIssueId: /^[A-Z][A-Z0-9]*-\d+$/i,              // tested on trimmed input
  parseTicketInput: planeTicketInput,                   // trim, check, upper-case
  searchText: searchPlaneText,                          // (options, config)
  capabilitiesOf: () => PLANE_CAPABILITIES,
  createAdapter: (config) => new PlaneAdapter(planeWorkspaceOf(config), config, new PlaneTransport(readPlaneKey)),
  loadCompletionPort: async () => (await import("../done/adapter-port.js")).adapterCompletionPort,
  loadReadBack: async () => (await import("../sync/adapter-single.js")).planeReadBack,
  workspaceReport: (config, localTeam) => planeWorkspaceReport(config, localTeam), // identifier of localTeam, or {}
  loadInit: async () => (await import("../init/plane-init.js")).initPlane,
  loadSync: async () => (await import("../sync/plane.js")).syncPlane,
  ownerIdentity: byEmail,
}
```

## Adapter methods → endpoints

Paths are relative to `/api/v2/workspaces/{w}/` unless they say otherwise. "Cursor" means `paginate=cursor` with a cursor-safe order.

| Method | Request(s) |
|---|---|
| `validateConnection`, `principalIdentity` | `GET /api/v2/users/me/` (cached per process) → email |
| `getTeams` | `GET projects/` (cursor) |
| `getUsers` | `GET members/?expand=member` (cursor) → `id = member_id` |
| `getStatuses(p)`, `getLabels(p)` | `GET projects/{p}/states/`, `labels/` (cached) |
| `getCurrentCycle(p)` | `GET projects/{p}/cycles/` (cursor) → `activeCycle` by timestamps |
| `getIssues(o)` | `GET projects/{p}/work-items/?expand=state,assignees,labels,parent&fields=all&…&paginate=cursor&order_by=-created_at`. Rows are cached for one `getIssue` each. Creator and exclusions are filtered on ttt's side before `limit`. Parents are resolved (`parent.ts`). |
| `getIssue(sourceId)` | The cached row, or `GET projects/{p}/work-items/{i}/?expand=…`; plus comments `GET …/comments/?expand=actor` (cursor, `order_by=created_at`) |
| `searchIssue(id)` | `GET work-items/{identifier}/?expand=…` + comments (cursor). Never served from or stored in a cache (F031); the single-ticket sync reuses it through `singleReadIsFull`, not through the adapter. 404 or `archived_at` → null. |
| `updateIssueStatus`, `updateIssue`, `cancelIssue` | `PATCH projects/{p}/work-items/{i}/`, with translation |
| `addComment` | `POST projects/{p}/work-items/{i}/comments/` |
| `createIssue` | `POST projects/{p}/work-items/`, then `POST projects/{p}/cycles/{c}/work-items/ {add}`. A failure of the second → `{success:false, created:true, issue}`. |
| `addRelation` | Dependencies `POST …/dependencies/ {relation_type, work_item_ids}`. Related: `GET work-item-relation-definitions/` (cursor), case-insensitive match on `outward == "relates to"`, then `POST …/relations/ {relation_definition_id, direction: <stored outward label>, work_item_ids}` (F024). |
| `childrenComplete` | `GET permissions/me/` (cached); `GET projects/?include_archived=true` (cursor, cached); `GET projects/{p}/permissions/me/` per active project (cached); `GET work-items/?parent_id=…&archived=true&is_draft=false&expand=state&fields=identifier,state_id,project_id,archived_at,is_draft` (cursor) |
| `canonicalBody` | Pure: `canonical` from `html.ts` |

## Sync path

```ts
await syncThroughAdapter(config, localConfig, options, {
  sourceName: "Plane", sourceType: "plane", noun: { one: "work item", many: "work items" },
  connectionHelp: [`Check PLANE_API_KEY (environment or .ttt/.env) and that it can read workspace ${slug}.`],
  cycleOf: (teamId, name) => ({ cycleId: `team:${teamId}`, cycleName: name ?? "Project" }),
  currentCycle: (teamId) => adapter.getCurrentCycle(teamId),
  downloadFiles: downloadPlaneFiles,                   // iterates fullIssue.imageRefs and attachments; built-in storage hosts only
  // no sync hook: updateCycleData calls projectPlaneTask(task, readUrlPolicy()) inside the lock for every writer,
  // and loadCycleView() does the same with a policy read at call time
});
```

In `syncThroughAdapter`:

- **Full sync**: `scope = recordCurrentCycle(config, await hooks.currentCycle(teamId), existingData, { clearWhenNone: true })`, then `getIssues({…, cycleId: scope.cycleId})`.
- **Single-ticket sync**: uses `config.current_cycle` as recorded.
- **Closure**: `closed` comes from `SourceIssue.closed` when set.

Trello and the forges set neither, so their paths are unchanged.

## Init flow

As spec §init. Plane-specific builders:

- `buildPlaneTeams(projects)`, keyed by identifier.
- `buildPlaneUsers(members)`: `buildUsersConfig`'s key rule with `_2`, `_3` suffixes; `id = member_id`.

Shared helpers it reuses: `getDefaultStatusTransitions`, `buildLabelsConfig`, `selectStatusMappings`, `selectDevTestingStatus`, `selectCompletionMode`, `selectLabelFilter`, `selectStatusSource`, and `selectQaPmTeams`. `selectQaPmTeams` gets an eagerly built states map: one states request per other project, interactive only.
Init refuses any project, state, or label name with a non-bare-origin URL (exit 3, without printing it), and prints and writes member and cycle names in `strict` form (F030). The key the prompt gets, and every file, are written only after all checks pass, through `persist` and `writeDotEnv(paths.envPath, …)` (F025).

## Test plan

- **`html.test.ts`**: protocol-block fence bytes and parsed objects for fixtures that pass `readsBack`; canonical-body equality for `handoffBody`, `declarationBody`, and `buildCompletionComment(null, "fixed")`; stored-HTML variants; `imageRefs` forms; the narrowed invariant (unclosed fence with trailing spaces, CRLF).
- **`transport.test.ts`**:
  - The key is attached only for `https://api.plane.so/api/…`. The tests assert the headers at the first destination and on every hop for `https://evil.plane.so`, `https://app.plane.so`, `http://api.plane.so`, and a redirect from the API to storage.
  - The key is read per request, and hidden in bodies and thrown errors.
  - 429 with delta and HTTP-date `Retry-After`; `Retry-After: 120` → immediate exit-6 error.
  - POST: 429 is retried, 500 is not.
  - Separate budgets.
  - The cursor traversal resends filters with every cursor; `IncompleteTraversal`.
- **`net.test.ts`**: private and loopback, metadata, CGNAT, ULA, IPv4-mapped, NAT64, and 6to4 targets refused on the first hop and on a redirect to a new host that resolves to a disallowed address; exactly one resolution per hop; the socket's peer equals the validated address; no connection ever opened to a rejected address (F017); TLS hostname still verified; a 30 MiB stream from a listed host starts and aborts at 25 MiB, leaving no file at the target path (F042); a redirect from a listed host to an unlisted public host gets zero dial attempts to the second host, and listed → listed is followed (F041); the timeout; never a key; errors carry only the origin.
- **`map.test.ts`**: group table, `statusType`, `closed`, `activeCycle` at the start and end instants, ties, undated cycles; `authorUnproven` for edited, foreign-updater, and actor-less comments.
- **`urls.test.ts`**: tokens and trailing punctuation; host normalization (case, IDNA, trailing dot); display rules and their order (storage, trusted, default); `display(display(x)) === display(x)` over all fixtures (F034); trusted lookalikes, `http`, port, userinfo; storage wins over trust; invalid `plane_trusted_hosts` entries → exit 2; `evidenceAdmissible` independent of the trusted list; `isStorageHost` against the built-in constant only.
- **`html.test.ts` (refs)**: each `src` form classified; an unsupported `/api/` path is `external`; a signed external URL's display ref has no query.
- **`plane-adapter.test.ts`**: composite ids and `decodeWireId` on every entry point (create parent, relation operand); cross-project translation and refusal; a cancel from a cold cache in a second project; the parent probe (`ENG-7` vs `QA-7`); `childrenComplete` with `archived=true` in the request, triage counted, draft, archived item and archived-project child dropped (archived project requested with `include_archived=true`), unknown project → incomplete, roster `admin` but effective `member` → incomplete, a project without unconditional `workitem:view` (missing or `+creator` only) → incomplete, an audience-restricted child counted for an admin, and a failure on page 2; no adapter-level detail cache; the relation `direction` taken from the stored label; created-but-cycle-failed.
- **`files.test.ts`**: each ref form end to end through the hook, using `fullIssue`; a comment-only image; external refs never fetched, trusted or not; caps; no signed URL stored or printed; the F036 image on a trusted, untrusted, and storage host gives the three display refs from the spec, with zero external requests; dedupe by post-policy ref.
- **`search.test.ts`**: description-only matches, the scan cap and warning, the 500 cap, substring filters.
- **`adapter-port.test.ts`**: every mode through the adapter port, mirroring `linear-handler.test.ts:67-124`, plus: the selected team not first, with the same state name in two teams; parent unresolved; incomplete children; Done fails then strict fallback succeeds → success at testing; strict with no parent and no testing status → Done.
- **`comment.test.ts`**: `hasMarker` and the message-only check ignore an `authorUnproven` comment carrying the marker; trimmed comparison kept.
- **`scripts/plane-source.test.ts`** (CLI, fake API per spec):
  - `init --json`, including `signer`; unknown `--team`/`--user` → 7 and nothing written (`.env` included); `-k` → 2; share-project fresh init, second-machine init using the confirmed (non-first) project, and drift refusals (dev UUID substituted, QA-only UUID drift, other workspace) each with **zero** fake-API requests.
  - Sync: cycle active → none → next; a canceled-at-source waiting claim with `--update` → **zero PATCHes**; files and policy; a signed `src` in input HTML absent from every serialized output; exact request counts per named fixture, including empty first pages.
  - Claim: each outcome in the table, blocked included; a cold-cache claim's request count; a foreign `cancelled`-group state named `In Progress` and assigned to me, and one named `Won't fix` → 3, zero PATCHes, cache unchanged; the same two items through `order review` and `order close` → refused, zero PATCHes and comments;
  - Sync: a single-ticket `--update` push persists the new status, with lookup → PATCH → reread order and no extra detail read (F031); reread failures per spec: `in_progress` push + 404 → 7 with `cycle.toon` byte-identical, review push + 404 → 7 with only `reviewPushedAt` added, push + 401 → 5 (F031); every §URL policy test: sentinels, unlisted storage host refused, trusted host and lookalikes, storage wins over trust, idempotence, init refusal, error `detail`, and the two-installation evidence test (F030, F033); retained-row rescrub on a two-ticket sync, cache-only `show`/`show --json` with zero requests after trust removal and `pickup` with one source read (F038), raw merge base with trust removal plus a remote description change keeping the new text, `estimate` leaving source text untouched (F037), renamed state omitted from lists (exit 7, zero PATCHes), placeholder-named state refused at init and in config (F039), failed sync with no push then `estimate` with the file decoded directly, two registered worktrees with separate caches, unlisted storage host refused with zero requests, trust removed then a write (F030); renamed label absent from `Task.labels` and cache (F039), projection-only merge difference (F037, unit), early diagnostic in strict form, failure-path review record with the storage path projected, cycle name in strict form, evidence byte-form refusals (`http://uploads.plane.so/` and the other spec cases) (F030, F033);
  - Share: `--share-project` with a portable field holding a non-bare URL exits 3 before writing `project.toon`, prints no sentinel, and local init without it is unaffected (F035);
  - Dedupe: `done -m` with a shortened ordinary URL, and with a storage URL, each run as two separate CLI processes: one POST each (F034);
  - Handoff: `--next` with an inadmissible URL exits 3 with zero POSTs and no sentinel in stdout, stderr, or `--json`, with and without `--dry-run`; a normal handoff with a `github.com` link posts once across reruns (F033);
  - Claim: a pending QA item whose project has `In Progress` in the `cancelled` group exits 3 with zero PATCHes; request counts for `claim-warm` and `claim-cold` match the spec's named fixtures (F014, F019);
  - Order close: an open QA item in a `started`-group state named `Done` is not taken as already done, and the translation of the dev `Done` is refused: exit 3, zero PATCHes and comments, order open; with a `Shipped` completed state in both projects, `order close` completes and closes (F014); `status --set` without a read-back.
  - `capabilities` with two projects and the second selected.
  - Comments: comment; handoff → pickup → rerun (one POST); declare rerun (one POST); `done -m fixed` rerun (one POST); a handoff in an edited comment not trusted; a signer that is not the principal → 3.
  - Create in the cycle, and partial create (the id appears in the error).
  - Edit relations, assign, cancel.
  - Done: each mode; the vanished ticket → 7; mismatch → 8; `sync` with a file → `done` → attachment and `localPath` still cached; verified Done → `localStatus: completed` and a rerun reports already done; `strict_review` Testing → `in-review` and a rerun reports already done; the `upstream_strict` fallback to Testing → `in-review` and a rerun refuses with `describeNotInProgress` (exit 3); all reruns with zero PATCHes (F032); `done-simple-parent` request counts match the spec (F019); an edited comment with the commit marker does not suppress the completion comment; `order close` likewise.
  - `show --query`; `capabilities --toon`; `credential-output` with `PLANE_API_KEY` only in the shell.
- **Updated tests**: `capabilities.test.ts` (`plane`), `source-routing.test.ts`, `machine-docs.test.ts`, `public-exports.test.ts`, `project-config.test.ts` (Plane allowlist and pin), `credential-output.test.ts` (Plane key), `create.test.ts` (partial create shared branch), `declare.test.ts` (canonical dedupe with the identity default), `done-job.test.ts:145` (unchanged: whitespace-tolerant Linear rerun), `claim` tests (sources without `statusType` unchanged).

## Live script

`live/plane-sandbox.ts` creates `ttt-live-<slice>-<yyyymmddHHMM>` (identifier `TL<ddHHMM>`) in `PLANE_LIVE_WORKSPACE`, seeds it, and deletes it in `finally`. The prefix guard and `--sweep` behave as `live/sandbox.ts` does.
Slice 7 edits the comment with its author's key and checks that the unchanged block is no longer trusted.
Slice 8 requires a second workspace member's key in `PLANE_LIVE_SECOND_KEY` and fails if the member cannot create the private project.
Saved fixtures strip query strings.
`live/plane.live.ts --slice <n>` asserts each pass condition from the spec's §Live slices.

## Docs to update

- **`README.md` and `README.zh-TW.md`**, in one commit: the Plane section (key, init, signer rule, ids, cycles by timestamp, claim outcomes, completion modes and the owner-or-admin precondition for parent moves, checked through effective permissions, and the supported setup (no grant denies the token's user `project:view` or `workitem:view`; outside that setup a parent can move early), the URL policy (queries and fragments dropped from ttt's copy except for personal `plane_trusted_hosts`, whose URLs may carry credentials; storage links reduced to their host) and the evidence-link rule for handoffs (`https://github.com|gitlab.com|app.plane.so` links without a query, or a bare `https://host/`), the rule that names and shared files never carry links other than bare origins, Plane-hosted files and the download policy, search limits, formatting, edited comments are untrusted); env table; concepts table.
- **`docs/machine-interface.md` and its `.zh-TW` pair**: secret names, Plane `init --json` (with `signer`), the `source` enum.
- **`bundled-skills/managing-linear-tasks/index.md`** and a new `plane.md`.
- **`CLAUDE.md`**: source list, adapters row, `PLANE_API_KEY` in credentials.
- **`package.json` keywords**.
- **`docs/state-models/README.md`**: Plane on the adapter-source claim path with full read-back.

## State models

There are no new rows: the claim stays O1, and completion and read-back reuse the modeled Linear logic.
Pure extraction moves no verdict. `node docs/state-models/run.mjs` regenerates configs and writes reports, so its output goes in the same change.
The new closure predicate and cycle clearing change only the adapter path for Plane, and Trello's modeled path falls back to the done name.
If the runner shows a moved verdict for `remote-trello`, stop: the fallback is wrong.

## Rejected alternatives

- **Plane API v1 with `comment_stripped`.** It loses line structure, and v1 has no identifier route. v1 is used only for two download routes.
- **A Plane-specific copy of the completion modes.** It would duplicate about 250 lines whose strict-fallback rules have needed fixes before. The port keeps one copy, guarded by Linear's tests.
- **v1 server-side search.** Its docs contradict themselves on whether descriptions are searched.
- **A project map warmed by reads (round 2).** It cannot route a cold-cache UUID write in a new process (F009). The composite `sourceId` carries the project with the ticket.
- **Downloading third-party embedded images under an SSRF policy.** It is more surface for little value. Linear downloads only Linear-hosted files too.
- **Trusting edits when `updated_by_id == actor_id`.** Plane does not separate body edits from other updates, so this fails closed.
- **Forge-style claim with an assignee write.** Rejected by O1.
