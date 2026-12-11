Status: proposed
Approved at:
Approved from:

# Plane Cloud source: specification

Decisions and their basis are in [decision.md](decision.md). O1–O5 are confirmed. Review findings F001–F026 each have a disposition there.
"As on Linear" and "as today" mean the existing code at the cited `path:line` stays the rule. This spec changes that code only where it says so.

## Contract in one paragraph

With `source.type: plane`, ttt reads and writes the work items of one Plane Cloud workspace.
It uses REST v2 at `https://api.plane.so/api/v2/`, plus two v1 download routes, and authenticates with the personal access token in `PLANE_API_KEY`.
The token is sent to exactly one origin, `https://api.plane.so`.
A Plane project is a ttt team, and a work item's identifier (`ENG-42`) is its ticket id.
Plane state groups give ttt's status types, and the project's active cycle (by timestamp) is ttt's current cycle.
Members are matched by email, and the token's own user is the only identity ttt signs handoffs as.
Comments and descriptions are HTML at Plane. A codec keeps fenced `toon` protocol blocks byte-exact, and dedupe compares canonical text.
A comment that was edited after it was posted is never trusted as protocol evidence.
Completion modes, parent rules, full read-back, Plane-hosted file download, and description search all work on Plane.

## Configuration

### Environment

| Name | Handling |
|---|---|
| `PLANE_API_KEY` | Read from the environment on every request (`bin/cli.ts` loads `.ttt/.env` into it first), as `TokenTransport` does (`scripts/lib/adapters/forge/token-transport.ts:52-57`). ttt passes it to `registerSecret` before the first use on every keyed path, downloads included. It is added to the central credential list `credentialNames()` (`scripts/lib/credential-names.ts`), so redaction and shared-project publication checks (`project-settings.ts` `verifyPublishable`) cover it even in commands that never build a transport. It is never printed, never written to `config.toon` or `local.toon`, and replaced by `[token hidden]` in any response or error text that echoes it. **It is sent only as `X-Api-Key`, only to the exact origin `https://api.plane.so`, and only on API routes (`/api/v1/` or `/api/v2/`).** Before attaching the key, the transport parses each destination URL, the first request and every redirect hop included, and drops the key for any other origin. Missing or empty: exit 5 with `PLANE_API_KEY is empty: set it in the environment or .ttt/.env (ttt takes no key flag).` |

### `config.toon`

| Key | Value | Written by |
|---|---|---|
| `source.type` | `plane` | init |
| `source.plane.workspace` | The workspace slug. Without it, every command fails with `source.plane.workspace is not set in config.toon: run 'ttt init --source plane --workspace <slug>'.` (exit 1, like `githubRepoOf`, `scripts/lib/adapters/registry.ts:154-170`). | init |
| `teams.<project identifier, lower-cased>` | `{ id: <project UUID>, name: <project name> }` for each listed project with `archived_at` null. Plane init builds this map itself, keyed by identifier. It does **not** use `buildTeamsConfig`, which keys by name (`config-builder.ts:45-58`). The identifier is the key upper-cased; Plane identifiers are letters and digits starting with a letter. Example: the project `Engineering Platform` with identifier `ENG` is `teams.eng`. | init |
| `users.<key>` | `{ id: <member_id>, email, displayName }` for each workspace member with an email. `id` is the roster row's `member_id` (the user UUID that `actor_id` and `assignee_ids` carry), not the membership row's `id`. Keys follow `buildUsersConfig`'s rule (`config-builder.ts:60-80`), but on a collision ttt appends `_2`, `_3`, … in roster order, so no member's id is lost (unlike Linear, where the later member wins). | init |
| `statuses.<state name>` | `{ name, type }` for the dev project's states (type from the status-type table) | init |
| `status_transitions` | `getDefaultStatusTransitions` over the dev project's states sorted by `sequence` (`config-builder.ts:122-150`): `todo` = the first `unstarted` state, else a keyword match, else the first state; `in_progress` = the first `started`; `done` = the first `completed`; `testing` and `blocked` by keyword, possibly unset. Fixtures pin a project with no `unstarted` state and one with no review keyword. | init |
| `labels.<label slug>` | `{ id, name, color }` for the dev project, keyed as `buildLabelsConfig` keys them (`config-builder.ts:82-95`) | init |
| `priorities`, `priority_order` | As on Linear | init |
| `current_cycle`, `cycle_history` | `{ id, name, start_date, end_date }`, with the dates as `YYYY-MM-DD` of the cycle's timestamps in its timezone. The history is capped at 10. With no active cycle, Plane **clears** `current_cycle`: it moves to the history (§sync). | init, full sync |

Other keys under `source.plane` are ignored silently.

### `local.toon`

| Key | Meaning on Plane |
|---|---|
| `current_user`, `team`, `labels`, `exclude_labels`, `status_source` | As on Linear and Trello |
| `completion_mode`, `dev_testing_status`, `qa_pm_teams` | As on Linear. A `qa_pm_teams[].team` is a `config.teams` key of another project. |

### Shared project (`--share-project`)

`project.toon` carries `source: { type: plane, plane: { workspace } }`, `team`, and the portable local fields.
This means adding `plane` to `sourceFields`' allowlist (`scripts/lib/project-settings.ts:49-60`).
The target pin is `plane:<workspace>/<PROJECT identifier>`, set through `targetPin` and `init/personal-target.ts`.
A second machine's personal init takes the workspace and project from `project.toon`. It refuses, before any credential is used, if `--workspace` or `--team` names something else (exit 2 `usage`, naming both values).
The project file never contains the key: `verifyPublishable` checks `PLANE_API_KEY` through `credentialNames()`.

### Status types

There is one mapping, used everywhere ttt names a type:

| Plane group | ttt type |
|---|---|
| `backlog` | `backlog` |
| `unstarted` | `unstarted` |
| `started` | `started` |
| `completed` | `completed` |
| `cancelled` | `canceled` |
| `triage` | `triage` |

The Plane spelling `cancelled` appears only in requests to Plane.
A ticket is **closed** when its type is `completed` or `canceled`, as Linear's sync decides (`scripts/lib/sync/linear.ts:280-288`).

## Ticket ids

- A ticket id is `<PROJECT>-<n>`. Input is trimmed, and then must match `^[A-Z][A-Z0-9]*-\d+$` (case-insensitive), because Plane requires the project part to start with a letter. It is then upper-cased.
- The trimmed input is what `singleIssueId` is tested against. Each source's regex is consulted only in a workspace of that source (`scripts/lib/adapters/registry.ts:91`).
- Any identifier in the workspace resolves. A 404 (malformed, other workspace, invisible, archived, deleted) means not found (exit 7). So does a 200 with `archived_at` set.
- **`sourceId` is `<project UUID>:<work item UUID>`.** It is opaque to commands. Every UUID-only write (`cancel.ts:79-97` uses the cached `sourceId` without a read) therefore knows the item's project, in any process and from a cold cache. A `sourceId` without `:`, from a hand-edited cache, is refused with exit 7 and `run 'ttt sync <id>'`.

## Capabilities (`SourceCapabilities`)

The values are static: `capabilitiesOf` ignores the config and never throws.

| Flag | Value | Reason |
|---|---|---|
| `cycles` | true | Sync, create, and show use the active cycle. |
| `parents` | true | `parent_id`, possibly cross-project. |
| `creatorFilter` | true | `created_by_id` is matched to members on ttt's side, before the fetch cap. |
| `completionModes` | true | The modes run through Plane's `CompletionPort` (§done). |
| `fullReadBack` | true | `done` verifies a fresh, unfiltered source read (§done). |
| `createNeedsCycleData` | false | With no `--status`, Plane's default state is used. |
| `appActor` | false | A PAT acts as a person. |
| `localBoard` | false | |
| `handsOutUnassigned` | false | As on Linear. |
| `claims` | true | O1. |
| `reviews` | true | Static, as on Linear (`scripts/status.ts:116-128`). |
| `cancels` | true | |
| `priorities` | true | `urgent/high/medium/low/none` ↔ 1/2/3/4/0 |
| `multiAssignee` | true | |
| `linearConfig` | false | `scripts/config.ts:66-75` |
| `pullDescriptions` | false | |

`supportsEstimate` is true. The registry entry has a `searchText`, so the doc comment at `registry.ts:104` ("titles and descriptions") holds.
`ttt capabilities` reports `project` through a new optional registry hook, `workspaceReport(config)`. Plane's returns `{ project: <dev project identifier>, key: <same> }`. Forges keep their current report (`scripts/capabilities.ts:61-81`).

## Text in comments and descriptions (codec)

### Write (`textToHtml`)

- **Fence.** A fence opener is a line whose first three characters are three backticks, at column 0. Indented fences and `~~~` are not fences (this matches `scripts/lib/handoff/block.ts:96-100` and `declaration.ts:55`). A fence runs through the next line that starts with three backticks. A fence that is never closed runs to the end of the body.
- **Fenced lines.** One fence's lines, the opener and closing lines included, are joined with `\n` into one `<pre><code>…</code></pre>`, with no trailing `\n` before `</code>`.
- **Other lines.** Each non-empty line outside a fence becomes `<p>…</p>`. Empty lines outside fences are not written.
- **Escaping.** `&`, `<`, `>`, and `"` are escaped. Nothing else is.

### Read (`htmlToText`)

- Inside `<pre>`: tags are dropped, `<br>` becomes `\n`, entities are decoded, and every other character is kept. Nothing inside `<pre>` collapses.
- Outside `<pre>`: each closing `p`, `div`, `li`, `h1`–`h6`, `blockquote`, or `<br>` ends a line, and several boundaries in a row end one line. Other tags are dropped. `<img>` and `<image-component>` become a line `![image](<src>)` for the reader. Downloads never re-parse that line (§Files).
- A `<pre>` block starts on a new line and is followed by one.
- Entities decoded: `&amp; &lt; &gt; &quot; &apos; &#39; &nbsp;` (`&nbsp;` becomes a space), and numeric `&#N;` / `&#xH;`. Other named entities are left as written.
- `\r\n` becomes `\n`, and the whole text is trimmed. `<p></p>` reads as empty.
- The HTML scanner is inert text processing. It executes nothing and derives no URLs except from `src` attributes of image tags.

### Invariant

- **Supported.** For a **closed, LF-only protocol block** (a `toon ttt-handoff` or `toon ttt-declaration` fence) starting at a line start, the decoded fence bytes equal the written fence bytes. The block also parses to the same object: `parseHandoffs` deep-equals the input, for any `h` that already passes `readsBack(h)`.
- **Not claimed.** Whole-body equality is **not** claimed. Blank lines outside fences are dropped. Trailing spaces of an unclosed fence at the end of the body are lost to the trim. CRLF becomes LF.
- **Dedupe.** Every place that compares a stored comment body with a body ttt would post compares **canonical** forms, `canonical(x) = htmlToText(textToHtml(x))`. This is a new optional registry hook, `canonicalBody`; the default is identity, so other sources are unchanged. It applies to:
  - `declare`'s rerun check (`scripts/declare.ts:84`, `c.body === body`).
  - `done -m`'s message-only check (`scripts/lib/done/comment.ts:47-50`, `trim()` equality).
  - Both keep their author checks.
  - Handoff dedupe compares parsed markers (`block.ts:165-172`) and needs no change.
- Markdown outside fences is posted literally (O3).

## Comment trust (F002, F003)

- **Edited comments are untrusted evidence.**
  - A Plane comment with `edited_at` set, or with `updated_by_id` set to someone other than `actor_id`, is read with `authorUnproven: true` (a new optional `SourceComment` field). The same holds for a comment with no `actor_id`.
  - `trustedHandoffs`, `latestRisk`, and every `signedBy` dedupe (`block.ts:122-157`, `declaration.ts:12-40`, `declare.ts:84`) skip comments with `authorUnproven`. Plane documents that comment edits are not restricted to the poster, so the current body is not proven to be `actor_id`'s.
  - Such comments are still shown by `show` and kept in `cycle.toon`.
  - ttt never falls back to a display name for authorship: an unproven comment has no `authorId`, and `commentAuthor` is never asked.
- **Signer equals token principal.**
  - Before `handoff` or `declare` posts, ttt compares the signing identity (the `by`, the current user's email) with the email of the PAT's own user (`GET /users/me/`).
  - On a mismatch, it refuses with exit 3: `PLANE_API_KEY belongs to <me-email>, but current_user is <by>: Plane would record the comment as <me-email>, and no reader would trust it.` Nothing is posted.
  - This uses a new optional adapter method, `principalIdentity()`; sources without it skip the check.
  - `--user` at init may still name another member for filtering. Init then warns that handoffs and declarations will be refused until `current_user` is the token's user.
  - A current user missing from `config.users`, for example after the roster changed, is refused the same way.

## Behavior by command

**Exit codes**, from `scripts/lib/machine/index.ts:14-23,145-152`:

| Answer | Exit |
|---|---|
| 401, 403 | 5 |
| 404, 410 | 7 |
| 409, 412 | 8 |
| 408, 429 after retries, 5xx, network error | 6 |
| any other 4xx (400, 402) | 3 |

Any 2xx answer to a write is success. Messages carry Plane's problem+json `detail` and `code`, never the key.

### `ttt init --source plane`

- **Flags.** `--workspace <slug>` (required with `-y`/`--json`), `-t/--team <identifier or name>`, `-u/--user <email>`, `-l/--labels`, `-f/--force`, `--json`, `-y`, `--share-project` / `--no-share-project`. `-k`/`--api-key`, `--trello-key`, and `--trello-token` with `--source plane` exit 2 (`usage`), in both parser forms (`scripts/lib/init/args.ts:131-132,173-174`).
- **Write boundary.** Every check below runs first. Nothing (`config.toon`, `local.toon`, `project.toon`, `.env`) is written until all have passed.
  1. **Key.** Missing and interactive: a masked prompt. The value is held in memory and used for this run. The offer to save it to `InitPaths.envPath` (fresh init: the personal directory) through `writeDotEnv` (merge, private file, `scripts/lib/env.ts:84-100`) is made **after** step 10, and declining saves nothing. Missing and headless: exit 5.
  2. **Validate.** `GET /users/me/` (401 → exit 5). This also gives the token principal's id and email.
  3. **Projects.** None → exit 7.
  4. **Dev project.** `--team` matches identifier or name, case-insensitive. Unknown → exit 7, listing identifiers. Absent: headless takes the first listed, as Linear does (`linear-prompts.ts:198-224`); interactive gets a picker.
  5. **Members** (`?expand=member`). A member without an email is skipped, with a warning naming them.
  6. **Current user.** `--user`, matched by email, case-insensitive. Unknown → exit 7. Default: the principal's email. If the principal was skipped or is absent → exit 7, `pass --user <email>`. `--user` ≠ principal → a warning (§Comment trust).
  7. **Dev project details.** States, labels, current cycle. With `cycle_view` false: no cycle, and `No active cycle on this team.`
  8. **Status mapping**, as in the config table. Interactive init uses Linear's `selectStatusMappings` (`linear-prompts.ts:377-434`).
  9. **Completion.** As on Linear. Headless: keyword `dev_testing_status`, no `qa_pm_teams`, `completion_mode: simple`. Interactive: the states of every other project are read eagerly (one request each) to build the map `selectQaPmTeams` takes (`linear-prompts.ts:252-334`).
  10. **Label filter and status source.**
  11. **Shared project.** If `project.toon` exists, its workspace and project must match (§Shared project).
- **`--json` output.** `{"source":"plane","workspace","project":{"id","identifier","name"},"user":"<email>","signer":"<principal email>","cycle":null|{…}}`.

### `ttt sync [<id>] [--update] [--all]`

These are the adapter sync phases (`scripts/lib/sync/adapter.ts:86-330`) with the following changes.

- **Closed.** Push, retention, and merge use the source's closure (`SourceIssue.closed`, a new optional field set from the type) instead of `status === transitions.done`. This touches `adapter.ts:176` (push read), `:259` (keep local work), and `:322` (merge read). A source that does not set `closed` falls back to the done-name check, so Trello and the forges are unchanged.
  - A ticket canceled or completed at Plane in any `completed`- or `canceled`-type state is therefore never pushed back to In Progress. This is tested with zero PATCHes.
- **Auth.** `GET /users/me/` on every sync.
- **Current cycle** (full sync only).
  - A cycle is **active** when `start_date ≤ now < end_date`, comparing the timestamps as Plane gives them (Plane: "Dates are timestamps, not calendar days").
  - Ties go to the latest `start_date`, then the earliest `end_date`, then the smallest `id`. A cycle missing either date is never active.
  - ttt records it with the shared `recordCurrentCycle` and Linear's messages (`linear.ts:76-124`).
  - With none active it prints `No active cycle on this team — syncing without cycle filter.` (`linear.ts:82`). It **moves `current_cycle` to `cycle_history` and removes it** (Plane passes `clearWhenNone: true`; Linear keeps its current behavior, see decision.md F020). Tested: active → none → next.
- **Fetch filter.**
  - The dev project, the current cycle if any, the synced statuses by exact state name (`--all` widens states only), and the current users' member ids (none means all users).
  - Labels include and exclude as today. A filter name that matches nothing yields no tickets.
  - The cap is 500.
- **Per work item.**
  - Title, decoded description, state name, `closed`, assignee emails, priority, label names, parent identifier (resolved, below), and URL `https://app.plane.so/<slug>/browse/<identifier>/`.
  - Comments, oldest first: body decoded, `user` = the actor's `display_name`, `authorId` = `actor_id` unless `authorUnproven`. Hidden comments are dropped.
  - Files (§Files).
- **Parent identifier.**
  - The expanded `parent` gives only `id`, `name`, `sequence_id`, so ttt never prefixes the child's project identifier.
  - It probes the child's own project first, then every other `config.teams` project. A probe is `GET work-items/<IDENT>-<sequence_id>/`, and it is accepted **only** when the returned `id` equals `parent_id`.
  - Results are cached per run by parent UUID.
  - No match: `parentIssueId` stays unset, with a warning `parent of <id> is not in a configured project`.
  - Test: `ENG-7` and `QA-7` both exist, and the real parent is `QA-7`.
- **Pagination.** Every exhaustive read (work item list, comments, attachments, children, members, cycles) uses `?paginate=cursor` with `order_by=created_at` or `-created_at`, both cursor-safe. These are not capped at an offset of 10,000, and concurrent edits cannot skip rows. A traversal that fails partway throws.
- **`--update`** follows `push.ts:150-190` with the closure fix above. An `in_progress` push is a plain status write.
- **Single ticket.** An unknown id exits 7 and changes nothing.

### Files: attachments and embedded images

Only **Plane-hosted** files are downloaded, as Linear downloads only Linear-hosted files (`isLinearImageUrl`, `scripts/lib/sync/linear-details.ts:97,123`).
A third-party image URL is listed in `attachments` without `localPath`, and ttt never fetches it.

- **Extraction.** The adapter takes image refs from the raw `description_html` and `comment_html` (`src` of `<img>` and `<image-component>`) while it reads them. It passes them as typed refs on `SourceIssue.imageRefs` (new, optional): `{ kind: "asset", id } | { kind: "api-path", path } | { kind: "external", url }`. The Plane `downloadFiles` hook iterates these refs directly. It does not go through `extractImageUrls`, which accepts only absolute image URLs (`scripts/lib/files.ts:49-67`).
- **Two stages.**
  - **Authenticated API resolution** goes through `PlaneTransport`, with its 429 retry and auth semantics. A 401 or 403 fails the sync with exit 5, as any API request does. Each step sends the key and does not follow redirects:
    - Attachment list: `GET …/attachments/?is_uploaded=true` (v2).
    - Attachment: v1 `GET …/work-items/{i}/attachments/{id}/`. It must answer with a redirect, whose `Location` is the storage URL.
    - Asset UUID: v1 `GET /api/v1/workspaces/{slug}/assets/{id}/`, giving `asset_url`.
    - `api-path` ref: resolved against `https://api.plane.so`, and used only if the result is an `/api/` route on that exact origin.
  - **Storage transfer** is best-effort and **never carries the key**. A failure warns `Failed to download file: <reason>`, leaves `localPath` unset, and the sync continues.
- **Download policy (F017).** Every storage request, the first and every redirect hop, must satisfy:
  - `https:`, with no userinfo.
  - The host resolves only to public addresses: not loopback, private, link-local, CGNAT `100.64/10`, unique-local, multicast, or metadata `169.254.169.254`. The check applies to every resolved address.
  - At most 10 redirects (`files.ts:148-161`), 30 s per file, and 25 MiB per file, read as a stream and aborted past the cap.
  - At most 20 files per ticket and 200 per sync. Beyond that, ttt warns and skips.
- **Storage.** Files go to `.ttt/output/` (`scripts/lib/paths.ts:93`) as `<ticket id>_<attachment id>.<ext>` (`files.ts:166-172`). Embedded images get ids `embedded_<n>`. `Attachment.url` stores the v1 API URL or the asset ref, **never a presigned URL**. Presigned query strings never appear in logs, errors, fixtures, or `cycle.toon`.

### `ttt show [<id>] [--remote] [--any-cycle] [--query <text>]`

- `show <id>` reads `cycle.toon` first, as today (`scripts/show.ts:593-604`). `--remote` and `--toon` read Plane. `pickup <id>` reads Plane.
- `--remote` uses the sync filter. `--any-cycle` and backlog statuses drop the cycle scope (`show.ts:110-112,257`).
- **`--query <text>`.**
  - `searchText` receives the config (new parameter; `show.ts:197-210` passes it), so it knows the workspace.
  - It pages `GET work-items/?project_id__in=<every config.teams id>&fields=…,description_html&expand=state,assignees,labels&order_by=-updated_at&per_page=200` with **offset** paging. That is acceptable for a deliberately bounded scan.
  - Plane filters by assignee (`assignee_id__in` or `assignee_id__isnull=true`) and priority.
  - ttt filters: status and label as case-insensitive substrings of the expanded names (`linear-text-search.ts:64-80`), creator, assignee `match`, then the term as a case-insensitive substring of the title or the decoded description. Comments are not searched.
  - **Limits.** At most 2,000 rows are scanned, most recently updated first, with the warning `Searched the 2000 most recently updated work items; narrow with --status, --label, --user or --priority.`; at most 500 matches; plain substring matching, with no ranking or stemming.
  - **Cost.** 1 members request (2 with more than 200 members) plus 1–10 pages.

### `ttt claim [<id>|next]` (O1)

ttt reads the ticket at Plane, then classifies it:

| Reading at the source | Outcome | Basis |
|---|---|---|
| Closed, or mapped to completed or in-review (moved on) | Not claimed, **exit 3** (`refused`), "moved on at the source" | `scripts/claim.ts:92-105` |
| In progress (the `in_progress` state or any `started` type), and one of the assignees' emails is a current user identity | Re-claim, **exit 0**, nothing written | `claim.ts:141-167` |
| In progress and not assigned to a current user | **exit 8** (`conflict`) | `claim.ts:141-167` |
| Pending, but moved on by the time of the pre-write check (`stillFree`) | **exit 8** | `scripts/claim/source.ts:143-200` |
| Pending | One `PATCH state_id`, then a read-back of up to 3 tries at 300 ms × attempt (`source.ts:73-93`). Shows the target: exit 0. Shows another state: exit 3, cache unchanged. | |

- "Mapped past todo" means `mapRemoteToLocalStatus(state) ≠ "pending"`: the state is done, in progress, a review status, or blocked (`scripts/lib/status-helpers.ts:57-75`). `backlog`- and `unstarted`-type states with none of those names are pending.
- No assignee is written (O1), so Linear's two-reader window remains.

### `ttt status --set`

As on Linear (`scripts/status.ts:114-260`): resolve the target state, write it with `writeSourceStatus`, and update the cache on a 2xx. There is **no read-back**, unlike claim.
A target state that belongs to the dev project, written to a ticket from another project, is translated by name (§Cross-project writes).

### Cross-project writes (F009)

Status and label ids are per project in Plane, and a write with another project's state is a 400.
Before a write, the adapter takes the item's project from `sourceId`. If a given `state_id` or label id belongs to a different project, ttt translates it **by name** to the item's project, reading that project's states or labels once and caching them.
If the name is missing there, the write is refused with exit 7: `project <IDENT> has no state "<name>"`. No write is guessed.

### `ttt comment <id> <text>` / `--file`

Posts `comment_html = textToHtml(body)`, with the default access (`INTERNAL`).

### `ttt handoff`, `ttt declare`, `ttt pickup`

- The shared rules, plus §Comment trust: unproven comments are skipped, and the signer must be the token's principal.
- Handoff dedupe uses markers (`block.ts:165-172`). Declare dedupe uses canonical bodies.
- `handoff --release` builds and prints its preview as today, then refuses with `this source has no claim to release.` (exit 3, `scripts/handoff.ts:250-253`).

### `ttt create`

- Checks run before the create, in the order of `scripts/create.ts:376-412`:
  - Assignee: a configured user.
  - `--status`: by name; absent → Plane's default state.
  - Labels: config, then Plane. An unknown name exits **7** (`create.ts:216-224`).
  - `--parent`: looked up first; not found → 7.
  - Current cycle: read live.
- Then `POST` the work item, with `estimate` as the point value; a 400 → exit 3 and nothing is created. Then, if a cycle is current, `POST …/cycles/{c}/work-items/ {add:[id]}`.
- **Partial create (F023).** When the item exists but the cycle add fails, the adapter returns `{success:false, created:true, issue}`. `submitCreate` gains a branch for that case (shared, so other sources get it too) that prints `Created <id>, but <step> failed: <error>. Do not recreate it; add it to the cycle in Plane.`, exits with the failure's code, and puts `{created: true, id, sourceId}` in the error details. Today that branch prints no identifier (`create.ts:412-421`).
- CLI example: `ttt create -t "Fix login" --parent ENG-40 -p 2`. `-p` takes 0–4 (`create.ts:76-80`).

### `ttt edit <id>`

- Fields as today: `--title`, `--description` (codec), `--priority`, `--estimate`. `--label` resolves names from `config.toon` only, and warns about and skips unknown names (`scripts/edit.ts:239-259`).
- The field `PATCH` comes first, then the relations in argument order. Each looks up the other ticket (not found → 7). The first failure exits with its code, and earlier writes stay (`edit.ts:122-151,354-368`).
- `--blocks` and `--blocked-by` create a dependency (`blocking` / `blocked_by`).
- `--related`: ttt finds the active definition whose `outward` label equals `relates to`, case-insensitive, and sends **that definition's stored label** as `direction`, because Plane matches `direction` exactly and case-sensitively. No definition → exit 3 after the field PATCH.

### `ttt assign <id> <user>`

Sets `assignee_ids: [id]` (`scripts/lib/adapters/github-writes.ts:306-310`).

### `ttt cancel <id>`

The lowest-`sequence` `canceled`-type state **of the item's project** (from `sourceId`). None → exit 3, `no canceled-type state in project <IDENT>`.

### `ttt done <id>`

- **Port.** It is built from the completion context, so it has `localConfig.team` (F004). `moveTo` resolves the state name in the selected team, as `linear.ts:38-68` does today with `localConfig.team`. A test uses a selected team that is not first, with the same state name in two teams.
- **Modes, unchanged from Linear** (`scripts/lib/done/linear-handler.ts:39-282`):
  - `simple`: Done, then the parent to Done once no sibling is unfinished.
  - `strict_review`: `dev_testing_status` or `testing`; without either, a warning and Done. The parent goes to testing when its project is in `qa_pm_teams`.
  - `upstream_strict`:
    - No hand-off destination (no parent, or no `qa_pm_teams`): **testing only**, no Done write, with `STRICT_FALLBACK_HINT`.
    - An eligible parent that cannot move: **Done, then testing**.
    - A parent waiting on siblings: **keep Done**.
  - `upstream_not_strict`: Done, then the parent to testing, with no fallback.
  - The default mode is `upstream_strict` with `qa_pm_teams`, else `simple`.
- **Failures.** A failed parent update by itself does not fail the completion. A failed write of the ticket's own state, the strict fallback write included, does: it exits with that write's code.
- **Parent rules.**
  - The parent is the resolved parent from the work item read (§sync parent identifier), not a prefixed guess. No resolved parent: the parent is left alone, with a line saying why.
  - The parent's project must be in `config.teams`, and for testing in `qa_pm_teams`.
  - **Children** come from `GET work-items/?parent_id=<uuid>&expand=state&paginate=cursor&order_by=created_at` with `state_group__in=backlog,unstarted,started,completed,cancelled,triage`, so triage children count as unfinished. Drafts (`is_draft=true`) do not count, because Plane keeps them out of boards and they are not committed work.
  - A child is finished when its type is `completed` or `canceled`, or, for testing, when it is in a hand-off status (`scripts/lib/done/parent-issue.ts:20-40`).
  - **Fail closed.** If the children traversal does not finish (an error or a short page with a cursor), the parent is left alone: `Plane: Parent <id> unchanged (could not list all sub-issues: <reason>)`. Unfinished children: `Plane: Parent <id> unchanged (unfinished sub-issues: …)`.
  - Work items hidden from the token are invisible, so ttt cannot count them. This is a stated limit (decision.md Known gaps).
- **Log lines** use the source name (`Plane: ENG-42 → Done`). Linear's are unchanged.
- **Comment.** Posted after the move. Its dedupe uses canonical bodies or the commit marker. If it is missing: exit 3 with the existing rerun message (`scripts/lib/done/comment.ts:65-76`).
- **Read-back (F005).**
  - After a remote completion, Plane's `readBack.verify(id)` reads the ticket fresh with `searchIssue`, **ignoring the sync filter and the cache**, waiting out lag (`syncUntilStatus`).
  - **Missing** (null) → exit 7: `<id> is not at Plane after the completion; the completion is not verified.`
  - **Different status** → exit 8: `Remote status verification failed for <id>: expected <s>, got <t>. … check the issue in Plane.`
  - On a match, ttt merges the observation into `cycle.toon` under the merge's ownership rules (`writeTickets("done", …)` with source fields and local status) and returns that observation.
  - `done --from-remote` reads with `readBack.fetch(id, config)`.
  - Linear's existing wrapper keeps its current null behavior (see decision.md F005).
- With `status_source: local`, ttt writes nothing to Plane until `sync --update`.

### `ttt capabilities`

`sources` ends with `plane`. The workspace block shows `source: plane`, `name: Plane`, the capabilities, and `project`/`key` from `workspaceReport`.

## Rate limiting and retries

- **429.** ttt waits `Retry-After` (delta-seconds or HTTP date; default 1 s) and retries the same request, up to 3 times, for any method. If `Retry-After` exceeds 60 s, ttt does **not** retry early: it exits 6 with `Plane rate limit: retry after <n>s`. After 3 retries it exits 6 with `still throttled after 3 retries`.
- **5xx and network errors.** GETs only, up to 4 retries with 2^n × 500 ms backoff (at most 8 s). The 429 and 5xx budgets are separate. Writes never retry on 5xx or network errors.
- **Budget.** v1 documents 60 requests/minute per key. v2 documents only per-token throttling, so 60/min is a **planning assumption**, not a test oracle.
- **Counts.** The CLI tests assert exact **first-attempt** counts for named fixtures. Pages, retries, and storage transfers are counted separately, from the fake API's log. Formulas, where C = comments on a ticket, A = attachments, D = distinct parents outside the cache, and K = configured projects:

| Command | First-attempt API requests |
|---|---|
| full `sync` of N tickets | 1 auth + ⌈cycles/200⌉ + 1 states + ⌈members/200⌉ + max(1, ⌈rows scanned/200⌉) list pages + Σ⌈C/200⌉ comment pages + Σ max(1, ⌈A/200⌉) attachment pages + 1 per attachment + 1 per asset UUID + 1–K per distinct parent (+1 labels with a label filter, +1 states with `--update`, + rereads of retained local work) |
| single `sync <id>` | 1 auth + 1 lookup + ⌈C/200⌉ + max(1, ⌈A/200⌉) + attachments + assets + parent probes |
| `claim <id>` | 1 states + (1 + ⌈C/200⌉) per `searchIssue`: `readAtSource`, `stillFree`, and each read-back try. Typically 1 + 2·(1 + ⌈C/200⌉) + 1 PATCH + 1–3·(1 + ⌈C/200⌉). |
| `done` (simple, with parent) | the claim-style reads + 1 PATCH + parent: 1 states + ⌈children/200⌉ + 1 PATCH + comment check (1 + ⌈C/200⌉) + 1 POST + verify (1 + ⌈C/200⌉) per try |
| `show --query` | ⌈members/200⌉ + 1–10 pages |

  For example, 50 tickets each with ≤ 200 comments, 10 attachments in total, and no foreign parents need 1 + 1 + 1 + 1 + 1 + 50 + 50 + 10 = 115 requests: about 2 minutes at the assumed 60/min.

## Edge cases

- **Archived or deleted:** not found (7).
- **Moved to another project:** the old id is not found, and `sourceId` changes. The next full sync shows the ticket under its new id if it matches.
- **State renamed:** refusals as `scripts/lib/source-status.ts:44-51`.
- **Comment edited:** `authorUnproven`, so its block is never trusted. If the edit breaks the block, it does not parse.
- **Hidden comment:** dropped.
- **402:** exit 3, with `detail`.
- **Parent outside configured projects:** unresolved, left alone.
- **Key revoked mid-run:** the next API request exits 5. Earlier writes stay. A storage transfer failure never exits 5, since it carries no key.

## Non-goals

- `ttt migrate --to plane`, self-hosted Plane or a base URL, OAuth or bot tokens.
- `ttt config teams|filters|status`, `ttt label`, `handoff --release`.
- Rendering Markdown in Plane. Searching comments. Ranked search.
- Downloading third-party (non-Plane) images. Uploading attachments.
- Trusting edited comments, even when the original poster made the edit.
- Plane modules, epics, types, custom properties, intake, pages.

## Fake Plane API for CLI tests

`scripts/test-support/plane-mock.ts` is preloaded through `runCli`'s `workspace.preload` (`scripts/test-support/linear-workspace.ts:140-160`) and wraps `fetch` and DNS lookup.
It logs every request as `{origin, method, path, query, headers: {xApiKey: bool}, body, attempt}`, and keeps state in `MOCK_PLANE_STATE`.

| Route | Answers with |
|---|---|
| `GET /api/v2/users/me/` | The principal, or 401 unless the key is `test-key` |
| `GET /api/v2/workspaces/{w}/projects/` | Projects, including `Engineering Platform`/`ENG` and `QA` |
| `GET /api/v2/workspaces/{w}/members/?expand=member` | Rows with a `member_id` different from the row `id`; one without an email; two with the same display name |
| `GET …/projects/{p}/states/` | States with groups and sequence; one project with no `unstarted` state |
| `GET …/projects/{p}/labels/` | Labels |
| `GET …/projects/{p}/cycles/` | Cycles with timestamp boundaries (a start later today, an end earlier today) |
| `GET …/projects/{p}/work-items/` | Filters `state_id__in`, `assignee_id__in`, `label_id__in`, `cycle_id`; cursor and offset paging |
| `GET /api/v2/workspaces/{w}/work-items/` | Filters `project_id__in`, `parent_id`, `state_group__in`, `assignee_id__in`, `assignee_id__isnull`, `priority`; triage and draft children |
| `GET /api/v2/workspaces/{w}/work-items/{identifier}/` | One item; 404 for unknown, archived, or a key starting with a digit |
| `GET`/`PATCH …/projects/{p}/work-items/{i}/` | PATCH answers 400 for a state or label of another project |
| `POST …/projects/{p}/work-items/` | Next `sequence_id` |
| `GET …/work-items/{i}/comments/?expand=actor` | Paged; includes one edited by another user (`edited_at`, `updated_by_id`), one with no actor, and one hidden |
| `POST …/work-items/{i}/comments/` | Stores `comment_html` after the sanitizer rewrite (`\n` in `<pre>` → `<br>`, `'` → `&#39;`) |
| `POST …/cycles/{c}/work-items/` | `{added}` |
| `GET …/work-items/{i}/attachments/` | Attachments |
| `GET /api/v1/…/work-items/{i}/attachments/{id}/` | 302 to `https://storage.test/<id>?X-Amz-Signature=secret` |
| `GET /api/v1/workspaces/{w}/assets/{id}/` | `{asset_url: "https://storage.test/<id>?sig=secret"}` |
| `GET https://storage.test/<id>` | Bytes. **Fails the test if `X-Api-Key` is present.** |
| `GET https://evil.plane.so/x`, `https://10.0.0.5/x`, `https://storage.test/big` | Must never be requested with the key; private targets must never be requested at all; `big` streams 30 MiB |
| `POST …/dependencies/`, `GET /work-item-relation-definitions/`, `POST …/relations/` | Definitions with stored label `Relates To`; a direction that is not an exact match → 404 |

Failure switches: `MOCK_PLANE_FAIL_PATCH`, `MOCK_PLANE_LOSE_PATCH`, `MOCK_PLANE_429_ONCE`, `MOCK_PLANE_429_LONG` (`Retry-After: 120`), `MOCK_PLANE_FAIL_COMMENT`, `MOCK_PLANE_FAIL_CYCLE_ADD`, `MOCK_PLANE_ECHO_KEY`, `MOCK_PLANE_VANISH_AFTER_PATCH` (the next read is a 404), `MOCK_PLANE_CHILDREN_FAIL_PAGE2`.

## Live slices (`bun live/plane.live.ts --slice <n>`)

Each slice runs against a fresh `ttt-live-*` project in the boss's sandbox workspace (O5), deleted in `finally`.
Fixtures saved from live runs have signed query strings stripped.

| Slice | Checks | Passes when |
|---|---|---|
| 1 Auth and init | `init … -y --json`; a bad key | Correct JSON with `signer`, and correct config. The bad key exits 5, writes nothing, and never appears in the output. |
| 2 Sync and cycle | A cycle active now, one starting in an hour; sync; end the active one; sync; start the next; sync | The first sync holds exactly the in-cycle tickets assigned to me. The second clears `current_cycle` into the history. The third records the next cycle. v1 `cycle_view=current` is logged for comparison, not as the oracle. |
| 3 Claim and status | Ticket A unassigned: claim (0), then claim from a second directory with the same identity (8: in progress, not assigned to me). Ticket B assigned to me and in progress: claim (0, re-claim, no PATCH). Then `status --set in-review` | Exit codes as listed. Plane shows each status. |
| 4 Handoff round-trip (P1) | A handoff that passes `readsBack`, with `<`, `&`, `"`, `'`, `:`, CJK text, and two blockers (the `[2]:` rejection stays a separate unit test, `scripts/handoff.test.ts:173`); then read raw `comment_html`, pickup, rerun, declare, rerun declare | The decoded fence bytes equal the written fence bytes, **and** `parseHandoffs` deep-equals the block. Pickup lists it. Neither rerun posts (comment count unchanged). `latestRisk` returns the risk. |
| 5 Create, edit, assign, cancel | Create with parent, priority, labels, estimate; edit `--blocks` and `--related`; assign; cancel a ticket of a second project from a cold cache | The values read back. The ticket is in the cycle. The relation is stored. Cancel lands in the second project's `cancelled`-group state. |
| 6 Rate limit (P4) | 70 assigned tickets; sync | Exit 0 with 70 tickets. The first-attempt count matches the formula. Retries and 429 waits are logged separately. No duplicates. |
| 7 Identity (P2) | Post a comment; read `/users/me` and the roster; then edit that comment as a second member (`PLANE_LIVE_SECOND_KEY`) | `actor_id` equals the `/users/me` id, which equals a roster `member_id`, which maps to the configured email that is the block's `by`. After the edit, the comment has `edited_at` and the block is no longer trusted. |
| 8 Completion modes | A parent in project QA with two children (plus one triage child); `upstream_strict` on child 1, then child 2, then triage done; `strict_review` on another ticket | The parent stays until the triage child is finished, then moves to QA testing. `strict_review` lands in testing. Each read-back exits 0. |
| 9 Files (P6) | An attachment, an image embedded in the description, and one in a comment | Files with correct bytes in `.ttt/output/`, and `localPath` set. The image HTML is saved as a fixture without signatures. No request carried the key off `api.plane.so` (transport log). |
| 10 Description search | The term in the title, the term only in the description, and no term | Exactly the first two are returned. |

## Anchor commands

- `bun test scripts/lib/adapters/plane`
- `bun test scripts/lib/done` (`linear-handler.test.ts` and `parent-issue.test.ts` pass unchanged, through the compatibility wrapper)
- `bun test scripts/plane-source.test.ts`
- `bun test scripts/capabilities.test.ts scripts/source-routing.test.ts scripts/machine-docs.test.ts scripts/public-exports.test.ts scripts/done-job.test.ts scripts/sync.test.ts scripts/declare.test.ts scripts/create.test.ts scripts/project-config.test.ts scripts/credential-output.test.ts`
- `bun run type`, `bun run lint`, `bun test`
- `node docs/state-models/run.mjs`. It regenerates configs and writes reports; no verdict may move, and the regenerated files go in the same change.
- `bunx tsc -p live`, then `bun live/plane.live.ts --slice <n>` for 1–10.
