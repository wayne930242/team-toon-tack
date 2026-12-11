Status: proposed
Approved at:
Approved from:

# Plane Cloud source: specification

Decisions and their basis are in [decision.md](decision.md). All of O1–O5 are confirmed.
"As on Linear" or "as today" means the existing code at the cited `path:line` stays the rule. This spec changes it only where it says so.

## Contract in one paragraph

With `source.type: plane`, ttt reads and writes the work items of one Plane Cloud workspace.
It uses REST v2 at `https://api.plane.so/api/v2/`, plus two v1 download routes, and authenticates with the personal access token in `PLANE_API_KEY`.
A Plane project is a ttt team, and a work item's identifier (`ENG-42`) is its ticket id.
Plane state groups give ttt's status types, the project's active cycle is ttt's current cycle, and members are matched by email.
Comments and descriptions are HTML at Plane. A codec keeps fenced `toon` blocks byte-exact, so handoffs, declarations, and pickup work as on Linear.
Completion modes, parent rules, full read-back, attachment and image download, and description search all work on Plane.

## Configuration

### Environment

| Name | Handling |
|---|---|
| `PLANE_API_KEY` | Read from the environment on **every request** (`bin/cli.ts` loads `.ttt/.env` into it first), as `TokenTransport` does (`scripts/lib/adapters/forge/token-transport.ts:52-57`). It is registered with `registerSecret`, never printed, and never written to `config.toon` or `local.toon`. Any response or error text that echoes it shows `[token hidden]` instead (`token-transport.ts:28`). It is sent only as `X-Api-Key`, and only to `api.plane.so` (download redirects to other origins drop it; `scripts/lib/files.ts:148-161`). If it is missing or empty, every Plane request exits 5 (`auth`) with `PLANE_API_KEY is empty: set it in the environment or .ttt/.env (ttt takes no key flag).` No flag takes the key. |

### `config.toon`

| Key | Value | Written by |
|---|---|---|
| `source.type` | `plane` | init |
| `source.plane.workspace` | The workspace slug (`acme` in `https://app.plane.so/acme/`). Required: without it, every command fails with `source.plane.workspace is not set in config.toon: run 'ttt init --source plane --workspace <slug>'.` (exit 1, as `githubRepoOf` does, `scripts/lib/adapters/registry.ts:154-170`). | init |
| `teams.<project identifier, lower-cased>` | `{ id: <project UUID>, name: <project name> }` for each project the list returns with `archived_at` null. The key is always the lower-cased identifier (`eng`), never the name. | init |
| `users.<key>` | `{ id: <Plane user UUID>, email, displayName }` for each workspace member with an email. The key comes from `buildUsersConfig` (display name, else email local part, lower-cased, non-alphanumerics → `_`). On a key collision the later member wins, as on Linear (`scripts/lib/config-builder.ts:60-80`). | init |
| `statuses.<state name>` | `{ name, type }` for the dev project's states, where `type` is from the status-type table below | init |
| `status_transitions` | From `getDefaultStatusTransitions` over the dev project's states sorted by `sequence` (`config-builder.ts:122-150`): `todo` = the first `unstarted` state; `in_progress` = the first `started` state; `done` = the first `completed` state; `testing` and `blocked` by keyword. Each falls back to its keyword and then its literal default, as on Linear. | init |
| `labels.<label slug>` | `{ id, name, color }` for the dev project's labels, keyed as `buildLabelsConfig` keys them (`config-builder.ts:82-95`) | init |
| `priorities`, `priority_order` | As on Linear: 0 none, 1 urgent, 2 high, 3 medium, 4 low | init |
| `current_cycle`, `cycle_history` | As on Linear: `{ id, name, start_date, end_date }` with dates as `YYYY-MM-DD` in the cycle's timezone; history capped at 10 | init, full sync |

Other keys under `source.plane` are ignored silently, like any key ttt does not read.
ttt has no host setting, so it never sends the key anywhere but `api.plane.so`.

### `local.toon`

| Key | Meaning on Plane |
|---|---|
| `current_user`, `team`, `labels`, `exclude_labels`, `status_source` | As on Linear and Trello |
| `completion_mode` | `simple`, `strict_review`, `upstream_strict`, `upstream_not_strict`, as on Linear |
| `dev_testing_status` | A state name in the dev project, as on Linear |
| `qa_pm_teams` | `[{ team: <config.teams key of another project>, testing_status: <state name in that project> }]`, as on Linear |

### Status types

There is one mapping, used everywhere ttt speaks of a type (`statuses`, claim's moved-on check, cancel, parent rules):

| Plane group | ttt type |
|---|---|
| `backlog` | `backlog` |
| `unstarted` | `unstarted` |
| `started` | `started` |
| `completed` | `completed` |
| `cancelled` | `canceled` |
| `triage` | `triage` |

The spelling `cancelled` appears only in requests ttt sends to Plane.

## Ticket ids

- A ticket id is `<PROJECT>-<n>`: the project identifier, which is letters and digits, then the work item's `sequence_id`. Input is trimmed and upper-cased.
- The registry entry's `singleIssueId` is `^[A-Z0-9]+-\d+$` (case-insensitive). `ttt sync <id>` takes a single ticket when that matches. Each source's regex is consulted only in a workspace of that source (`scripts/lib/adapters/registry.ts:91`), so this one cannot clash with another source's.
- Any identifier in the workspace resolves, including one from another project.
- A 404 from the lookup means not found (exit 7). Plane returns 404 for an identifier that is malformed, in another workspace, not visible to the key, archived, or deleted. A 200 whose `archived_at` is set is also treated as not found.
- `sourceId` is the work item UUID.

## Capabilities (`SourceCapabilities`)

The values are static: `capabilitiesOf` ignores the config and never throws (`scripts/source-routing.test.ts` calls it with `{teams:{},users:{}}`).

| Flag | Value | Reason |
|---|---|---|
| `cycles` | true | Sync, create, and show use the active cycle. |
| `parents` | true | `parent_id`. A parent may be in another project of the workspace. |
| `creatorFilter` | true | Every work item has `created_by_id`. ttt matches it against the workspace members on its own side, before the fetch cap (it pages on until it has `limit` matching rows). |
| `completionModes` | true | The completion modes and parent rules run through Plane's `CompletionPort` (§done). |
| `fullReadBack` | true | `done` reads the ticket back through the registry's `syncOne` and verifies its status, and `done --from-remote` reads it through `fetchOne` (§done). |
| `createNeedsCycleData` | false | `create` takes ids from `config.toon` and Plane; with no `--status` it leaves the state to Plane's default. |
| `appActor` | false | A PAT acts as a person. |
| `localBoard` | false | Plane is a remote source. |
| `handsOutUnassigned` | false | As on Linear: `claim next` takes only tickets assigned to the current user. |
| `claims` | true | Statuses are real states (O1). |
| `reviews` | true | Static, as on Linear. When `status_transitions.testing` and `dev_testing_status` are unset, `status --set in-review` behaves as on Linear (`scripts/status.ts:116-128,194-260`). |
| `cancels` | true | Cancel moves the ticket to a `canceled`-type state. |
| `priorities` | true | Plane `urgent/high/medium/low/none` ↔ 1/2/3/4/0. |
| `multiAssignee` | true | `assignee_ids` is a list. |
| `linearConfig` | false | `ttt config teams/filters/status` refuses, naming `ttt init` (`scripts/config.ts:66-75`). |
| `pullDescriptions` | false | Plane has no pull requests. |

The adapter's `supportsEstimate` is true. The registry entry has a `searchText`, so the doc comment at `registry.ts:104` ("Search titles and descriptions across configured teams") stays true.

## Text in comments and descriptions (codec)

### Write (`textToHtml`)

- **Fence.** A fence opener is a line whose first three characters are three backticks, at column 0. An indented fence or a `~~~` fence is not a fence; this matches `parseHandoffs` and `parseDeclaration`, which anchor on a line start with three backticks (`scripts/lib/handoff/block.ts:96-100`, `declaration.ts:55`). A fence runs through the next line that starts with three backticks. A fence with no closing line runs to the end of the body.
- **Fenced lines.** All lines of one fence, the opener and closing lines included, are joined with `\n` into one `<pre><code>…</code></pre>`. There is no trailing `\n` before `</code>`.
- **Other lines.** Each non-empty line outside a fence becomes `<p>…</p>`. Empty lines outside fences are not written.
- **Escaping.** In both cases, `&`, `<`, `>`, and `"` become `&amp;`, `&lt;`, `&gt;`, and `&quot;`. Other characters, `'` and non-ASCII included, are written as they are.

### Read (`htmlToText`)

- Inside a `<pre>` element: tags are dropped, `<br>` becomes `\n`, entities are decoded, and every other character is kept, whitespace and blank lines included. Nothing inside a `<pre>` collapses.
- Outside `<pre>`, each closing `p`, `div`, `li`, `h1`–`h6`, or `blockquote`, and each `<br>`, ends a line. Several boundaries in a row (for example `<li><p>a</p></li>`) end **one** line, so the decoded text has no blank lines outside fences. Other tags are dropped. `<img>` and `<image-component>` become a line `![image](<src>)` (§sync files).
- A `<pre>` block starts on a new line and is followed by a newline.
- Entities decoded: `&amp; &lt; &gt; &quot; &apos; &#39; &nbsp;` (`&nbsp;` becomes a space), and every numeric `&#N;` or `&#xH;`. Other named entities are kept as written.
- `\r\n` becomes `\n`, and leading and trailing whitespace of the whole text is trimmed. A description of `<p></p>` reads as empty.

### Guarantee and its limits

- For any body in which a fenced block starts at a line start, that block's lines read back byte for byte: `read(write(body))` contains each fence exactly as `body` had it. This covers `handoffBody(h)` for every `h` that passes `readsBack(h)`, `declarationBody(d)`, and either of those embedded in other comment text (`ttt comment --file`).
- Outside fences, `read(write(x))` keeps the lines in order but drops blank lines. That is accepted: no ttt parser depends on blank lines.
- Markdown syntax outside fences is posted literally (O3).
- Plane sanitizes stored HTML. The unit tests check the codec against stored-HTML variants. The CLI tests' fake API rewrites stored HTML the way a sanitizer might (below). Live slice 4 checks the guarantee against Plane itself.

## Behavior by command

**Exit codes**, unchanged from `scripts/lib/machine/index.ts:14-23,145-152`: 401/403 → 5, 404 → 7, 409 → 8, 429 after retries, 5xx, or a network error → 6, and any other 4xx (400, 402 `payment_required`) → 3.
A refusal's message includes Plane's problem+json `detail` and `code`, never the key.
**Success**: any 2xx answer to a write is success.

### `ttt init --source plane`

- **Flags**: `--workspace <slug>` (required with `-y`/`--json`; otherwise prompted), `-t/--team <identifier or project name>`, `-u/--user <email>`, `-l/--labels <names>`, `-f/--force`, `--json`, `-y`, and `--share-project`/`--no-share-project`.
- **Order**: every check runs before anything is written, so a failure writes nothing.
  1. **Key.** If it is missing and the session is interactive, ttt prompts with masked input and offers to write it to `.ttt/.env` through `writeDotEnv`, which merges into an existing file and keeps it private (`scripts/lib/env.ts:84-100`). Headless, a missing key exits 5.
  2. **Validate.** `GET /users/me/`; a 401 exits 5.
  3. **Projects.** List them; none exits 7.
  4. **Dev project.** `--team` matches the identifier or name, case-insensitive. Unknown exits 7 and lists the identifiers. Absent: headless takes the first project in list order, as Linear takes its first team (`scripts/lib/init/linear-prompts.ts:198-224`); interactive offers a list.
  5. **Members.** `?expand=member`. A member with no email is skipped, with one warning line naming them.
  6. **Current user.** `--user` is a member's email (case-insensitive); unknown exits 7. Without `--user`, it is the `/users/me` email; if that member was skipped or is absent, exit 7 with `pass --user <email>`. Interactive init offers a list, as Linear's does.
  7. **Dev project details.** States, labels, and current cycle. A project with `cycle_view` false gets no current cycle; init prints `No active cycle on this team.`
  8. **Status mapping.** As in the config table. Interactive init uses Linear's `selectStatusMappings` prompts, with the types mapped (`linear-prompts.ts:377-434`).
  9. **Completion.** `dev_testing_status`, `qa_pm_teams`, and `completion_mode` as on Linear (`linear-prompts.ts:226-375`). Headless: `dev_testing_status` = the keyword default, `qa_pm_teams` = none, `completion_mode` = `simple`. Interactive: the QA/PM prompt lists the other projects and reads the selected ones' states.
  10. **Label filter and status source**, as on Linear.
- **`--json` output**: `{"source":"plane","workspace":"<slug>","project":{"id","identifier","name"},"user":"<email>","cycle":null|{"id","name","start_date","end_date"}}`. `user` is the email string, as `user` is the login string on GitHub and GitLab.

### `ttt sync [<id>] [--update] [--all]`

These are the phases of the adapter sync (`scripts/lib/sync/adapter.ts:86-330`), with these Plane parts:

- **Auth.** Every sync begins with `GET /users/me/` (`adapter.ts:99-110`).
- **Current cycle (full sync only).** ttt lists the dev project's cycles.
  - A cycle is **active** when today, in the cycle's `timezone`, falls between the calendar day of `start_date` and the calendar day of `end_date`, both inclusive (Plane shows cycles as day ranges).
  - When several are active, ttt takes the latest `start_date`, then the earliest `end_date`, then the smallest `id`. A cycle without both dates is never active.
  - The chosen cycle is recorded by the shared `recordCurrentCycle` with Linear's rules and messages (`scripts/lib/sync/linear.ts:76-124`): `Cycle changed: A → B`, `Current cycle: <name>`, and with no active cycle, `No active cycle on this team — syncing without cycle filter.` (`linear.ts:82`; the shared string is kept).
  - A single-ticket sync does not read cycles; it keeps `current_cycle` as recorded.
- **Fetch filter.**
  - Scope: the dev project, plus the current cycle when there is one.
  - States named in the synced statuses: `getSyncStatuses`, matched by exact state name in the dev project. `--all` widens the states only; the assignee scope stays.
  - Assignees: any of the current users' member ids. With no current user, all users (`getUserIdentities`, `scripts/utils.ts:376-401`).
  - Labels: include and exclude as today. A filter name that matches no state or label in the project yields no work items, never an unfiltered list.
  - At most `MAX_FETCHED_ISSUES` (500), with the existing "stopped at" warning (`adapter.ts:43-51`).
- **Per work item.**
  - Fields: title, the decoded description, state name, assignee emails, priority, label names, parent identifier, and URL `https://app.plane.so/<slug>/browse/<identifier>/`.
  - Comments, oldest first, all pages (200 per page): body decoded, `user` = the expanded actor's `display_name` (absent when Plane has no actor), `authorId` = `actor_id`. A comment with `hidden_at` set is left out.
  - Attachments and embedded images are downloaded (§Files).
- **`--update`.** As today (`scripts/lib/sync/push.ts:150-190`): each waiting ticket is read, a ticket closed at the source is skipped, and the rest get the status write. An `in_progress` push is that same status write. It has no claim read-first refusal and no read-back, as on Linear.
- **Single ticket.** An id Plane does not have exits 7 and changes nothing. A failed lookup exits by its class and changes nothing.

### Files: attachments and embedded images

- **Attachments.** Per synced work item, ttt lists `GET …/work-items/{i}/attachments/?is_uploaded=true` (all pages). Each one is downloaded with v1 `GET /api/v1/workspaces/{slug}/projects/{p}/work-items/{i}/attachments/{id}/` and `X-Api-Key`. Plane answers with a redirect to a presigned storage URL; ttt follows it with the existing downloader, which drops the key when the redirect leaves the origin (`scripts/lib/files.ts:148-161`).
- **Embedded images.** ttt finds `<img src>` and `<image-component src>` in the description and comments, before decoding them, and resolves each by its form:
  - **Absolute `https` URL off `plane.so`**: fetched without the key.
  - **UUID** (an asset id): v1 `GET /api/v1/workspaces/{slug}/assets/{id}/` returns a presigned `asset_url`, which ttt fetches.
  - **Relative path, or a URL on `plane.so`**: resolved against `https://api.plane.so` and fetched with the key, following redirects.
  - Anything else is listed, not downloaded.
- **Where files land.** In `.ttt/output/` (`scripts/lib/paths.ts:93`), named `<ticket id>_<attachment id>.<ext>` by the existing downloader (`files.ts:166-172`). Embedded images get ids `embedded_<n>`, from `downloadEmbeddedImages` (`scripts/lib/sync/images.ts:9-48`). Each lands in the ticket's `attachments` with `localPath`, as on Linear (`scripts/lib/sync/linear-details.ts:88-125`). A ticket's old files are cleared before each sync of it (`clearIssueImages`).
- **Failure.** A download that fails prints `Failed to download file: <status>` and leaves `localPath` unset, as today (`files.ts:163-166`). The sync does not fail.

### `ttt show [<id>] [--remote] [--any-cycle] [--query <text>]`

- `show <id>` and `pickup <id>` read through the identifier route, with comments.
- `--remote` lists with the sync filter. `--any-cycle` drops the cycle scope, and a backlog status drops it too, as on Linear (`scripts/show.ts:110-112,257`).
- **`--query <text>`** (description search):
  - ttt pages `GET /api/v2/workspaces/{slug}/work-items/?project_id__in=<every config.teams id>&fields=id,identifier,name,description_html,state_id,assignee_ids,label_ids,priority,parent_id,created_by_id,project_id&expand=state,assignees,labels,parent&order_by=-updated_at&per_page=200`.
  - On Plane's side it filters by assignee (`assignee_id__in`, or `assignee_id__isnull=true` for unassigned) and by priority.
  - On ttt's side it applies: the status filter as a case-insensitive substring of the state name, the label filter as a substring of any label name (both as Linear's `containsIgnoreCase`, `scripts/lib/adapters/linear-text-search.ts:64-80`), the creator filter, an assignee `match` substring, and the term.
  - The term matches when it is a case-insensitive substring of the title or of the decoded description. Comments are not searched, as Linear passes `includeComments: false`.
  - **Limits**: ttt scans at most 2,000 work items, the most recently updated first. When more remain, it warns `Searched the 2000 most recently updated work items; narrow with --status, --label, --user or --priority.` It returns at most 500 matches (`MAX_FETCHED_ISSUES`). Matching is plain substring, not Linear's ranked full-text search: no stemming or tokenizing, and the order is by update time, not relevance.
  - **Cost**: 1 members request plus at most 10 list pages.

### `ttt claim [<id>|next]` and `ttt status --set` (O1)

- **Read first.** The claim reads the ticket at Plane first (`scripts/claim/source.ts:136-200`). It is refused as moved on (exit 8) when either holds:
  - its state's type is `started`, `completed`, or `canceled`; or
  - it is **mapped past todo**: `mapRemoteToLocalStatus` of its state name is not `pending`. That means its state is `status_transitions.done`, `in_progress`, a review status (`testing`, `dev_testing_status`, or a `qa_pm_teams` testing status), or `blocked` (`scripts/lib/status-helpers.ts:57-75`).
  - A `backlog`- or `unstarted`-type state with none of those names is claimable.
- **Re-claim.** A ticket already in progress at the source is a re-claim, with nothing written, when any of its assignees' emails is a current user's identity. Otherwise the claim is refused with exit 8 (`scripts/claim.ts:141-167`). In progress here means the state is `in_progress`, or any `started`-type state (`scripts/claim/resolve.ts:97-105`).
- **Write.** One `PATCH` of `state_id` to `status_transitions.in_progress`, then a read-back of up to 3 tries, waiting 300 ms × attempt between them (`scripts/claim/source.ts:73-93`). If the read shows another state, the ticket is not claimed (`the source shows <state> after the write`), exit 3, and `cycle.toon` is unchanged.
- **No assignee.** The claim writes no assignee. Two machines that both read a pending ticket before either writes can both succeed: Linear's documented window.
- **`status --set`.** It takes every value it takes today, and resolves, writes, reads back, and refuses as on Linear (`scripts/status.ts:114-260`).

### `ttt comment <id> <text>` / `--file`

Posts one comment with `comment_html = textToHtml(body)`. `access` is left at Plane's default (`INTERNAL`).

### `ttt handoff`, `ttt declare`, `ttt pickup`

- These behave as specified for every source. The trust rule is the existing shared one, `commentAuthor` plus `signedBy` (`scripts/lib/handoff/author.ts:20-29`, `block.ts:122-157`), and Plane only supplies `authorId = actor_id`.
- Dedupe compares ticket, head, next step, and risk (`block.ts:165-172`).
- `handoff --release` refuses with `this source has no claim to release.` (exit 3, `scripts/handoff.ts:251-253`).

### `ttt create`

- Flags as today. The order follows `scripts/create.ts:376-412`, and every check runs before the create:
  - **Assignee**: a configured user, written as `assignee_ids: [id]`.
  - **Status**: `--status` resolved by name; without it, no `state_id` is sent, so Plane uses the project's default state.
  - **Labels**: resolved from config, then from Plane's labels; an unknown name exits 3 and lists the available labels (`create.ts:200-221`).
  - **Parent**: `--parent` is looked up first (`resolveParentSourceId`); not found exits 7.
  - **Current cycle**: read live (`adapter.getCurrentCycle`), one cycles request.
- **Requests**: `POST` the work item, with `estimate` as Plane's point value. Plane refuses an estimate the project lacks with 400 (exit 3) and creates nothing. Then, when a cycle is current, `POST …/cycles/{c}/work-items/ {add:[id]}`.
- **Partial write**: if the cycle add fails, including a 404 for a cycle archived meanwhile, the existing partial-write path reports the ticket as created with its identifier and exits with the failure's code (`create.ts:412-421`, `created: true`).

### `ttt edit <id>`

- Fields as today: `--title`, `--description` (through the codec), `--priority`, `--estimate`, and `--label`.
  `--label` replaces the labels with the names found in `config.toon` and warns about and skips the rest, as today (`scripts/edit.ts:239-259`).
  Unlike `create`, it does not look labels up at Plane.
- The field `PATCH` comes first, then the relations in argument order. Each relation looks up the other ticket (not found exits 7). The first failure exits with its code, and writes already made stay. This is the existing flow (`scripts/edit.ts:122-151,354-368`).
- `--blocks` and `--blocked-by` create a Plane dependency (`blocking` / `blocked_by`).
- `--related` creates a relation under the active definition whose `outward` label equals `relates to`, case-insensitive. When there is none, that relation fails with exit 3 after the field `PATCH`.

### `ttt assign <id> <user>`

Sets the assignees to exactly that user (`assignee_ids: [id]`), as GitHub does (`scripts/lib/adapters/github-writes.ts:306-310`).

### `ttt cancel <id>`

Moves the ticket to the dev project's lowest-`sequence` state of type `canceled`. With no such state, it exits 3 with `no canceled-type state in project <IDENT>`. ttt never archives or deletes.

### `ttt done <id>`

- **Modes.** The completion modes run as on Linear (`scripts/lib/done/linear-handler.ts:39-282`), with every Linear call replaced by Plane's `CompletionPort`:
  - `simple`: Done, then the parent to Done once it has no unfinished children.
  - `strict_review`: `dev_testing_status` or `testing`, falling back to Done. The parent goes to its QA/PM project's testing status when that project is in `qa_pm_teams`.
  - `upstream_strict` and `upstream_not_strict`: Done, then the parent to testing, with the strict fallback.
  - With no `completion_mode`, the default is `upstream_strict` if `qa_pm_teams` is set, else `simple`.
- **Parent rules.** As on Linear (`scripts/lib/done/parent-issue.ts`):
  - The parent is read by identifier. Its project must be a `config.teams` entry, and for testing also a `qa_pm_teams` entry.
  - Its children come from the workspace list `?parent_id=<parent uuid>&expand=state`, all pages, in any project.
  - A child is finished when its type is `completed` or `canceled`, or, for testing, when it sits in a hand-off status (`listUnfinishedSiblings`, `parent-issue.ts:20-40`).
  - Unfinished children leave the parent unchanged and print `Plane: Parent <id> unchanged (unfinished sub-issues: …)`.
  - A parent update that fails never fails the ticket's own completion.
- **Log lines.** They use the source name: `Plane: ENG-42 → Done`. Linear's stay `Linear: …`.
- **Comment.** The completion comment is posted after the move. If it fails, the state stays, and ttt exits 3 with the existing "completion comment is missing … rerun" message (`scripts/lib/done/comment.ts:65-76`).
- **Full read-back.**
  - After a remote completion, ttt rereads the ticket through `syncOne`, waiting out read-after-write lag (`syncUntilStatus`). A different status exits 8 with `Remote status verification failed for <id>: expected <s>, got <t>. … check the issue in Plane.` The source name replaces the hard-coded "Linear" (`scripts/done-job.ts:303-329`).
  - `done --from-remote` reads the ticket through `fetchOne`.
- With `status_source: local`, ttt writes nothing to Plane until `sync --update`.

### `ttt capabilities`

`sources` ends with `plane`. The workspace block shows `source: plane`, `name: Plane`, the capabilities above, and `project` set to the dev project's identifier.

## Rate limiting and retries

- **429.** ttt waits `Retry-After`, read as delta-seconds or an HTTP date (default 1 s, at most 60 s), and retries the same request up to 3 times, for any method. After that it exits 6 with `Plane rate limit: still throttled after 3 retries`.
- **5xx and network errors.** GETs only, up to 4 retries with backoff 2^n × 500 ms (at most 8 s), as `withRetry` does (`scripts/lib/retry.ts:39-60`). The 429 and 5xx budgets are counted separately. Writes never retry on 5xx or network errors.
- **Request counts** (an upper bound the CLI test asserts from the fake API's request log). N = work items synced, F = files downloaded, P = configured projects.

| Command | API requests |
|---|---|
| full `sync` | 1 auth + 1 cycles + 1 states + 1 members + ⌈N/200⌉ list pages + N comments + N attachment lists + F downloads (each attachment's v1 redirect, or each asset lookup; storage fetches do not count) (+1 labels with a label filter, +1 states with `--update`) |
| single `sync <id>` | 1 auth + 1 lookup + 1 comments + 1 attachment list + F |
| `claim <id>` | 1 states + 1 read + 1 PATCH + 1–3 read-backs |
| `done` (simple, with parent) | 1 states + 1 PATCH + 1 parent read + 1 parent states + 1 children page + 1 parent PATCH + 1 comment read + 1 POST + 1 single sync |
| `show --query` | 1 members + ≤ 10 pages |

  For example, a sync of 50 tickets with 10 files is about 115 requests. At 60 per minute that takes about 2 minutes, with the 429 waits shown in the output.

## Edge cases

- **Archived or deleted ticket**: not found (7). A cached ticket whose item was archived drops out at the next sync.
- **Ticket moved to another project**: its identifier changes, so the old one is not found. The next full sync picks the ticket up under its new id if it still matches the filter.
- **State renamed in Plane**: claim, status, and done refuse with `the source has no status "<name>" (it has …)` (`scripts/lib/source-status.ts:44-51`). Rerunning init fixes it.
- **Comment edited in Plane's editor**: if the edit breaks a block, that block is skipped, never misread.
- **Hidden comment**: never read.
- **Feature off on the plan (402)**: exit 3, with Plane's `detail`.
- **Parent in a project missing from `config.teams`**: the parent is left unchanged, as on Linear.
- **Key revoked mid-run**: the next request exits 5. Writes already made stay.

## Non-goals

- `ttt migrate --to plane`, self-hosted Plane or any base URL, and OAuth apps or bot tokens.
- `ttt config teams|filters|status` and `ttt label` on Plane, and `handoff --release`.
- Rendering Markdown as rich text in Plane.
- Searching comments, and ranked full-text search, in `show --query`.
- Uploading attachments.
- Plane modules, epics, work item types, custom properties, intake, and pages.

## Fake Plane API for CLI tests

`scripts/test-support/plane-mock.ts` is preloaded with `bun --preload` through `runCli`'s `workspace.preload` (`scripts/test-support/linear-workspace.ts:140-160`), and wraps `fetch`.
It logs every request as one JSON line, `{method, path, query, body}`, and keeps state in a JSON file named by `MOCK_PLANE_STATE`.

| Route | Answers with |
|---|---|
| `GET /api/v2/users/me/` | The configured `me`, or 401 for a key other than `test-key` |
| `GET /api/v2/workspaces/{w}/projects/` | Projects |
| `GET /api/v2/workspaces/{w}/members/?expand=member` | Members (one without an email, to test skipping) |
| `GET /api/v2/workspaces/{w}/projects/{p}/states/` | States with groups and sequence |
| `GET /api/v2/workspaces/{w}/projects/{p}/labels/` | Labels |
| `GET /api/v2/workspaces/{w}/projects/{p}/cycles/` | Cycles with dates and timezone |
| `GET /api/v2/workspaces/{w}/projects/{p}/work-items/` | Filtered by `state_id__in`, `assignee_id__in`, `label_id__in`, `cycle_id`; offset pages |
| `GET /api/v2/workspaces/{w}/work-items/` | Filtered by `project_id__in`, `parent_id`, `assignee_id__in`, `assignee_id__isnull`, `priority`; offset pages |
| `GET /api/v2/workspaces/{w}/work-items/{identifier}/` | One item, or 404 for unknown or archived |
| `GET /api/v2/workspaces/{w}/projects/{p}/work-items/{i}/` | One item |
| `POST /api/v2/workspaces/{w}/projects/{p}/work-items/` | Creates; assigns the next `sequence_id` |
| `PATCH /api/v2/workspaces/{w}/projects/{p}/work-items/{i}/` | Updates `state_id`, `assignee_ids`, `label_ids`, `parent_id`, `priority`, `name`, `description_html`, `estimate` |
| `GET /api/v2/workspaces/{w}/projects/{p}/work-items/{i}/comments/?expand=actor` | Comments, paged |
| `POST /api/v2/workspaces/{w}/projects/{p}/work-items/{i}/comments/` | Stores `comment_html` after the sanitizer rewrite: `\n` inside `<pre>` → `<br>`, `'` → `&#39;` |
| `POST /api/v2/workspaces/{w}/projects/{p}/cycles/{c}/work-items/` | `{added:[…]}` |
| `GET /api/v2/workspaces/{w}/projects/{p}/work-items/{i}/attachments/` | Attachments |
| `GET /api/v1/workspaces/{w}/projects/{p}/work-items/{i}/attachments/{id}/` | 302 to `https://storage.test/<id>` (another origin) |
| `GET /api/v1/workspaces/{w}/assets/{id}/` | `{asset_url: "https://storage.test/<id>"}` |
| `GET https://storage.test/<id>` | File bytes; fails if `X-Api-Key` is present |
| `POST /api/v2/workspaces/{w}/projects/{p}/work-items/{i}/dependencies/` | Dependencies map |
| `GET /api/v2/workspaces/{w}/work-item-relation-definitions/` | The definitions, including `relates to` |
| `POST /api/v2/workspaces/{w}/projects/{p}/work-items/{i}/relations/` | Relations map |

Failure switches, each a comma-separated list of identifiers:

- `MOCK_PLANE_FAIL_PATCH`: answers the PATCH with a 500.
- `MOCK_PLANE_LOSE_PATCH`: answers 200 and changes nothing.
- `MOCK_PLANE_429_ONCE`: answers the first request with a 429 and `Retry-After: 1`.
- `MOCK_PLANE_FAIL_COMMENT`: answers the comment POST with a 500.
- `MOCK_PLANE_FAIL_CYCLE_ADD`: answers the cycle add with a 404.
- `MOCK_PLANE_ECHO_KEY=1`: answers every request with a 502 whose body echoes the key.

## Live slices (`bun live/plane.live.ts --slice <n>`)

Each slice runs real `ttt` in a temp workspace against a fresh `ttt-live-*` project in the boss's sandbox workspace (O5). The project is deleted in a `finally`.

| Slice | Checks | Passes when |
|---|---|---|
| 1 Auth and init | `init --source plane --workspace … --team TL… -y --json`, then with a bad key | The JSON has the documented shape with the right project and user, and `config.toon` has the teams, users, statuses, and cycle. The bad key exits 5, writes nothing, and its output does not contain the key. |
| 2 Sync and cycle | Seeds items in and out of an active cycle, assigned and unassigned. Runs `sync`, then moves the cycle and syncs again. | `cycle.toon` holds exactly the in-cycle items assigned to me. `config.current_cycle` equals what v1 `cycles/?cycle_view=current` reports. The second sync moves the old cycle into `cycle_history` and prints `Cycle changed`. |
| 3 Claim and status | Claims, then claims again from a second temp workspace, then `status --set in-review` and `status --set todo` | The first claim exits 0, and Plane shows In Progress. The second exits 8. Each status set shows at Plane. |
| 4 Handoff round-trip (P1) | A handoff whose values contain `<`, `&`, `"`, `'`, `:`, `[2]:`, CJK text, and two blockers; reads the raw `comment_html` and saves it as a fixture; runs pickup; reruns the handoff; then `declare` | `parseHandoffs(htmlToText(stored))` deep-equals the block. Pickup lists it. The rerun leaves the comment count unchanged. `latestRisk` returns the declared risk. |
| 5 Create, edit, assign, cancel | Create with parent, priority, labels, and estimate; edit with `--blocks` and `--related`; assign; cancel | Each value reads back over the API. The item is in the current cycle. Cancel lands in a `cancelled`-group state. |
| 6 Rate limit (P4) | Seeds 70 assigned items, then `sync` | It exits 0 with 70 tickets. The request count is at most the bound in §Rate limiting. Any 429 waits are logged, and no duplicate comments or items appear. |
| 7 Identity (P2) | Posts a comment, reads `/users/me` and the roster, and opens the browse URL | The comment's `actor_id` equals `/users/me` `id`. Every member the key can see has an email, or is reported as skipped. The browse URL answers 200 or a login redirect. |
| 8 Completion modes | A parent in a QA project with two children. `done` on child 1 in `upstream_strict`, then on child 2; also `strict_review` on a third item | After child 1 the parent is unchanged, and the "unfinished sub-issues" line names child 2. After child 2 the parent is in the QA testing state. `strict_review` lands in the testing state. Each done's read-back exits 0. |
| 9 Files (P6) | Uploads an attachment and an image embedded in the description through the API or the UI, then `sync` | Both files exist in `.ttt/output/` with the right bytes, and `cycle.toon` has `localPath` for each. The stored `<img>`/`<image-component>` HTML is saved as a fixture. |
| 10 Description search | Three items: the term in the title, the term only in the description, and no term | `show --query <term>` returns exactly the first two. |

## Anchor commands

Each must pass on the implementation branch head before acceptance:

- `bun test scripts/lib/adapters/plane` (codec, transport, adapter, files resolver, search filter)
- `bun test scripts/lib/done` (the mode logic through both ports; Linear's existing tests unchanged)
- `bun test scripts/plane-source.test.ts` (CLI end to end against the fake API, including the request-count bounds)
- `bun test scripts/capabilities.test.ts scripts/source-routing.test.ts scripts/machine-docs.test.ts scripts/public-exports.test.ts scripts/done-job.test.ts scripts/sync.test.ts`
- `bun run type`, `bun run lint`, `bun test`
- `node docs/state-models/run.mjs` (no verdict may move)
- `bunx tsc -p live`, then `bun live/plane.live.ts --slice <n>` for n = 1…10 in the sandbox workspace. Slices 4, 7, and 9 settle P1, P2, and P6.
