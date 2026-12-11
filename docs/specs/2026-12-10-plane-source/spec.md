Status: proposed
Approved at:
Approved from:

# Plane Cloud source: specification

Decisions and their basis: [decision.md](decision.md). Rows O1–O5 there are open. Where this spec depends on one, it states the recommended answer and marks it **(O<n>)**.

## Contract in one paragraph

With `source.type: plane`, ttt reads and writes the work items of one Plane Cloud workspace through REST v2 at `https://api.plane.so/api/v2/`, authenticating with the personal access token in `PLANE_API_KEY`.
A Plane project is a ttt team, and a work item's identifier (`ENG-42`) is its ticket id.
Plane state groups give ttt's status types, the project's active cycle is ttt's current cycle, and ttt matches members by email.
Comments are stored as HTML. ttt writes and reads them through a codec that keeps fenced `toon` blocks byte-exact, so handoffs, declarations, and pickup work as on Linear.

## Configuration

### Environment

| Name | Where | Handling |
|---|---|---|
| `PLANE_API_KEY` | The environment, or `.ttt/.env` (loaded by `bin/cli.ts`) | Read at each request and registered with `registerSecret`. It is never printed or written to `config.toon`/`local.toon`, and any response text that echoes it has it replaced with `[token hidden]`. When it is missing or empty, every Plane command exits 5 (`auth`) and names the variable. There is no flag that takes the key **(O4)**. |

### `config.toon`

| Key | Value | Written by |
|---|---|---|
| `source.type` | `plane` | init |
| `source.plane.workspace` | The workspace slug (`acme` in `https://app.plane.so/acme/`) | init `--workspace` |
| `teams.<identifier lower-cased>` | `{ id: <project UUID>, name: <project name> }`, one per project the PAT can read | init |
| `users.<display-name slug>` | `{ id: <Plane user UUID>, email, displayName }`, one per workspace member | init |
| `statuses.<state name>` | `{ name, type }`, where `type` is the state's group in ttt's words (`backlog`, `unstarted`, `started`, `completed`, `canceled`, `triage`), for the dev project | init |
| `status_transitions` | `todo` (names), `in_progress`, `done`, optional `testing` and `blocked`: state names of the dev project | init |
| `labels.<name>` | `{ id, name, color }` for the dev project's labels | init |
| `priorities`, `priority_order` | As on Linear: 0 none, 1 urgent, 2 high, 3 medium, 4 low | init |
| `current_cycle`, `cycle_history` | As on Linear: `{ id, name, start_date, end_date }`, with the history capped at 10 | init, sync |

There is no host or base-URL key. A `source.plane.host` (or similar) in `config.toon` is ignored. ttt never sends the key anywhere except `api.plane.so`.

### `local.toon`

These keys are the same as on Trello: `current_user` (user key or keys), `team` (dev project key), `labels`, `exclude_labels`, `status_source`.
`completion_mode`, `qa_pm_teams`, and `dev_testing_status` are not written and have no effect **(O2)**.

## Ticket ids

- A ticket id is `<PROJECT>-<n>`, where `<PROJECT>` is the project's identifier (letters and digits) and `<n>` its `sequence_id`. Input is trimmed and upper-cased (`eng-42` → `ENG-42`). `ttt sync <id>` takes a single ticket when the input matches `^[A-Z0-9]+-\d+$` (case-insensitive).
- ttt resolves any identifier in the workspace, including one from a project other than the dev project. An identifier Plane does not resolve (malformed, another workspace, no access, archived, deleted) is "not found": exit 7.
- `sourceId` is the work item UUID.

## Capabilities (`SourceCapabilities`)

The values are static and do not depend on config, so `capabilitiesOf({teams:{},users:{}})` does not throw.

| Flag | Value | Reason |
|---|---|---|
| `cycles` | true | Plane projects have cycles. Sync, create, and show use the active one. |
| `parents` | true | `parent_id`. A parent may be in another project of the workspace. |
| `creatorFilter` | true | `created_by_id` is on every work item. ttt matches it against the workspace members (filtered on ttt's side; v2 lists have no creator filter). |
| `completionModes` | false | The completion-mode handler is the Linear SDK's. `done` uses the adapter handler **(O2)**. |
| `fullReadBack` | false | `done` reads back through the adapter, as on Trello. |
| `createNeedsCycleData` | false | `create` takes ids from `config.toon`/Plane, not from `cycle.toon`. |
| `appActor` | false | A PAT acts as a person. OAuth bot tokens are out of scope. |
| `localBoard` | false | Plane is remote. |
| `handsOutUnassigned` | false | Same as Linear: `claim next` takes only items assigned to the current user. |
| `claims` | true | Statuses are real states. A claim moves the item to the `in_progress` state **(O1)**. |
| `reviews` | true | `status --set in-review` and `order review` move to `status_transitions.testing`. When that is unset, the command refuses as on Linear. |
| `cancels` | true | A cancel moves to a state in the `cancelled` group. |
| `priorities` | true | Plane priority `urgent/high/medium/low/none` ↔ 1/2/3/4/0. |
| `multiAssignee` | true | `assignee_ids` is a list. |
| `linearConfig` | false | `ttt config teams/filters/status` is Linear's. It refuses, naming `ttt init`. |
| `pullDescriptions` | false | Plane has no pull requests. |

The adapter's `supportsEstimate` is true (Plane estimate points). Plane refuses an estimate the project's estimate system does not have (400), and ttt reports that as a refusal (exit 3).

## Text in comments and descriptions

Plane stores comments as `comment_html` and descriptions as `description_html`. ttt converts both ways **(O3)**:

- **Write**: each fenced block (a line starting with three backticks, through the closing fence line) becomes one `<pre><code>` element holding those lines verbatim, fence lines included, with `&`, `<`, `>`, and `"` escaped. Each other non-empty line becomes one `<p>` with the same escaping. Empty lines separate paragraphs and are not written.
- **Read**: the content of each `<pre>` element is restored byte for byte (tags inside it removed, entities decoded, `<br>` read as a newline). Any `<p>`, `<br>`, `<li>`, `<h1>`–`<h6>`, `<div>`, or `<blockquote>` boundary becomes a newline. Other tags are dropped and entities decoded. Runs of blank lines collapse to one. A description Plane reports as `<p></p>` reads as empty.
- **Guarantee**: for every body `handoffBody(h)` that passes `readsBack(h)`, `parseHandoffs(read(write(body)))` decodes to `h` again. The same holds for `declarationBody(d)` with `parseDeclaration`. The live check confirms the guarantee holds after Plane's sanitizer has rewritten the stored HTML.
- Markdown syntax outside fences (`**bold**`, `[a](b)`, `- item`) is posted literally, not rendered.

## Behavior by command

Unless stated otherwise, failures map to exit codes as everywhere in ttt: 401/403 → 5 `auth`, 404 → 7 `not_found`, 409 → 8 `conflict`, 429 (after retries), 5xx, and network errors → 6 `network`, and any other 4xx (including 400 and 402 `payment_required`) → 3 `refused`.
A refusal's message carries Plane's problem+json `detail` and `code`, never the key.

### `ttt init --source plane`

- Flags: `--workspace <slug>` (required with `-y`/`--json`), `-t/--team <identifier or name>` (dev project), `-u/--user <email>`, `-l/--labels <names>`, `-f/--force`, `--json`, `-y`. The `--share-project` flags work as on other sources.
- Validates the key with `GET /api/v2/users/me/`. A 401 exits 5 and writes nothing.
- Lists the workspace's projects and members (`?expand=member`) and the dev project's states, labels, and active cycle, then writes the keys in the Configuration tables.
- Status mapping without prompts: `todo` = every `unstarted`-group state, `in_progress` = the lowest-`sequence` `started` state, `done` = the lowest-`sequence` `completed` state, and `testing` = a `started` state whose name matches `/review|testing|qa/i` when there is one. `blocked` stays unset. Interactive init offers the same choices as Linear's status prompts, pre-selected with these defaults.
- `--user` must be a workspace member's email. Without it, it defaults to the `/users/me` email. A user who is not a member exits 7.
- An unknown `--team` exits 7 and lists the project identifiers.
- A project whose `cycle_view` is off has no current cycle. Init writes none and says so.
- `--json` prints `{"source":"plane","workspace","project":{"id","identifier","name"},"user","cycle"}` (`cycle` is `null` or `{"id","name","start_date","end_date"}`).
- Interactive init with no `PLANE_API_KEY` prompts for it with masked input and offers to write it to `.ttt/.env` **(O4)**.

### `ttt sync [<id>] [--update] [--all]`

- Runs the adapter sync's phases (push with `--update`, fetch, keep local work, convert, merge, save), with Plane's current cycle in place of the board or repo.
- **Cycle**: before fetching, ttt reads the dev project's cycles and takes as current the one whose `start_date ≤ now < end_date` (taking the cycle's `timezone` into account). It records that cycle in `config.toon` as Linear does: a changed cycle moves the old one to `cycle_history` (at most 10) and prints `Cycle changed: A → B`. With no active cycle it prints `No active cycle on this project — syncing without cycle filter.` and fetches without a cycle scope.
- **Fetch filter**: dev project, the current cycle (if any), states named in the synced statuses (all states with `--all`), assigned to the current users' member ids, with label filters as on other sources. Up to `MAX_FETCHED_ISSUES`, with the same "stopped at" warning.
- **Per work item**: title, description (decoded), state name, assignees (emails), priority, labels (names), parent identifier, URL `https://app.plane.so/<slug>/browse/<identifier>/`, and every comment oldest first (body decoded, `user` = actor display name, `authorId` = `actor_id`). Hidden comments (`hidden_at` set) are left out.
- `--update` pushes local statuses with the status write. A push to `in_progress` is a status write too **(O1)**.
- A single-ticket sync of an id Plane lacks exits 7 and changes nothing. A failed lookup exits by its class and changes nothing.
- Attachments and embedded images are not downloaded **(O2)**.

### `ttt show [<id>] [--remote] [--any-cycle] [--query <text>]`

- `show <id>` and `pickup <id>` read through the identifier route, with comments.
- `--remote` lists through the same filter as sync. `--any-cycle` drops the cycle scope. A backlog status drops it too, as on Linear.
- `--query <text>` searches work item **titles** in every configured project (v2 `?search=` matches names only), with the assignee, creator, status, label, and priority filters applied. Descriptions are not searched **(O2)**.

### `ttt claim [<id>|next]` and `ttt status --set`

**(O1, recommended answer)**:

- The claim reads the item at Plane first. One already in a `started`, `completed`, or `canceled` type, or mapped past todo, is refused with exit 8, unless it is in progress and assigned to the current user. That case is a re-claim and writes nothing.
- It moves the item to `status_transitions.in_progress` with one `PATCH` of `state_id`, then reads it back (up to 3 tries). It succeeds only if the read shows that state. Otherwise it prints `the source shows <state> after the write` and leaves `cycle.toon` unchanged.
- No assignee is written. Two machines that both read a todo item before either writes can both succeed. This is Linear's documented window, which the read-first check narrows and cannot close.
- `status --set <todo|in-progress|in-review|done|blocked>` moves to the mapped state with the same write and read-back. An unmapped target refuses before any request.

### `ttt comment <id> <text>` / `--file`

Posts one comment through the codec, with `access` left at Plane's default (`INTERNAL`). It exits 0 only on Plane's 201.

### `ttt handoff`, `ttt declare`, `ttt pickup`

- These behave as specified for every source (`README.md` handoff section). The body goes through the codec.
- A block counts only when its comment's `actor_id` is a configured user whose email equals the block's `by` (case-insensitive). Blocks from anyone else are ignored for listing and dedupe.
- Dedupe: rerunning a handoff with the same ticket, head, next step, and risk posts nothing.
- `handoff --release` refuses with `this source has no claim to release.` (exit 3), as on Linear **(O1)**.

### `ttt create`

- Flags as today: `-t`, `-d`, `-a <user>` (a configured user, written as `assignee_ids:[id]`), `-p`, `-l`, `--status`, `--parent <id>`, `--estimate <value>`.
- It creates the item in the dev project in the named state, or in the project's default state when none is named.
- When `config.toon` has a `current_cycle`, ttt then adds the item to that cycle with a second request. If that request fails, the item exists but is outside the cycle. ttt reports it as created, prints the identifier and the failed cycle add, and exits with the failure's code (the existing "acknowledged issue whose follow-up step failed" path, `created: true`).
- A `--parent` or `--status` Plane does not resolve, or an `--estimate` with no matching point, is refused (exit 3, or 7 for a parent that is not found) and nothing is created.

### `ttt edit <id>`

- `--title`, `--description`, `--priority`, `--label` (replaces the labels), and `--estimate` are sent in one `PATCH`.
- `--blocks <id>` and `--blocked-by <id>` create a Plane **dependency** (`blocking` / `blocked_by`). `--related <id>` creates a Plane **relation** under the workspace's "relates to" definition. When the workspace has no active definition with that label, `--related` is refused (exit 3) after the field `PATCH`.

### `ttt assign <id> <user>`

Sets the item's assignees to exactly that configured user (`assignee_ids:[id]`), replacing the others, as on GitHub.

### `ttt cancel <id>`

Moves the item to the dev project's lowest-`sequence` state in the `cancelled` group. A project with no such state refuses (exit 3) and names the group. ttt never archives or deletes.

### `ttt done <id>`

Moves the item to `status_transitions.done` and posts the completion comment through the codec, as the adapter completion does on Trello and the local board. Parent rules and completion modes do not apply **(O2)**. With `status_source: local`, ttt writes nothing to Plane until `sync --update`.

### `ttt capabilities`

`sources` lists `plane` last. The workspace block shows `source: plane`, `name: Plane`, the capability values above, and `project` = the dev project's identifier.

## Rate limiting and retries

- On 429, ttt waits the `Retry-After` seconds (default 1, at most 60) and retries the same request, up to 3 times. After that the command fails with exit 6, naming the rate limit.
- Reads (GET) also retry on 5xx and network errors with backoff (`withRetry`). Writes (POST/PATCH) retry only on 429, so a write Plane may have applied is never repeated.
- One `ttt sync` of N work items makes about N + 6 requests: 1 auth check, 1 cycles, 1 states, plus labels and members when filtering, ⌈N/100⌉ list pages, and 1 comments page per item. No request reads a work item twice in one run, except a re-read after a push.

## Edge cases

- **Archived or deleted item**: not found (7). A cached ticket whose item was archived drops out of sync like a ticket the source no longer has.
- **Item moved to another project**: its identifier changes. The old identifier is not found, and the next full sync shows it under its new id if it still matches the filter.
- **State renamed in Plane**: `status_transitions` names no longer match. Claim and status refuse with `the source has no status "<name>" (it has …)`, as on Linear. Rerunning init fixes it.
- **Comment edited in Plane's editor**: the editor may rewrite the `<pre>` HTML. A block that no longer decodes is skipped, never misread.
- **Hidden comment**: left out of every read.
- **Member without a visible email**: that member cannot be matched by `ownerIdentity`. Init skips them with a warning naming them. Live check L7 shows whether a non-admin PAT sees emails.
- **Feature off on the plan** (402): refused (3), and the message names Plane's `detail`.
- **Cycle with no dates**: never current.
- **Two active cycles overlapping now**: the one with the later `start_date` is current.
- **Key revoked mid-run**: the next request exits 5. Writes already applied stay, as on other sources.

## Non-goals

- `ttt migrate --to plane`. Self-hosted Plane or any base URL. OAuth apps or bot tokens.
- `ttt config teams|filters|status` and `ttt label` on Plane.
- Rendering Markdown as rich text in Plane **(O3)**.
- Completion modes, parent completion rules, attachment and image download, and description search **(O2)**.
- Plane modules, epics, work item types, custom properties, intake, and pages.
- `handoff --release` **(O1)**.

## Anchor commands

Each must pass on the implementation branch head before the change is accepted.

- `bun test scripts/lib/adapters/plane` (codec round-trip, transport, adapter against a fake transport)
- `bun test scripts/plane-source.test.ts` (CLI end to end against the preloaded fake Plane API)
- `bun test scripts/capabilities.test.ts scripts/source-routing.test.ts scripts/machine-docs.test.ts scripts/public-exports.test.ts`
- `bun run type`, `bun run lint`, `bun test` (the release workflow's three)
- `node docs/state-models/run.mjs` (sync is touched; no verdict may move)
- `bunx tsc -p live`, then `bun live/plane.live.ts --slice <n>` for slices 1–7 against the O5 sandbox. Slice 4 (handoff round-trip) and slice 7 (identity) settle P1 and P2.
