Status: approved
Approved at: 2026-12-10
Approved from: boss "ask fable to review then start" + "I don't use Fable now, use astra instead"; "Keep looping until P0/P1=0"; Astra re-check 10 (6ca9834): Blocking P0=0 P1=0

# Plane Cloud source: specification

Decisions and their basis are in [decision.md](decision.md). O1–O7 are confirmed. Review findings F001–F042 each have a disposition there.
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
ttt emits no path on a built-in storage host, and no query, fragment, or userinfo of a URL outside the user's personal trusted-host list, from Plane into `cycle.toon`, output, errors, or fixtures (§URL policy). Signed URLs are covered by that closed rule, whatever their parameter names. Bytes already on disk from an earlier policy are rewritten at the next cache write, with one stated interval after a trusted host is removed (§Promise, exactly). Protocol fences follow a stricter evidence policy that is the same on every machine.
Completion modes, parent rules, full read-back, Plane-hosted file download, and description search all work on Plane. Parent rules move a parent only when ttt can establish that it saw every child (§done).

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
| `plane_trusted_hosts` | Personal list of exact hosts whose URLs keep their query and fragment in ttt's output (§URL policy). Default empty. Never shared through `project.toon`. |
| `completion_mode`, `dev_testing_status`, `qa_pm_teams` | As on Linear. A `qa_pm_teams[].team` is a `config.teams` key of another project. |

### Shared project (`--share-project`)

`project.toon` carries `source: { type: plane, plane: { workspace } }`, `team`, and the portable local fields.
This means adding `plane` to `sourceFields`' allowlist (`scripts/lib/project-settings.ts:49-60`).

- **Pin (F011).** `targetPin` hashes `["plane", <workspace slug>, <dev project UUID>, <sorted QA/PM project UUIDs>]`. This keeps today's rule for non-forge sources, which pins the dev and every QA/PM destination id (`project-settings.ts:183-199`), and adds the workspace. A changed `project.toon` that keeps the slug and team key but changes a destination UUID fails `checkPin`.
- **Confirmation.** `targetDescription` shows `plane <workspace>: ENG (<uuid>), QA (<uuid>)`, which personal init prints and, interactively, asks to confirm (`share-project.ts:159-197`).
- **Drift.** A second machine's personal init takes the workspace and projects from `project.toon`. It refuses with exit 2 (`usage`) if `--workspace` or `--team` names something else, naming both values. A changed pin without `--force` and a matching `--workspace` and `--team` is refused with the existing `Project target changed` message. Both refusals happen **before any authenticated request**: the drift tests assert zero entries in the fake API log.
- **Confirmed target.** `personalOptions` passes the confirmed Plane target (`workspace`, dev project UUID and identifier) to `initPlane`, which uses it instead of picking the first listed project. If the confirmed UUID is no longer listed, init exits 7.
The project file never contains the key: `verifyPublishable` checks `PLANE_API_KEY` through `credentialNames()`.
It also never contains a URL that is not a canonical bare origin: `--share-project` refuses before writing (exit 3) if any portable free-text field has one, independent of the user's trusted list (F035, §Strict policy and names).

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
Every Plane read sets `SourceIssue.statusType` (new, optional) from the item's **own** state group, and `SourceIssue.closed` from that type. A **terminal** `statusType` (`completed` or `canceled`) is decisive: every gate that classifies a Plane read treats the item as closed before any name lookup (F014, §claim, §Order gates). A non-terminal `statusType` is used where the name is unknown in the dev project's states.

## Ticket ids

- A ticket id is `<PROJECT>-<n>`. Input is trimmed, and then must match `^[A-Z][A-Z0-9]*-\d+$` (case-insensitive), because Plane requires the project part to start with a letter. It is then upper-cased.
- The trimmed input is what `singleIssueId` is tested against. Each source's regex is consulted only in a workspace of that source (`scripts/lib/adapters/registry.ts:91`).
- Any identifier in the workspace resolves. A 404 (malformed, other workspace, invisible, archived, deleted) means not found (exit 7). So does a 200 with `archived_at` set.
- **`sourceId` is `<project UUID>:<work item UUID>`.** It is opaque to commands. Every UUID-only write (`cancel.ts:79-97` uses the cached `sourceId` without a read) therefore knows the item's project, in any process and from a cold cache. A `sourceId` without `:`, from a hand-edited cache, is refused with exit 7 and `run 'ttt sync <id>'`.
- **Every Plane wire id is decoded (F009).** The same decoder handles every UUID that crosses the adapter boundary: the `sourceId` argument of every method, `CreateIssueOptions.parentIssueId`, and `addRelation`'s second operand. Both components must be UUIDs (8-4-4-4-12 hex), or the call is refused with exit 7 before any request.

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
`ttt capabilities` reports `project` through a new optional registry hook, `workspaceReport(config, localTeam)`. `capabilities.ts` reads the effective `local.toon` `team` offline and passes it, because `readConfig` loads only `Config` (`scripts/capabilities.ts:40-59`). Plane's hook returns `{ project: <identifier of localTeam>, key: <same> }`, with no `auth` field. Without a local team it returns `{}`. Forges keep their current report (`capabilities.ts:61-81`). Test: two projects, the second selected, reports the second.

## Text in comments and descriptions (codec)

### Write (`textToHtml`)

- **Fence.** A fence opener is a line whose first three characters are three backticks, at column 0. Indented fences and `~~~` are not fences (this matches `scripts/lib/handoff/block.ts:96-100` and `declaration.ts:55`). A fence runs through the next line that starts with three backticks. A fence that is never closed runs to the end of the body.
- **Fenced lines.** One fence's lines, the opener and closing lines included, are joined with `\n` into one `<pre><code>…</code></pre>`, with no trailing `\n` before `</code>`.
- **Other lines.** Each non-empty line outside a fence becomes `<p>…</p>`. Empty lines outside fences are not written.
- **Escaping.** `&`, `<`, `>`, and `"` are escaped. Nothing else is.

### Read (`htmlToText`)

- Inside `<pre>`: tags are dropped, `<br>` becomes `\n`, entities are decoded, and every other character is kept. Nothing inside `<pre>` collapses.
- Outside `<pre>`: each closing `p`, `div`, `li`, `h1`–`h6`, `blockquote`, or `<br>` ends a line, and several boundaries in a row end one line. Other tags are dropped, and so are `href` values. `<img>` and `<image-component>` become a line `![image](<display ref>)` for the reader, where the display ref is the sanitized form from §Files, never the raw `src`. Downloads never re-parse that line (§Files).
- A `<pre>` block starts on a new line and is followed by one.
- Entities decoded: `&amp; &lt; &gt; &quot; &apos; &#39; &nbsp;` (`&nbsp;` becomes a space), and numeric `&#N;` / `&#xH;`. Other named entities are left as written.
- `\r\n` becomes `\n`, and the whole text is trimmed. `<p></p>` reads as empty.
- The HTML scanner is inert text processing. It executes nothing and derives no URLs except from `src` attributes of image tags.
- The decoded text then passes the display policy below (§URL policy) before `htmlToText` returns.

### URL policy (F030, F033, F034)

A list of signature parameter names can never be complete (OpenStack Swift uses `temp_url_sig`, for example), so ttt does not try to recognize signatures.
It applies a personal **display policy** to its own cache and output, and two machine-independent policies: **strict** for names and shared files, and **evidence** for protocol fences (§Three forms).

#### URLs and hosts

- **URL token.** A run of non-space characters starting with `http://` or `https://`, minus trailing `.`, `,`, `;`, `:`, `!`, `?`, `)`, `]`, `}`, `>`, `'`, and `"`, which stay in the text after the URL.
- **Normalized host.** The parsed host, lower-cased, converted to ASCII (IDNA), with any trailing dot removed.
- **Storage set (F030).** Hosts whose object paths can be capabilities. It is a **built-in constant**, known before any mapping, the same in every worktree and on every machine: `assets.plane.so`, `uploads.plane.so`, `*.amazonaws.com`, `storage.googleapis.com`, `*.blob.core.windows.net`. ttt never learns hosts at run time and keeps no host file.
  - **Why a constant.** v1 supports only Plane Cloud (boss: "只支援 Plane Cloud"). Plane's docs name `assets.plane.so` (avatar URLs) but not the host that attachment redirects and `asset_url` point to (their examples use `https://example.com`). The list covers Plane's own hosts and the common object stores; live slice 9 must confirm that Plane Cloud's actual attachment and asset hosts are on it before merge (premise P6).
  - **Unlisted storage targets fail closed.** A download whose attachment `Location` or asset `asset_url` host is not in the storage set is refused before any transfer: the file is listed without `localPath`, with the warning `Failed to download file <display ref>: storage host is not a known Plane Cloud host`. The host is not learned, and nothing else changes. So ttt never meets a storage host it does not already know.
- **Trusted hosts.** `local.toon` `plane_trusted_hosts` (boss: "Keep for trusted hosts"). It is personal to this workspace on this machine and empty by default.
  - Each entry is a bare host: no scheme, port, path, userinfo, wildcard, or trailing dot. It is normalized as above. Any other form is a config error (exit 2) naming the entry.
  - It is never read from `project.toon`, never written there by `--share-project`, and never copied by `personalOptions`. A `plane_trusted_hosts` key in `project.toon` is refused by `verifyPublishable`'s field check (exit 2).
  - A URL is **trusted** only when its scheme is `https`, it has no userinfo, its port is absent or 443, and its normalized host **equals** an entry. No suffix, substring, or subdomain matching. `http://` is never trusted.
  - Trust affects display only. It grants no download, no redirect, and no key: the download policy (§Files) and the key's origin rule (§Environment) ignore it.
  - **What trust means.** A trusted URL's query and fragment are kept as written, and **may contain a credential**. ttt does not look for signatures there.

#### Three forms

ttt uses one personal policy and two machine-independent ones. Each is a pure function of its inputs, rewrites a URL token only when a rule below fires, and otherwise leaves its bytes untouched.

| Form | Used for | Depends on |
|---|---|---|
| **Display** (personal) | ticket text in `cycle.toon`, and ticket text printed to the user (`show`, `pickup`, `--json`, `--toon`), personal saved fixtures | built-in storage set, trusted list |
| **Strict** (machine-independent) | names (§Names); **every error and diagnostic** (F030); anything written to a file meant for sharing or commit (`project.toon`, fixtures committed to the repository, §Shared project) | nothing |
| **Evidence** (machine-independent) | protocol fences (§Evidence policy) | nothing |

#### Display policy

For each URL token, in this order:

1. Host in the storage set → `https://<host>/`. Path, query, fragment, and userinfo are dropped. **Storage wins over trust.**
2. Trusted → kept unchanged.
3. Has userinfo, a query, or a fragment → those are dropped completely, keeping the rest of the bytes as written (`scheme://host[:port]/path`).
4. Otherwise → unchanged, byte for byte.

- **No marker in the text.** The output is a plain URL, so a second pass changes nothing: `display(display(x)) = display(x)` for a fixed storage set and trusted list (F034). Human-readable Plane views (`show` and `pickup` text) always print one footnote under Plane text: `Links in Plane text may be shortened; open the ticket in Plane for the full text.` It is unconditional, because a stored root URL cannot tell an original root from a shortened one. It is never part of a compared body, `--json`, or `--toon` output.
- **Where.** Every Plane-derived string ttt stores in `cycle.toon` or prints passes the display policy:
  - **Adapter.** Every string field of every issue, comment, and attachment it returns, by walking the objects, not by listing fields.
  - **Errors and diagnostics use strict, not display (F030).** Every error and warning text that carries Plane-derived content uses the strict form: `PlaneHttpError` (Plane's `detail` and its message, after key redaction), every error the transport throws (it wraps network errors so their message is strict-projected too), and every Plane-derived value a command interpolates into a diagnostic. A diagnostic can be printed early in a run, before a download teaches a storage host (`sync/push.ts:153-164` prints a failed read and continues), so it must not depend on the storage set. Strict rewrites only URL tokens, so the ticket id and exit code are kept.
  - **Every cache write, by every writer (F030).** In a Plane workspace, `updateCycleData` (`cycle-cache.ts:52-70`), the single place `cycle.toon` is serialized, applies the display policy to the final snapshot before `saveCycleData`, under the lock. **The policy is resolved inside the lock, immediately before serializing (F030),** never taken from the calling command: `updateCycleData` reads the effective `local.toon` (personal and portable overlays) from disk at that moment and takes its `plane_trusted_hosts`, plus the built-in storage set. A command that loaded its configs at start (`sync.ts:83-85`), or loaded none (`estimate.ts:168-172`), therefore cannot write with a stale or missing trusted list. If `local.toon` cannot be read or its trusted list is invalid, that write uses an **empty** trusted list (fail closed) and proceeds. Which tickets are projected is decided by each task's own `sourceType: plane`, not by the caller's config. It touches only the source-owned text fields (title, description, comments, attachments) of Plane tickets; estimates, local status, `reviewPushedAt`, and every other field are kept. This covers the sync merge, the sync failure path `recordPushedReviews` (`sync/merge.ts:289-308`) whether or not it writes, and every other writer (`estimate`, `claim`, `done`, `status`, `order`, …). A writer can therefore never write back text the current policy disallows (`estimate.ts:18-26` serializes the whole snapshot through `writeTickets`).
  - **Raw for merging, projected for output (F037).** `loadCycleData()` returns what is on disk: it is the merge base (`sync/adapter.ts:132`), the locked current row (`cycle-cache.ts:66`), and what every writer reads. A new `loadCycleView()` returns **detached** copies with the display policy applied to source-owned text, for output only. Cached `show` (text and `--json`, `show.ts:593-629`) and every other command that prints cache-derived ticket text read through it. `show --remote --toon` fetches from Plane (`show.ts:463-470,634-649`) and uses the display policy on that fresh read; it reads the cache only for local fields.
  - **Projection-aware merge (F037).** Because any writer can now project source text, a concurrent writer could make `local` differ from `base` only by projection. For Plane's source-owned text fields, the merge's change test (`sync/merge.ts:159-176`) compares `display(local)` with `display(base)` under the current policy, so a difference that is only projection is not a local edit, and the source's new text wins. Other sources and local fields keep the plain comparison.
- **No run-time learning.** Because the storage set is constant, every mapping, every write, and every `loadCycleView()` in every worktree applies the same storage rule from the first byte. There is no discovery rewrite, no per-worktree host state, and no interval between learning a host and cleaning the file.
- **Trusted host removed.** `local.toon` is edited by hand, so ttt learns of the removal at its next run. Output hides the query at once (`loadCycleView()`); the file loses it at the next cache write by any command. Until then the query stays on disk, as it was stored while the host was trusted. Do not copy `cycle.toon` elsewhere before that write, and rotate any credential that was in such a query (decision.md Known gaps).
- **Dedupe.** `canonicalBody` is `display(htmlToText(textToHtml(x)))` with the current storage set and trusted list. The stored side is re-read from Plane and passed through the same policy, so both sides agree, and a `done -m` rerun with a shortened link finds its comment.

#### Strict policy and names

- **Strict form.** Each URL token becomes its **canonical bare origin**, `https://<normalized host>/`, unless it already is that exact string. Path, query, fragment, userinfo, port, and `http` are all dropped. It uses no storage set and no trusted list, so it is the same on every machine, and it is idempotent.
- **A canonical bare origin is unchanged by every form:** display rule 1 yields the same string, rule 2 keeps it, rules 3–4 find nothing to drop, and strict leaves it.
- **Names (F030).** Names are written to `config.toon` before any download in a run, and some are matched on, so they use the strict policy, never the display policy:
  - **Project, state, and label names** are matched by name in config and writes, so ttt must not rewrite them. If a name contains any URL token that is not a canonical bare origin, init refuses with exit 3: `Plane <kind> <id> has a name containing a link; rename it in Plane.` The message does not print the name.
  - **Unusable names (F030, F039).** A name is **unusable** when it contains a URL token that is not a canonical bare origin, or when it starts with the reserved prefix `<unnamed:`. Plane allows renames ([update state](https://developers.plane.so/api-reference/v2/states/update-state.md)) and any unique name up to 255 characters, so a name valid at init can later become unusable, and a real state could be named like a placeholder.
    - **Lists omit them.** Every status, label, and project list the Plane adapter returns leaves out entries with unusable names, on every call. The `TaskSourceAdapter` methods keep returning plain arrays (`adapters/types.ts:304,314,319`); init gets the omitted ids from Plane's raw-list helper, which it already uses for the raw response. Matching (`resolveSourceTarget`, `source-status.ts:44-54`) and cross-project translation therefore never see them, and messages that list available names (`source-status.ts:44-51`, `order/remote.ts:135-140`) never print them. No placeholder string is ever put into a list.
    - **Init detects them before filtering.** Init reads the raw response, so it knows which names were unusable: it refuses an unusable dev-project state or label, or project name, with exit 3, naming the id, not the name.
    - **Effective config is validated, both objects (F039).** In a Plane workspace, `loadConfig()` (`utils.ts:304-338`) and `loadLocalConfig()` validate the **effective** objects, after the personal and portable overlays (`projectConfig`, `projectLocal`, `project-settings.ts:259-273`) and before any caller uses them, offline commands included (`ttt config show`, `config.ts:65-83`). An unusable name is refused with exit 2, naming the key, never the value:
      - `Config`: `statuses` keys and names, `status_transitions` values, `labels` names, `teams` names.
      - `LocalConfig`: `dev_testing_status`, every `qa_pm_teams[].testing_status`, `labels`, `exclude_labels`, and `team`. These are the strings `status-helpers.ts:41-49,65-72` compares with an observed status.
    - **Work items.** A work item in a state with an unusable name gets `status: "<unnamed: <state id>>"` for display, and its `statusType` from the group as usual, so the terminal-group rules still apply. Because neither effective config object can hold a name with the `<unnamed:` prefix, the placeholder can never equal a configured name, and name-based classification treats it as unknown.
    - **Work item labels.** The work item read expands labels on its own (design.md §Adapter methods), so the mapping omits expanded labels with unusable names at that ingress too, and `Task.labels` never holds one.
    - Result: a configured target whose state was renamed to an unusable name is a missing name (exit 7), never a match.
  - **Cycle names and member display names** are not matched on. ttt stores and prints their strict form. This covers the cycle name `recordCurrentCycle` writes and prints at the start of a sync (`sync/linear.ts:85-124`), before any download in the run.
- **Shared files (F035).** For `source.type: plane` only (`verifyPublishable` is shared with other sources' init, project-store, and migration paths, which keep their current rules), `--share-project` refuses with exit 3 before writing `project.toon` if any portable free-text field (team names, status names, label names, QA/PM team names, or any other string `projectConfig` copies, `project-settings.ts:83-111`) contains a URL token that is not a canonical bare origin. The message names the field and key, never the value. With the name rule above, init already keeps such names out of config; this check is the last gate before a file meant for commit, and it does not depend on the user's trusted list. Local init without `--share-project` is unaffected.

#### Evidence policy (protocol fences)

Handoffs and declarations must read the same on every machine, whatever its trusted list. The evidence policy depends on neither, and it checks the **bytes as written**, not parsed URL parts.

- **Admissible URL token**, exactly one of:
  - a **canonical bare origin**: `https://`, then a host that is already lower-case ASCII with no trailing dot, then exactly `/`. No port, no userinfo, nothing after the `/`;
  - a **path link on an evidence host**: `https://`, then exactly `github.com`, `gitlab.com`, or `app.plane.so`, then `/` and a path, with no port, userinfo, `?`, or `#`.
- **Why this holds on every machine.** Evidence is an admission check on the original decoded fence, not a normalization. Both admissible forms are byte-identical under every display policy (rule 4 applies), whatever the trusted list, and whatever the storage set except the evidence-host case below. A canonical bare origin is also unchanged by strict; a path link on an evidence host is not (strict gives `https://github.com/`), and strict is never applied to fences. So `http://uploads.plane.so/`, `https://Uploads.plane.so/`, `https://uploads.plane.so`, and `https://uploads.plane.so:443/` are all refused, because display would rewrite them.
- **Write.** On Plane, `handoff` and `declare` check the original fence bytes and refuse with exit 3 when any URL token is not admissible, **before** the preview, the digest, or a POST, `--dry-run` included: `the handoff contains a link ttt cannot carry as evidence (in --next/--blocker/--review/--tests): use an https://github.com, https://gitlab.com or https://app.plane.so link without a query, or a bare https://host/.` The message names the flag, never the URL.
- **Read.** A fence of a Plane comment is evidence only when every URL token in its raw decoded bytes is admissible. Otherwise the comment is marked `authorUnproven`. This is the same check as on write.
- **No remaining case.** The storage set is a constant that contains none of the evidence hosts, so display rule 1 never fires on an admissible path link.

#### Promise, exactly

- No Plane-derived output contains a path, query, fragment, or userinfo of a URL on a built-in storage host. A capability path on a storage host outside the built-in list is not recognized as storage (decision.md Known gaps); ttt never downloads from such a host.
- No Plane-derived output contains a query, fragment, or userinfo of an untrusted URL.
- **On disk:** this version never newly serializes a path on a built-in storage host: the rule is constant, the adapter applies it at mapping, and every write applies it again. It never writes an untrusted query, judged by the trusted list read inside the lock at that write, so a sync that started while a host was trusted cannot add a new query from that host after the trust was removed. Two kinds of old bytes can remain until that cache's next write: a query stored while its host was trusted (§Trusted host removed), and a storage path in a file an older ttt wrote. Output hides both at once.
- **In output:** every cache-derived print uses `loadCycleView()` with the current policy, so output never shows a storage path or an untrusted query, in any worktree, even before the file is rewritten.
- Errors and diagnostics contain only strict-form URLs (bare origins), whatever the trusted list and whenever in the run they are printed.
- A trusted URL is kept as written in this user's personal output and cache, and may carry a credential. It never reaches `project.toon` or any other file meant for sharing, which holds only strict-form URLs.
- **Not promised:** a secret in the path of a non-storage URL, or a secret outside any URL. Both are user-authored text kept as written (decision.md Known gaps).

#### Tests

- Inert sentinels in a description `<p>See <a href="x">https://files.example.test/f?temp_url_sig=SENTINEL-SW1&temp_url_expires=1</a></p>`, a plain-text comment URL `https://example.test/p?q=SENTINEL-Q2#SENTINEL-F3`, a storage path `https://uploads.plane.so/ws/SENTINEL-P4.png`, and an attachment title with `?k=SENTINEL-T5`. No sentinel appears in `cycle.toon`, stdout, stderr, or `--json`.
- **Unlisted storage host fails closed (F030):** an attachment whose v1 detail redirects to `https://storage.test/<id>` (not in the built-in set) is listed without `localPath`, with the warning, and the fake storage transport records zero dial attempts to `storage.test`. No host file is created, and a description containing `https://storage.test/SENTINEL-L6` is stored with the default display rule (path kept, no query): unlisted hosts are the stated Known gap, not learned.
- **Trusted:** with `plane_trusted_hosts: [docs.example.test]`, `https://docs.example.test/f?tab=files` is kept. These stay shortened: `http://docs.example.test/f?a=1`, `https://docs.example.test:8443/f?a=1`, `https://u@docs.example.test/f?a=1`, `https://sub.docs.example.test/f?a=1`, `https://docs.example.test.evil/f?a=1`, `https://evil-docs.example.test/f?a=1`.
- **Storage wins:** with `plane_trusted_hosts: [uploads.plane.so]`, `https://uploads.plane.so/a/b.png?sig=SENTINEL-W2` is stored and printed as `https://uploads.plane.so/`.
- **Two worktrees (F030):** registered worktrees A and B of one repository, each with its own `cycle.toon` holding `https://uploads.plane.so/ws/SENTINEL-R9` written by an older ttt. A runs `sync`; B runs no sync. B's `show ENG-1` and `show ENG-1 --json` print `https://uploads.plane.so/`, and B's next `estimate ENG-1 3` writes B's file without the sentinel. Decode both files directly.
- **Trust removed, cache only (F030, F038):** sync with `plane_trusted_hosts: [docs.example.test]` stores `https://docs.example.test/f?tab=SENTINEL-T10`; remove the entry; `show ENG-1` and `show ENG-1 --json` print no sentinel with **zero** requests to Plane. `pickup ENG-1` always reads the source (`show.ts:315-325` adds `--remote`), so it is tested separately: one source read, and its output has no sentinel under the current policy.
- **Raw merge base (F037):** cache ENG-1 with a trusted query, remove the trusted host, and change ENG-1's description at Plane. The next sync stores the **new** description (shortened), not the old one: base and local are both raw and equal, so the merge takes the source. Then `ttt estimate ENG-1 3` leaves every source-owned text field byte-identical.
- **Renamed state (F030):** init with a normal `In Review`; rename it at Plane to `In Review https://x.test/?q=SENTINEL-N14`; `status ENG-1 --set in-review` exits 7, zero PATCHes, and the list of available names omits it, with no sentinel.
- **Placeholder-named state (F039):** a real state named `<unnamed: <its own UUID>>` is refused by init (exit 3, naming the id). Each of these then exits 2, naming the key and not the value: `local.toon` with that name as `dev_testing_status`, then `ttt status`; `project.toon` with it as a QA `testing_status` override (restored by `projectLocal`), then `ttt status`; `config.toon` with it as a `status_transitions` value, then `ttt config show`. With the validation disabled in a unit test, renaming the state to one with a non-bare link still makes `resolveSourceTarget` miss it, because the list omits it: exit 7, zero PATCHes.
- **Renamed label (F039):** a label renamed to one with a non-bare link at Plane never appears in `Task.labels`, `cycle.toon`, or `show` output after the next sync.
- **Early diagnostic (F030):** in one sync, ticket A's push read fails with a `detail` containing `https://docs.example.test/x?k=SENTINEL-D15`, with `docs.example.test` trusted. stderr shows `https://docs.example.test/` (strict), with A's id and exit code kept.
- **Failure-path write (F030):** a sync pushes a review on ENG-1 (cached description `https://uploads.plane.so/ws/SENTINEL-W16`, written by an older ttt), then fails reading ENG-3. `cycle.toon` has ENG-1's new `reviewPushedAt`, `https://uploads.plane.so/` in its description, and unchanged local fields.
- **Failed sync with no push, then another writer (F030):** the same cache, a full sync **without** `--update` that fails reading ENG-3's detail, so no cache write happens. Then `ttt estimate ENG-1 3`: decoding `cycle.toon` from the file itself shows no sentinel, ENG-1's estimate is 3, and its local status and `reviewPushedAt` are unchanged.
- **Trust removed, then a write (F030):** with a trusted query stored, remove the trusted host, then run `ttt estimate ENG-1 3`: the file loses the query; estimate and local fields are kept. Again with `ttt estimate 3` and no ticket id, on a cache with a single in-progress ticket (`estimate.ts:168-172` loads no `LocalConfig`): same result.
- **Stale writer after revocation (F030):** sync A starts with `docs.example.test` trusted and is held after its config load (`MOCK_PLANE_HOLD` gate). Remove the trusted host, then run `ttt estimate ENG-1 3`, which cleans the file. Release A: it reads a **new** ticket NEW-1 whose description has `https://docs.example.test/f?k=SENTINEL-T18` and writes. Decode `cycle.toon` directly: no sentinel, NEW-1 present with `https://docs.example.test/f`.
- **Unreadable trusted list (F030):** make `local.toon`'s `plane_trusted_hosts` invalid between a command's start and its write: the write applies an empty trusted list and succeeds.
- **Projection-only difference (F037, unit):** base and local differ only by display projection, and the source has a new description: the merge takes the source's description.
- **Cycle name (F030):** an active cycle named `Sprint https://uploads.plane.so/SENTINEL-C11` or `Sprint https://storage.test/SENTINEL-C12`: neither the sync's output nor `config.toon` contains either sentinel (strict form).
- **Shared file (F035):** with `docs.example.test` trusted, a project named `Docs https://docs.example.test/?k=SENTINEL-S12` is refused by init (name rule) and, for a hand-edited config, `--share-project` exits 3 before writing `project.toon` and prints no sentinel.
- **Evidence bytes (F033):** handoffs with `http://uploads.plane.so/`, `https://Uploads.plane.so/`, `https://uploads.plane.so`, `https://uploads.plane.so:443/`, and `http://github.com/acme/app/pull/1` are refused with zero POSTs; `https://uploads.plane.so/` and `https://github.com/acme/app/pull/1` post once, are trusted by `pickup` on both installations, and a rerun posts nothing. Policy units are tested separately: `evidenceAdmissible` on the original fence admits both; `display` leaves both unchanged; `strict("https://github.com/acme/app/pull/1") = "https://github.com/"` and `strict("https://uploads.plane.so/") = "https://uploads.plane.so/"`.
- **Images (F036):** the same inert `<img src="https://img.example.test/a.png?v=SENTINEL-V13">` with the host trusted and untrusted: display ref `https://img.example.test/a.png?v=SENTINEL-V13` and `https://img.example.test/a.png`; and `<img src="https://uploads.plane.so/a.png?v=SENTINEL-V14">` trusted or not: `https://uploads.plane.so/`. Zero requests to either host in all cases.
- **Idempotence:** `display(display(x)) === display(x)` over every fixture, for ordinary and storage URLs and URLs followed by punctuation.
- **Dedupe across real invocations:** `done -m "see https://docs.example.test/file?tab=files"` (untrusted) and `done -m "see https://uploads.plane.so/a/b.png"`, each run twice as separate CLI processes: one POST each.
- **Init:** a state named `Review https://x.test/?q=SENTINEL-I7` → interactive and `-y` init exit 3 and print no sentinel.
- **Errors:** `MOCK_PLANE_ECHO_URL` returns a `detail` with `?sig=SENTINEL-E8`; the error output has no sentinel.
- **Evidence across installations:** installation A (empty trusted list) previews and posts a handoff with `https://github.com/acme/app/pull/12`; installation B (trusted `docs.example.test`) picks it up, and A's rerun posts nothing. A handoff with `https://docs.example.test/x` (path on a non-evidence host) is refused on both, with zero POSTs and no sentinel in the preview. A handoff by another user carrying `https://uploads.plane.so/x` is not trusted on either.

### Invariant

- **Supported.** For a **closed, LF-only protocol block** (a `toon ttt-handoff` or `toon ttt-declaration` fence) starting at a line start, the decoded fence bytes equal the written fence bytes. The block also parses to the same object: `parseHandoffs` deep-equals the input, for any `h` that passes `readsBack(h)` **and** whose URLs are all admissible under the evidence policy. ttt refuses to post any other block (F033), and admissible URLs are unchanged by every display policy, so every block ttt posts is covered on every machine.
- **Not claimed.** Whole-body equality is **not** claimed. Blank lines outside fences are dropped. Trailing spaces of an unclosed fence at the end of the body are lost to the trim. CRLF becomes LF.
- **Dedupe (F015).** Places that compare a stored comment body with a body ttt would post compare **canonical** forms, `canonical(x) = htmlToText(textToHtml(x))`. This is a new optional **adapter** method, `canonicalBody(text)`, so every caller that holds an adapter gets it, `postCompletionComment` included (its callers are `done-job.ts:372`, `linear-handler.ts:324`, `adapter-handler.ts:69`). Without it, the canonical form is the text itself. Each site keeps its current comparator around the canonical forms:
  - `declare`'s rerun check (`scripts/declare.ts:84`): `canon(c.body) === canon(body)`, exact, as today, plus its `signedBy` check.
  - `done -m`'s message-only check (`scripts/lib/done/comment.ts:47-50`): `canon(c.body).trim() === canon(body).trim()`, keeping today's trim, so `done-job.test.ts:145` (whitespace-tolerant rerun on Linear) still passes.
  - Handoff dedupe compares parsed markers (`block.ts:165-172`) and needs no change.
- Markdown outside fences is posted literally (O3).

## Comment trust (F002, F003)

- **Edited comments are untrusted evidence.**
  - A Plane comment with `edited_at` set, or with `updated_by_id` set to someone other than `actor_id`, is read with `authorUnproven: true` (a new optional `SourceComment` field). The same holds for a comment with no `actor_id`.
  - `trustedHandoffs`, `latestRisk`, and every `signedBy` dedupe (`block.ts:122-157`, `declaration.ts:12-40`, `declare.ts:84`) skip comments with `authorUnproven`. Plane documents that comment edits are not restricted to the poster, so the current body is not proven to be `actor_id`'s.
  - **Unsigned marker paths (F028).** `hasMarker` (`scripts/lib/done/comment.ts:20-25`, used by `done` and by `ttt order close` at `scripts/lib/order/close.ts:134`) and `done -m`'s message-only comparison also skip `authorUnproven` comments. An edited comment therefore cannot stand in for a required completion or order comment, and ttt posts a fresh one. Only Plane sets `authorUnproven`, so other sources keep their current author policy exactly.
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
  4. **Dev project.** `--team` matches identifier or name, case-insensitive. Unknown → exit 7, listing identifiers. With a confirmed shared target, its project UUID is used and nothing is picked (§Shared project). Absent: headless takes the first listed, as Linear does (`linear-prompts.ts:198-224`); interactive gets a picker.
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
- **Pagination (F021).** Every exhaustive read (work item list, comments, attachments, children, members, cycles, projects) uses `?paginate=cursor` with `order_by=created_at` or `-created_at`, both cursor-safe, so it is not capped at an offset of 10,000. ttt follows `next_cursor` until `has_more` is false, and repeats every filter, `order_by`, and `per_page` on each request, because the cursor encodes only a position (Plane pagination docs). Rows are deduplicated by id. A cursor traversal is **not a snapshot**: a row whose filter membership changes during the traversal can be missed or seen twice, as on Linear. No completeness claim in this spec depends on a snapshot. A traversal that fails partway throws.
- **`--update`** follows `push.ts:150-190` with the closure fix above. An `in_progress` push is a plain status write.
- **Single ticket.** An unknown id exits 7 and changes nothing.
- **Pre-write reads never stand for post-write state (F031).** No adapter-level cache serves `getIssue`. In a single-ticket sync, `sync/adapter.ts` passes the object it already holds into the detail and conversion steps, through a new hook flag `singleReadIsFull` (Plane: true, because `searchIssue` already carries comments; other sources: unset, so `:300` reads detail as today):
  - No push: the `searchIssue` result (`:140`) is both the row and the detail.
  - After a push, with a fresh reread: the reread replaces it as both the row and the detail, so `:322-332` take the status from the post-write observation.
  - After a push, when the reread fails: today's fallback `?? singleIssue` (`:234-237`) would merge the **pre-write** ticket. With `singleReadIsFull`, there is no fallback and the pre-write observation is never merged. The outcome depends on why the reread failed (F031):
    - **Not found** (`getIssue` returns null, `adapters/types.ts:335`, i.e. a 404 or 410): exit 7 with `<id> was updated at Plane, but is not found after the write; cycle.toon keeps its previous copy. Run 'ttt sync <id>' to check it.`
    - **Any other error** (401, 403, 429 after retries, 5xx, network): the error propagates with its own exit code (5, 6, …), as any request failure does.
    - **Either way, the push stays on record.** The sync's failure path runs `recordPushedReviews` (`sync/adapter.ts:367-370`), which records `reviewPushedAt` for a review push whose status unit no command changed (`sync/merge.ts:289-308`, tested at `sync.test.ts:816-839`). Nothing else in `cycle.toon` changes. A non-review push leaves `cycle.toon` unchanged.
    - Sources without the flag keep the fallback.
  - Tests (`MOCK_PLANE_VANISH_AFTER_PATCH` and a 401 switch, on single-ticket `sync --update`): an `in_progress` push + 404 → exit 7, one PATCH, `cycle.toon` byte-identical; a review push + 404 → exit 7, and the only change is `reviewPushedAt` on that ticket; a push + 401 on the reread → exit 5, no merge, review recorded as above.
  - Test: a single-ticket `sync --update` that moves the state persists the new status, and the request log shows lookup, PATCH, reread, in that order, with no further detail read.

### Files: attachments and embedded images

Only **Plane-hosted** files are downloaded, as Linear downloads only Linear-hosted files (`isLinearImageUrl`, `scripts/lib/sync/linear-details.ts:97,123`).
A third-party image URL is listed in `attachments` without `localPath`, and ttt never fetches it.

- **Extraction (F013, F030).** The adapter takes the `src` of every `<img>` and `<image-component>` from the raw `description_html` and the `comment_html` of non-hidden comments while it reads them, and classifies it at once:
  - `asset`: a bare asset UUID, or an `/api/v1|v2/workspaces/<this slug>/assets/<uuid>/` path on `https://api.plane.so`. Display ref: `plane-asset:<uuid>`.
  - `attachment`: an `/api/v1|v2/workspaces/<this slug>/projects/<uuid>/work-items/<uuid>/attachments/<uuid>/` path on that origin. Display ref: the API URL, which carries no signature.
  - `external`: anything else, including storage URLs that carry a signature. Display ref: `display(src)` under the current policy (F036): kept as written on a trusted host, shortened to `https://<host>/` on a storage host, else without query, fragment, and userinfo. **ttt never fetches it**, trusted or not: trust is a display rule and grants no download.
  - The **raw `src` is discarded at extraction**. Only the typed ref and its display ref leave the adapter. The display ref is what `htmlToText`, `Attachment.url`, warnings, and errors use.
  - The refs go on `SourceIssue.imageRefs` (new, optional), deduplicated by the post-policy display ref, so two untrusted variants that differ only by query become one entry, and two trusted variants stay two. `getIssue` and `searchIssue` fill them from the description **and** the comments. The Plane `downloadFiles` hook reads `fullIssue.imageRefs` (the detail read that also has the comments, `scripts/lib/sync/adapter.ts:300-310`), not the list row. It does not go through `extractImageUrls`, which accepts only absolute image URLs (`scripts/lib/files.ts:49-67`).
  - Test: a full sync where the only image is in a comment downloads it.
- **Two stages.**
  - **Authenticated API resolution** goes through `PlaneTransport`, with its 429 retry and auth semantics. A 401 or 403 fails the sync with exit 5, as any API request does. Each step sends the key and does not follow redirects:
    - Attachment list: `GET …/attachments/?is_uploaded=true` (v2).
    - Attachment: v1 `GET …/work-items/{i}/attachments/{id}/`. It must answer with a redirect, whose `Location` is the storage URL.
    - Asset: v1 `GET /api/v1/workspaces/{slug}/assets/{id}/`, giving `asset_url`.
    - No other API path is requested for an image (F017): a ref that matches neither route is `external`.
  - **Storage transfer** is best-effort and **never carries the key**. The storage URL (the `Location` or `asset_url`) is an ephemeral fetch URL: it lives only in memory for that transfer. A failure warns `Failed to download file <display ref>: <reason>`, with any URL in the reason reduced to its origin, leaves `localPath` unset, and the sync continues.
- **Download policy (F017).** Every storage request, the first and every redirect hop, must satisfy:
  - The host is in the built-in storage set (§URLs and hosts, F030). This check runs **inside the per-hop request function, on every hop, before DNS resolution or connection (F041)**: a first target or a redirect hop to any other host is refused there, with no dial attempt. Listed hosts are matched exactly, and `*.` entries only on a DNS label boundary (`a.s3.amazonaws.com` matches `*.amazonaws.com`; `evilamazonaws.com` does not).
  - `https:`, with no userinfo.
  - The host resolves only to globally routable addresses. Refused: `0.0.0.0/8`, loopback, RFC 1918, link-local (metadata `169.254.169.254` included), CGNAT `100.64/10`, benchmarking `198.18/15`, documentation ranges, `240/4` and broadcast, multicast, `::`, `::1`, unique-local `fc00::/7`, link-local `fe80::/10`, and the IPv6 forms that embed IPv4 (`::ffff:0:0/96` mapped, `64:ff9b::/96` NAT64, `2002::/16` 6to4, `2001::/32` Teredo). The check applies to every resolved address.
  - **The connection goes to the validated address.** The client resolves once, validates, and connects to exactly that address through a `lookup` override on `node:https`, so a second resolution by the HTTP client cannot swap in another address. TLS still verifies the certificate against the hostname (`servername`). This repeats on every hop. **Tests (F017):** each hop resolves exactly once; the socket's peer is the validated address; no connection is ever opened to a rejected address. Separately, a redirect to a **new** host that resolves to a disallowed address is refused at that hop.
  - At most 10 redirects (`files.ts:148-161`), 30 s per file, and 25 MiB per file, read as a stream and aborted past the cap.
  - At most 20 files per ticket and 200 per sync. Beyond that, ttt warns and skips.
- **Storage.** Files go to `.ttt/output/` (`scripts/lib/paths.ts:93`) as `<ticket id>_<attachment id>.<ext>` (`files.ts:166-172`). Embedded images get ids `embedded_<n>`. `Attachment.url` stores the display ref (§Display policy). A presigned URL ttt fetched never appears anywhere, because it stays in memory. A URL present in the source HTML follows §URL policy: kept with its query only on the user's trusted hosts in personal output and cache, and in strict form in errors and in fixtures meant for commit. Test: input HTML whose `src` is `https://uploads.plane.test/x.png?X-Amz-Signature=sekrit`; `sekrit` is absent from every serialized output.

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
| Closed (its own `statusType` is `completed` or `canceled`), blocked, or mapped to completed or in-review (moved on) | Not claimed, **exit 3** (`refused`), "moved on at the source" | `scripts/claim.ts:92-105`; `scripts/claim/resolve.ts:201-207` |
| In progress (the `in_progress` state or any `started` type), and one of the assignees' emails is a current user identity | Re-claim, **exit 0**, nothing written | `claim.ts:141-167` |
| In progress and not assigned to a current user | **exit 8** (`conflict`) | `claim.ts:141-167` |
| Pending, but moved on by the time of the pre-write check (`stillFree`) | **exit 8** | `scripts/claim/source.ts:143-200` |
| Pending | One `PATCH state_id`, then a read-back of up to 3 tries at 300 ms × attempt (`source.ts:73-93`). Shows the target: exit 0. Shows another state: exit 3, cache unchanged. | |

- "Mapped past todo" means `mapRemoteToLocalStatus(state) ≠ "pending"`: the state is done, in progress, a review status, or blocked (`scripts/lib/status-helpers.ts:57-75`). `backlog`- and `unstarted`-type states with none of those names are pending.
- No assignee is written (O1), so Linear's two-reader window remains.
- **Foreign-project states (F014).** Both claim reads, `fetchRemoteTask` (`scripts/claim/resolve.ts:111-143`) and `readAtSource`/`stillFree` (`scripts/claim/source.ts:143-265`), first check `issue.statusType`: a terminal type makes the local status `completed` **before** the name classification. Today `localStatusOfType` lets any non-pending name win (`resolve.ts:97-104`), so a foreign `cancelled`-group state named like the dev project's In Progress would read as `in-progress` and, assigned to me, be accepted as my claim (`claim.ts:141-182`). Otherwise the name classification runs as today, with a non-terminal `statusType` filling in for an unknown name. Sources that do not set `statusType` keep today's order exactly. A refused item gets no status write, no translation (§Cross-project writes), and no claim recorded in `cycle.toon`.
  - Tests: a QA item in `In Progress` of the `cancelled` group, assigned to me (name collision), and a QA item in `Won't fix` (unknown name): both exit 3 with zero PATCHes and the cache unchanged.

### Order gates (F014)

`ttt order review` (`scripts/lib/order/remote.ts:160-183`) and `ttt order close` (`scripts/lib/order/close.ts:100-113`) take the type from the dev project's statuses loaded in `connectRemote` (`remote.ts:87-101`). On Plane they use `issue.statusType` first, so a terminal group is decisive before any name lookup:

- `order review`: a `completed` or `canceled` item is refused (or left as it is with `leaveCanceled`), whatever its name. No review status is written.
- `order close`: a `canceled` item is refused with the existing `ttt order return` hint; a `completed` item is already done. No completion write and no comment on refusal.
- **The type is authoritative both ways.** With a `statusType` set, `alreadyDone` is `statusType === "completed"` only; the done-name check at `close.ts:106` (`issue.status === doneStatus`) is skipped, so an open foreign item whose state is named `Done` but is in the `started` group is not taken as completed. The same holds for the done-name check in `order review` (`remote.ts:171-175`).
- Sources that do not set `statusType` keep the name lookup and the done-name check unchanged.
- Tests: the same collision and unknown-name items as in §claim, through `order review` and `order close`: refused, zero PATCHes, zero comments, and the order unchanged. An open QA item in a `started`-group state named `Done` (Plane keeps state names unique per project, so QA has no other `Done`): `order close` does not take it as already done, tries to complete it, and the same-group guard refuses the translation of the dev target `Done` (`completed`) before any PATCH. Result: exit 3, zero PATCHes, zero comments, and the order stays open. A separate success fixture uses a completed-group target named `Shipped` in both ENG and QA: `order close` moves the QA item to QA's `Shipped` and closes.

### `ttt status --set`

As on Linear (`scripts/status.ts:114-260`): resolve the target state, write it with `writeSourceStatus`, and update the cache on a 2xx. There is **no read-back**, unlike claim.
A target state that belongs to the dev project, written to a ticket from another project, is translated by name (§Cross-project writes).

### Cross-project writes (F009)

Status and label ids are per project in Plane, and a write with another project's state is a 400.
Before a write, the adapter takes the item's project from `sourceId`. If a given `state_id` or label id belongs to a different project, ttt translates it **by name** to the item's project, reading that project's states or labels once and caching them.
If the name is missing there, the write is refused with exit 7: `project <IDENT> has no state "<name>"`. No write is guessed.

- **Same group (F014).** A translated state must be in the **same state group** as the state it replaces, because Plane defines progress by group, not by name (states overview). Otherwise the write is refused with exit 3 before any PATCH: `project <IDENT> has "<name>" in group <group>, but the target is <group>; not moved.` This applies to every translated status write: claim, `status --set`, `done`, `order review`, and `order close`.
- **Read-back checks the group too.** Claim's read-back (`scripts/claim/source.ts:61-69,85-91`) compares only the shown name today. When the read carries `statusType`, the claim holds only if both the name and the group match the target. Other sources keep the name check.
- Test: the round-5 fixture, a **pending** QA item whose project has `In Progress` in the `cancelled` group: claim exits 3 with zero PATCHes and the cache unchanged.

### `ttt comment <id> <text>` / `--file`

Posts `comment_html = textToHtml(body)`, with the default access (`INTERNAL`).

### `ttt handoff`, `ttt declare`, `ttt pickup`

- The shared rules, plus §Comment trust: unproven comments are skipped, and the signer must be the token's principal.
- Handoff dedupe uses markers (`block.ts:165-172`). Declare dedupe uses canonical bodies.
- **Fence-stable posts (F033).** `readsBack` checks the plain TOON block (`scripts/handoff.ts:233-237`), which a URL with a query passes. On Plane, `buildHandoff` and the declaration builder also require every URL in the block to be admissible under the evidence policy (§URL policy), through the adapter's `evidenceAdmissible(body)`. That rule depends on neither the trusted list nor the storage set, a constant, so the same block is accepted on write and trusted on read on every machine. Otherwise they refuse with exit 3 **before** the preview is printed, the digest is shown, or anything is posted, naming the flag, never the URL. `--dry-run` refuses the same way, so no preview carries the value.
  - Tests: a handoff whose `--next` holds `https://files.example.test/f?temp_url_sig=SENTINEL-H1` exits 3 with zero POSTs, and `SENTINEL-H1` is absent from stdout, stderr, and `--json`. A normal handoff posts once, `pickup` lists it, and a rerun posts nothing. The cross-installation test in §URL policy covers fresh-process posting and reading after storage discovery.
- `handoff --release` builds and prints its preview as today, then refuses with `this source has no claim to release.` (exit 3, `scripts/handoff.ts:250-253`).

### `ttt create`

- Checks run before the create, in the order of `scripts/create.ts:376-412`:
  - Assignee: a configured user.
  - `--status`: by name; absent → Plane's default state.
  - Labels: config, then Plane. An unknown name exits **7** (`create.ts:216-224`).
  - `--parent`: looked up first; not found → 7.
  - Current cycle: read live.
- With `--estimate`, read the target project's `estimate_id` and list that scale's points.
  Match the CLI value to exactly one point value and send its UUID as `estimate_point_id`; Plane Cloud rejects the raw `estimate` value.
  If there is no active scale or no unique match, exit 3 without writing.
- Then `POST` the work item; a 400 → exit 3 and nothing is created.
  If a cycle is current, `POST …/cycles/{c}/work-items/ {add:[id]}`.
- **Partial create (F023).** When the item exists but the cycle add fails, the adapter returns `{success:false, created:true, issue}`. `submitCreate` gains a branch for that case (shared, so other sources get it too) that prints `Created <id>, but <step> failed: <error>. Do not recreate it; add it to the cycle in Plane.`, exits with the failure's code, and puts `{created: true, id, sourceId}` in the error details. Today that branch prints no identifier (`create.ts:412-421`).
- CLI example: `ttt create -t "Fix login" --parent ENG-40 -p 2`. `-p` takes 0–4 (`create.ts:76-80`).

### `ttt edit <id>`

- Fields as today: `--title`, `--description` (codec), `--priority`, `--estimate`. `--label` resolves names from `config.toon` only, and warns about and skips unknown names (`scripts/edit.ts:239-259`).
- Resolve `--estimate` as in create, using the item's project rather than the configured dev project.
  A missing or ambiguous point refuses the edit before any write.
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
- **Failures (F027)**, in Linear's branch order (`linear-handler.ts:163-282`), which the port keeps exactly:
  1. `upstream_strict` with no hand-off destination **and** a testing status (`dev_testing_status` or `testing`): one testing write; its result is the completion's. Without a testing status, this branch does not apply, and the general path below writes Done.
  2. General upstream path: write Done, without ending the completion yet if it fails. Then try the parent.
  3. In strict mode, when the parent did not move, is not waiting on siblings, and a testing status exists: write testing. **That write decides the completion**: success returns testing, even after a failed Done write; failure exits with its own code.
  4. Otherwise, a failed Done write fails the completion with its code.
  5. A failed parent update by itself never fails the completion.
  - Tests pin "Done fails, fallback succeeds → exit 0 at testing" and "strict, no parent, no testing status → Done".
- **Parent rules.**
  - The parent is the resolved parent from the work item read (§sync parent identifier), not a prefixed guess. No resolved parent: the parent is left alone, with a line saying why.
  - The parent's project must be in `config.teams`, and for testing in `qa_pm_teams`.
  - **Children (F007)** come from the inclusive listing `GET work-items/?parent_id=<uuid>&archived=true&is_draft=false&expand=state&paginate=cursor&order_by=created_at`. Plane documents that `archived=true` drops **all** default exclusions, triage included, and also returns drafts and items of archived projects (workspace list, `archived` parameter). ttt then drops, on its side, rows with `archived_at` set, rows with `is_draft` true, and rows whose project is archived. The project set comes from `GET projects/?include_archived=true` (cursor, cached per process), which lists archived projects explicitly; a child whose project is not in that set is **unknown**, never assumed active, and makes completeness unestablished. Triage children therefore count as unfinished. Drafts do not count, because Plane keeps them out of boards and they are not committed work.
  - A child is finished when its type is `completed` or `canceled`, or, for testing, when it is in a hand-off status (`scripts/lib/done/parent-issue.ts:20-40`).
  - **Completeness precondition (F007, O6 "Owner/admin only").** A parent is written only when ttt can establish that the listing shows every child. It checks **effective permissions**, not the roster, because Plane warns that changing membership grants does not update member records, and a grant's `permissions_deny` overrides a parent's role (permission grants overview):
    1. **Workspace.** `GET /workspaces/{w}/permissions/me/` returns `relation` `owner` or `admin`. Plane: owners and admins "can access any project's content without being added to it" (roles guide), are always admitted to audience-restricted work items (audiences overview), and a PAT acts with its user's permissions (authentication guide).
    2. **Every active project.** For each project in the `include_archived` set with `archived_at` null, `GET projects/{p}/permissions/me/` lists the exact, unconditional entry `workitem:view` (no `+condition` suffix). This catches a project-level deny. Cached per process.
    3. **No item-level grants.** Plane documents that grants attach only to resource types with a `manage` action, and that `workitem` is not one (permission grants overview, "Who can manage grants"), so no per-item deny can hide a child from an admin; audiences already admit admins.
    4. **Listing.** The children traversal finished (no error, `has_more` false), and every child's project is known (above).
    - **Deployment precondition.** A project hidden from the token's own project list by a deny cannot be checked, because ttt never sees it. This is stated in the README as the supported setup for parent rules: no grant denies the token's user `project:view` or `workitem:view`.
    - P7 (owner or admin sees private, unjoined projects' children) is documented by the roles guide; live slice 8 is integration verification.
  - **Fail closed.** When completeness is not established, the parent is left alone and ttt says why; the child still completes. In `upstream_strict` this counts as "the parent did not move", so step 3 above applies, as for any failed parent update. Messages:
    - `Plane: Parent <id> unchanged (cannot confirm every sub-issue is visible: the token's user is <relation>, not a workspace owner or admin)`
    - `Plane: Parent <id> unchanged (cannot confirm every sub-issue is visible: no unconditional workitem:view in project <IDENT>)`
    - `Plane: Parent <id> unchanged (cannot confirm every sub-issue is visible: sub-issue in unknown project <uuid>)`
    - `Plane: Parent <id> unchanged (could not list all sub-issues: <reason>)`
    - `Plane: Parent <id> unchanged (unfinished sub-issues: …)`
- **Log lines** use the source name (`Plane: ENG-42 → Done`). Linear's are unchanged.
- **Comment.** Posted after the move. Its dedupe uses canonical bodies or the commit marker. If it is missing: exit 3 with the existing rerun message (`scripts/lib/done/comment.ts:65-76`).
- **Read-back (F005).**
  - After a remote completion, Plane's `readBack.verify(id)` reads the ticket fresh with `searchIssue`, **ignoring the sync filter and the cache**, waiting out lag (`syncUntilStatus`).
  - **Missing** (null) → exit 7: `<id> is not at Plane after the completion; the completion is not verified.`
  - **Different status** → exit 8: `Remote status verification failed for <id>: expected <s>, got <t>. … check the issue in Plane.`
  - On a match, ttt merges the observation into `cycle.toon` under the merge's ownership rules (`writeTickets("done", …)`) and returns it. **Only fields the read observed are written (F029):** status, title, description, priority, labels, assignees, parent, URL, and comments, set explicitly rather than through `fieldsOf` (`scripts/lib/cycle-cache.ts:188-200`), which reports absent fields as undefined that `withFields` would delete (`:204-212`). `attachments` and their `localPath`s belong to the sync hook and are never in this write. Test: `sync` downloads a file, `done` verifies, and the cached attachment, its `localPath`, and the file remain.
  - **Derived local status (F032).** The same write sets `localStatus`, derived from the observed status as Linear's read-back does with `preserveLocalStatus: false` (`scripts/lib/sync/single.ts:135-145`, `done-job.ts:311`): `mapRemoteToLocalStatus`, with a terminal `statusType` deciding `completed`. Without it, `done`'s rerun check (`done-job.ts:244-264`) would still see `in-progress` and complete again. Rerun results by mode, all with zero PATCHes, matching Linear's read-back today:
    - `simple`, `upstream_not_strict`, and `upstream_strict` that reached Done: `localStatus: completed`, so the rerun reports already done (exit 0, `done-job.ts:251-260`).
    - `strict_review` at Testing: `completionTarget` is the testing status (`done-job.ts:176-183`), so the rerun reports already done (exit 0).
    - `upstream_strict` **fallback** to Testing (parent could not move): `localStatus: in-review`, and `completionTarget` is unset for this mode, so the rerun refuses with `describeNotInProgress` (exit 3, `done-job.ts:261-263`), as it does on Linear. That refusal is the specified result: the child is in review and is no longer this machine's claim. ttt does not record its own fallback separately.
    - Tests: each mode above, the fallback as its own fixture, plus attachments kept.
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
| full `sync` of N tickets | 1 auth + max(1, ⌈cycles/200⌉) + 1 states + max(1, ⌈members/200⌉) + max(1, ⌈rows scanned/200⌉) list pages + Σ max(1, ⌈C/200⌉) comment pages + Σ max(1, ⌈A/200⌉) attachment pages + 1 per attachment + 1 per asset UUID + 1–K per distinct parent (+1 labels with a label filter, +1 states with `--update`, + rereads of retained local work) |
| single `sync <id>` | 1 auth + 1 lookup + max(1, ⌈C/200⌉) + max(1, ⌈A/200⌉) + attachments + assets + parent probes. No second detail read (F031, §sync). With `--update` and a push: + 1 states + 1 PATCH + one **post-write reread** (1 + max(1, ⌈C/200⌉)). |
| `claim <id>` | See the named fixtures below. A `searchIssue` is 1 lookup + max(1, ⌈C/200⌉) comment pages. A warm ticket gets `readAtSource`; a cold one gets `fetchRemoteTask` **instead** (`claim.ts:77-84` skips `readAtSource` for fetched tasks). |
| `done` (simple, with parent) | See the named fixtures below. A warm `done` reads the ticket locally (`done-job.ts:238-264`) and makes **no claim reads**. |
| `show --query` | max(1, ⌈members/200⌉) + 1–10 pages |

  **Named fixtures** (all with ≤ 200 comments per ticket, ≤ 200 projects and children, active projects ENG and QA, and read-backs that match on the first try). States are cached per project in module scope, so every adapter instance in the process shares them. Every item the adapter reads records its UUID → identifier in the per-process parent cache, so a parent already read needs no probe (§sync parent identifier).
  `done-simple-parent` runs `ttt done ENG-42 -m "fixed"`, with no earlier matching comment on ENG-42. ENG-42's `parentIssueId` (`QA-7`) comes from `cycle.toon`, resolved by the sync. QA-7 has no parent. The parent steps follow design.md §CompletionPort: parent lookup, target state, then `childrenComplete`.

  | Fixture | Reads, in order (not post-write rereads) | Writes | Post-write rereads (separate log) |
  |---|---|---|---|
  | `claim-warm` (ENG-42 in `cycle.toon`, pending) | states ENG (`connectSource`); `readAtSource`: lookup, comments; `stillFree`: lookup, comments | 1 PATCH | read-back: lookup, comments |
  | `claim-cold` (ENG-42 not cached, pending) | `fetchRemoteTask`: lookup, comments, states ENG (`resolve.ts:134-138`); `stillFree`: lookup, comments (`connectSource` reuses the cached states) | 1 PATCH | read-back: lookup, comments |
  | `done-simple-parent` (ENG-42 warm, in progress; parent QA-7 resolved; every sibling finished) | states ENG (`moveTo`) | PATCH ENG-42 | — |
  | (continued: parent) | QA-7: lookup, comments; states QA; workspace `permissions/me/`; projects page; `permissions/me/` for ENG and QA; children page | PATCH QA-7 | — |
  | (continued: comment and verify) | comment check: lookup, comments (no parent probe: QA-7's UUID is cached) | POST comment | verify: lookup, comments |

  So `claim-warm` and `claim-cold` each make 5 reads, 1 PATCH, and 2 post-write rereads; `done-simple-parent` makes 1 + 8 + 2 = 11 reads, 3 writes, and 2 post-write rereads.
  **Every list counts its first page, even when empty** (cycles, members, projects, list pages, comments, attachments, children): learning that a list is empty costs one request.
  The tests count actual calls for each named fixture. Each fixture states its preconditions: number of cycles (0 or more), whether the ticket is warm or cold in `cycle.toon`, comment and attachment counts, and active projects. The fake API logs **post-write rereads** (claim read-back, `sync --update` reread, `done` verify) separately from pre-write reads, so a test can assert both counts and their order. Slice 6 seeds tickets with no comments and a project with no cycles, so the `max(1, …)` terms are exercised.
  For example, 50 tickets each with ≤ 200 comments (none counts as one page), 10 attachments in total, and no foreign parents need 1 + 1 + 1 + 1 + 1 + 50 + 50 + 10 = 115 requests: about 2 minutes at the assumed 60/min.

## Edge cases

- **Archived or deleted:** not found (7).
- **Moved to another project:** the old id is not found, and `sourceId` changes. The next full sync shows the ticket under its new id if it matches.
- **State renamed:** refusals as `scripts/lib/source-status.ts:44-51`.
- **Comment edited:** `authorUnproven`, so its block is never trusted. If the edit breaks the block, it does not parse.
- **Hidden comment:** dropped.
- **402:** exit 3, with `detail`.
- **Parent outside configured projects:** unresolved, left alone.
- **Token user is not a workspace owner or admin:** parents never move automatically; the child still completes (O6).
- **URL with a query in source HTML:** as an image or as visible text, shown through the display policy: query kept only on a trusted host, removed otherwise (§URL policy). An external image is never fetched, trusted or not. A storage-origin URL keeps only its host, trusted or not.
- **URL in a name:** a project, state, or label name with a non-bare-origin URL is refused at init; cycle names and member display names use the strict form (§Strict policy and names).
- **Handoff or declaration with a URL that is not admissible evidence:** refused before preview or post (F033).
- **Pending foreign item whose project maps the target name to another group:** refused before any write (F014).
- **Roster says admin, effective relation does not:** completeness is not established; the parent stays (F007).
- **Foreign `cancelled`-group state with a dev-project name:** closed for claim and order gates; never accepted as a claim (F014).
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
| `GET /api/v2/workspaces/{w}/members/?member_id=<id>` | The principal's roster row with `role` `admin`, even when `MOCK_PLANE_RELATION` makes the effective relation `member` (stale roster) |
| `GET /api/v2/workspaces/{w}/permissions/me/` | `relation` from `MOCK_PLANE_RELATION` (default `admin`) |
| `GET …/projects/{p}/permissions/me/` | `permission_grants` with `workitem:view`, except projects listed in `MOCK_PLANE_DENY_VIEW` (no entry) or `MOCK_PLANE_COND_VIEW` (`workitem:view+creator` only) |
| `GET …/projects/{p}/states/` | States with groups and sequence; one project with no `unstarted` state; QA has `Won't fix` (`cancelled`), a name the dev project lacks |
| `GET …/projects/{p}/labels/` | Labels |
| `GET …/projects/{p}/cycles/` | Cycles with timestamp boundaries (a start later today, an end earlier today) |
| `GET …/projects/{p}/work-items/` | Filters `state_id__in`, `assignee_id__in`, `label_id__in`, `cycle_id`; cursor and offset paging |
| `GET /api/v2/workspaces/{w}/work-items/` | Filters `project_id__in`, `parent_id`, `state_group__in`, `assignee_id__in`, `assignee_id__isnull`, `priority`, `is_draft`, `archived`. Applies Plane's default exclusions (triage, drafts, archived) unless `archived=true`, so a children listing without it misses the triage child. Children include a triage, a draft, an archived one, and one in an archived project |
| `GET /api/v2/workspaces/{w}/projects/` | Includes one archived project only with `include_archived=true`; a child row can point to a project absent from both lists (unknown) |
| `GET /api/v2/workspaces/{w}/work-items/{identifier}/` | One item; 404 for unknown, archived, or a key starting with a digit |
| `GET`/`PATCH …/projects/{p}/work-items/{i}/` | PATCH answers 400 for a state or label of another project |
| `POST …/projects/{p}/work-items/` | Next `sequence_id` |
| `GET …/work-items/{i}/comments/?expand=actor` | Paged; includes one edited by another user (`edited_at`, `updated_by_id`), one with no actor, one hidden, an edited one that carries a completion marker, and one whose only content is an image |
| Description HTML fixtures | The §URL policy sentinels, including an unlisted `storage.test` path, cycles named with `uploads.plane.so` and `storage.test` paths, an image on `img.example.test` with a query sentinel, (a Swift `temp_url_sig` link, a plain query and fragment, a storage path, an attachment title), a handoff fence by another user containing a URL with a query, a QA state `Done` in the `started` group and `In Progress` in the `cancelled` group, an `<image-component>` with an asset UUID, an `<img>` with the v1 attachment path, an `<img>` with an unsupported `/api/v2/…/projects/` path, and an `<img src="https://uploads.plane.test/x.png?X-Amz-Signature=sekrit">` |
| `POST …/work-items/{i}/comments/` | Stores `comment_html` after the sanitizer rewrite (`\n` in `<pre>` → `<br>`, `'` → `&#39;`) |
| `POST …/cycles/{c}/work-items/` | `{added}` |
| `GET …/work-items/{i}/attachments/` | Attachments |
| `GET /api/v1/…/work-items/{i}/attachments/{id}/` | 302 to `https://uploads.plane.so/<id>?X-Amz-Signature=secret`; one attachment redirects to `https://storage.test/<id>` (unlisted) |
| `GET /api/v1/workspaces/{w}/assets/{id}/` | `{asset_url: "https://uploads.plane.so/<id>?sig=secret"}` |
| Storage transport (F042) | The preload replaces `node:https.request` and `dns.lookup` with an in-process fake, so CLI tests open no real sockets. The fake records every dial attempt (host, address) and serves bodies as streams. |
| `GET https://uploads.plane.so/<id>` | Bytes, through the fake storage transport. **Fails the test if `X-Api-Key` is present.** |
| `GET https://uploads.plane.so/big` | Streams 30 MiB from a listed host, so the transfer starts and the 25 MiB cap must abort it (F042) |
| `GET https://uploads.plane.so/hop-out` | 302 to `https://img.example.test/x` (public, unlisted): the second host must get **zero dial attempts** (F041) |
| `GET https://uploads.plane.so/hop-in` | 302 to `https://a.s3.amazonaws.com/x` (listed): served (F041) |
| `GET https://storage.test/<id>` | **Fails the test if dialed at all** (unlisted storage host). |
| `GET https://evil.plane.so/x`, `https://10.0.0.5/x` | Must never be requested with the key; private targets must never be dialed |
| `POST …/dependencies/`, `GET /work-item-relation-definitions/`, `POST …/relations/` | Definitions with stored label `Relates To`; a direction that is not an exact match → 404 |

Failure switches: `MOCK_PLANE_FAIL_PATCH`, `MOCK_PLANE_LOSE_PATCH`, `MOCK_PLANE_429_ONCE`, `MOCK_PLANE_429_LONG` (`Retry-After: 120`), `MOCK_PLANE_FAIL_COMMENT`, `MOCK_PLANE_FAIL_CYCLE_ADD`, `MOCK_PLANE_ECHO_KEY`, `MOCK_PLANE_VANISH_AFTER_PATCH` (the next read is a 404), `MOCK_PLANE_CHILDREN_FAIL_PAGE2`, `MOCK_PLANE_RELATION`, `MOCK_PLANE_DENY_VIEW`, `MOCK_PLANE_COND_VIEW`, `MOCK_PLANE_ECHO_URL` (an error `detail` with a URL query sentinel), `MOCK_PLANE_REREAD_401` (the post-write reread answers 401), `MOCK_PLANE_REDIRECT_PRIVATE` (a listed storage host, `uploads.plane.so`, answers a redirect to another listed host, `b.s3.amazonaws.com`, that resolves to `10.0.0.5`, so the address check, not the host list, refuses it), `MOCK_PLANE_HOLD` (blocks the first work item read until a gate file appears, for the stale-writer test).

## Live slices (`bun live/plane.live.ts --slice <n>`)

Each slice runs against a fresh `ttt-live-*` project in the boss's sandbox workspace (O5), deleted in `finally`.
Fixtures saved from live runs to be committed are written in strict form, never with the personal trusted list.

| Slice | Checks | Passes when |
|---|---|---|
| 1 Auth and init | `init … -y --json`; a bad key | Correct JSON with `signer`, and correct config. The bad key exits 5, writes nothing, and never appears in the output. |
| 2 Sync and cycle | A cycle active now, one starting in an hour; sync; end the active one; sync; start the next; sync | The first sync holds exactly the in-cycle tickets assigned to me. The second clears `current_cycle` into the history. The third records the next cycle. v1 `cycle_view=current` is logged for comparison, not as the oracle. |
| 3 Claim and status | Ticket A unassigned: claim (0), then claim from a second directory with the same identity (8: in progress, not assigned to me). Ticket B assigned to me and in progress: claim (0, re-claim, no PATCH). Then `status --set in-review` | Exit codes as listed. Plane shows each status. |
| 4 Handoff round-trip (P1) | A handoff that passes `readsBack`, with `<`, `&`, `"`, `'`, `:`, CJK text, an admissible `github.com` link, and two blockers; separately, `--next` with an inadmissible URL (refused, nothing posted) (the `[2]:` rejection stays a separate unit test, `scripts/handoff.test.ts:173`); then read raw `comment_html`, pickup, rerun, declare, rerun declare | The decoded fence bytes equal the written fence bytes, **and** `parseHandoffs` deep-equals the block. Pickup lists it. Neither rerun posts (comment count unchanged). `latestRisk` returns the risk. |
| 5 Create, edit, assign, cancel | Create with parent, priority, labels, estimate; edit `--blocks` and `--related`; assign; cancel a ticket of a second project from a cold cache | The values read back. The ticket is in the cycle. The relation is stored. Cancel lands in the second project's `cancelled`-group state. |
| 6 Rate limit (P4) | 70 assigned tickets; sync | Exit 0 with 70 tickets. The first-attempt count matches the formula. Retries and 429 waits are logged separately. No duplicates. |
| 7 Identity (P2) | Post a comment; read `/users/me` and the roster; then edit the comment as its author without changing the declaration block | `actor_id` equals the `/users/me` id, which equals a roster `member_id`, which maps to the configured email that is the block's `by`. After the edit, the same comment has `edited_at` and its unchanged block is no longer trusted. |
| 8 Completion modes and visibility (P7) | The sandbox token's user is a workspace owner or admin. A parent in project QA with two children and one child in a private project the owner or admin has not joined, created by a second member (`PLANE_LIVE_SECOND_KEY`). `upstream_strict` on child 1, child 2, then the private child. `strict_review` on another ticket. Then repeat one completion with the second member's key (role `member`). The audience-restricted child is mock-only: Plane Cloud returned HTTP 402 on `POST /audiences/` in the sandbox. The triage child is mock-only: Plane Cloud listed an intake row but returned 404 on its direct GET and PATCH, and 400 when creating a work item with a parent in triage. | `/permissions/me/` says `owner` or `admin`, and every active project's permissions list `workitem:view`. The owner or admin's listing includes the child in the unjoined private project (integration check of that part of P7). The parent stays until the last of them is finished, then moves to QA testing. `strict_review` lands in testing. Each read-back exits 0. A rerun of `done` on child 1 (Done) reports already done; the `member` run's fallback ticket gets the per-mode rerun result in §done (refused, exit 3). The `member` run leaves the parent unchanged with the visibility message and still completes the child. |
| 9 Files (P6) | An attachment, an image embedded in the description, one in a comment, an external image whose URL carries a query string, and a visible link whose query holds a synthetic sentinel | Every attachment `Location` and asset `asset_url` host Plane returned is in the built-in storage set (P6, F030); if not, stop: the list must change before merge. Files with correct bytes in `.ttt/output/`, and `localPath` set. The external image is listed without `localPath` and without its query. The image HTML is saved as a fixture without signatures. No signature value, and not the sentinel, appears in `cycle.toon`, output, or fixtures. No request carried the key off `api.plane.so` (transport log). |
| 10 Description search | The term in the title, the term only in the description, and no term | Exactly the first two are returned. |

## Anchor commands

- `bun test scripts/lib/adapters/plane`
- `bun test scripts/lib/done` (`linear-handler.test.ts` and `parent-issue.test.ts` pass unchanged, through the compatibility wrapper)
- `bun test scripts/plane-source.test.ts`
- `bun test scripts/capabilities.test.ts scripts/source-routing.test.ts scripts/machine-docs.test.ts scripts/public-exports.test.ts scripts/done-job.test.ts scripts/sync.test.ts scripts/declare.test.ts scripts/create.test.ts scripts/project-config.test.ts scripts/credential-output.test.ts`
- `bun run type`, `bun run lint`, `bun test`
- `node docs/state-models/run.mjs`. It regenerates configs and writes reports; no verdict may move, and the regenerated files go in the same change.
- `bunx tsc -p live`, then `bun live/plane.live.ts --slice <n>` for 1–10.
