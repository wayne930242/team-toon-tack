# Machine interface

[繁體中文](./machine-interface.zh-TW.md) | English · [Back to the README](../README.md)

`ttt` 3.22.0 and later. `ttt capabilities` lists the feature `json`.
Check for `risk-declaration` before using `declare`, `pickup`, or `handoff --risk`.

Starting in 4.2.0, check `features` for **both** `work-store` and `create-item` before using the shared pool’s ticket integration. `work-store` identifies bound ticket records: after ttt reads a ticket, `remote.cache.mine` is `true` if any assignee matches a current user identity, `false` if only others are assigned, and absent if nobody is assigned. An assigned record last read by 4.1.0 also lacks `mine`; its ownership is unknown until refreshed. `create-item` identifies `ttt create --item <uid>`, which binds an existing record to the new ticket without changing its uid.

## Global `--json`

`--json` is accepted by every command, anywhere on the command line.

- stdout holds exactly one JSON document, followed by a newline.
- Everything else (progress, tables, warnings, help text) goes to stderr.
- The command never prompts; see [Prompts](#prompts).
- The exit code follows the [exit-code table](#exit-codes).

Without `--json`, the output is unchanged; only the exit code follows the table.

## Envelope

Success:

```json
{"v":1,"command":"claim","ok":true,"data":{}}
```

Failure:

```json
{"v":1,"command":"claim","ok":false,"error":{"code":"not_found","message":"Issue MP-9 not found in local data.","details":{"id":"MP-9"}}}
```

| Field | Type | Meaning |
|-------|------|---------|
| `v` | `1` | Envelope version |
| `command` | string | The command, with its subcommand for `order`, `config`, and `label` (`order close`, `config show`, `label create`); `work-on` is `claim` |
| `ok` | boolean | `true` when the exit code is 0 |
| `data` | object | The command's result, when `ok` is `true` (see [Commands](#commands)) |
| `error.code` | string | One of the codes in the [exit-code table](#exit-codes) |
| `error.message` | string | What failed, as the text mode prints it |
| `error.details` | object | Optional. Fields that locate the failure (`id`, `prompt`, `available`, ...) |
| `error.details.result` | object | Present when the command did part of its work before it failed: the `data` it would have returned |

## Exit codes

The same in text mode and in `--json` mode.

| Exit | `error.code` | Meaning |
|------|--------------|---------|
| 0 | none | Success |
| 1 | `internal` | Internal error; an unexpected exception |
| 2 | `usage` | Unknown command, option, or value; a missing argument; an invalid `config.toon` |
| 3 | `refused` | A rule refused the change: the source lacks the capability, the order's stage forbids it, the source answered no to the write (any HTTP 4xx not listed below, e.g. 400, 405, 422; Linear `success=false`) |
| 4 | `needs_confirmation` | The step would ask a question; `details.prompt` holds it |
| 5 | `auth` | Missing, rejected, or expired credentials (HTTP 401 or 403); a forge CLI that is missing or not logged in |
| 6 | `network` | The tracker's API failed or could not be reached: HTTP 5xx, 408, or 429, a connection error, a forge CLI that got no answer |
| 7 | `not_found` | A ticket, order, user, team, label, status, file, or cycle data does not exist (HTTP 404 or 410) |
| 8 | `conflict` | Stale or contested state: another writer, a lock, a newer copy, a changed preview (HTTP 409 or 412) |

A command that works on several tickets (`done` with several ids, `claim`, `sync --update`, `order review`, `order rework`, `order return`, `order close`) lists each failed ticket's code in `error.details.items` (`[{ "id", "code" }]`) and exits with the first code present in this order: 5, 6, 1, 8, 7, 3, 2, 4.

Exit 130 and 143 (SIGINT, SIGTERM) end an interrupted `ttt migrate`; they print no envelope.

## Prompts

With `--json`, or when stdin is not a terminal, no command prompts.
A step that would ask exits 4 instead:

```json
{"v":1,"command":"cancel","ok":false,"error":{"code":"needs_confirmation","message":"Needs an answer: Cancel MP-2 (Login page)? ...","details":{"prompt":{"kind":"confirm","message":"Cancel MP-2 (Login page)?","default":false}}}}
```

| `details.prompt` field | Meaning |
|------------------------|---------|
| `kind` | `confirm`, `input`, `password`, `select`, or `checkbox` |
| `message` | The question |
| `choices` | For `select` and `checkbox`: `[{ "value", "name" }]` |
| `default` | The default answer, when there is one; never for `password` |

Answer with the command's own option and run it again:

| Command | Prompt | Option |
|---------|--------|--------|
| `cancel` | Confirm | `--yes` |
| `claim` | Pick tickets | Ticket ids, or `next [n]` |
| `done` | Pick the ticket (several in progress) | The ticket id |
| `done` | Completion message | `-m <text>` (optional; skipped without a terminal) |
| `estimate` | Pick the ticket, hours | The ticket id and the hours |
| `assign` | Pick the user | `-a <user-key>` |
| `create` | Title, description, assignee, priority | `-t <title>`: with it, nothing is asked |
| `edit` | Fields to change | `--title`, `--description`, `--priority`, `--label`, ... |
| `init` | Overwrite existing configuration | `--force` (`details.flag`) |
| `init` | Any setup question | The matching flag; `init` runs as with `-y` |
| `config status`, `config filters`, `config teams` | Interactive only | Edit `config.toon` and `local.toon` instead |

## Secrets

No JSON document holds a secret ttt holds, and in `--json` mode stderr holds none either.
In the stdout document only string values are masked, never the keys of ttt's documents or JSON syntax, so its shape is the same with or without a secret; every stderr write is masked as written.
An error on stderr shows its message and code only; any other object shows its kind only.
Masked wherever they appear, in any string value (a title, a description, a comment, a label, a path, an error message, a prompt's message) and on stderr:

- the values of `LINEAR_API_KEY`, `LINEAR_ACCESS_TOKEN`, `LINEAR_CLIENT_SECRET`, `TRELLO_API_KEY`, `TRELLO_TOKEN`, `GH_TOKEN`, `GITHUB_TOKEN`, `GITLAB_TOKEN`, and the other token variables `gh` and `glab` read;
- every value in `.ttt/.env`, every token a transport or the Linear OAuth flow read, and the base64 wire form of every Basic credential ttt builds;
- each of these values URL-encoded, form-encoded, JSON-escaped, and base64-encoded.

A value shorter than 8 characters is not masked. Any other text comes out as written: `Authorization: add unit tests` stays as it is.

Also masked:

- in a map whose keys come from the user (the values under `statusTransitions`), every key at every depth is checked: one that holds one of these values or names a credential (`*_TOKEN`, `client_secret`, ...) becomes a placeholder no other key of its object has (`[redacted]`, else `[redacted 2]`, ...), and its whole subtree becomes one `[redacted]`, with no child key kept; the keys of the documents themselves never change;
- the whole value, subtree included, under a key of ttt's documents such as `Authorization`, `Cookie`, `PRIVATE-TOKEN`, `token`, `apiKey`, `accessToken`, `clientSecret`, or `password`, at any depth.

Each becomes `[redacted]`.

## Pre-3.22 JSON output

These commands printed JSON before the envelope existed. On success they print the same document as before; a failure prints the error envelope.

| Command | stdout on success |
|---------|-------------------|
| `ttt config paths --json` | `{"project","config","local","env","cache","cycle","store"}`: absolute paths; `store` is the work store's folder |
| `ttt label list --json` | `[{"name","color","description"}]` |
| `ttt init --source github ... --json` | `{"source":"github","host","repo","user","labels"}` |
| `ttt init --source gitlab ... --json` | `{"source":"gitlab","host","project","user","labels"}` |
| `ttt init --source trello ... --resolve --json` | `{"board":{"id","name"},"member":{"id","username","fullName"}}` |

## Types

**Ticket**

| Field | Type |
|-------|------|
| `id` | string, e.g. `MP-123`, `SKALD-42` |
| `sourceId` | string: the source's own id (`local:<alias>` for a local record beside a remote source) |
| `link` | string: the token sb and the work store name it by: `item:<uid>` for a local-board record, `ticket:<id>` for a remote ticket. `ref` is a forge ticket's place, not this |
| `title` | string |
| `status` | string: the status name at the source |
| `localStatus` | `pending`, `in-progress`, `in-review`, `completed`, or `blocked` |
| `assignee` | string, optional |
| `assignees` | string[], optional |
| `priority` | number, 0–4 |
| `labels` | string[] |
| `url` | string, optional |
| `branch` | string, optional |
| `estimate` | `{ "hours", "note"?, "updatedAt" }`, optional |
| `parentIssueId` | string, optional |
| `createdAt` | ISO 8601 timestamp, optional |
| `dueDate` | Date (`YYYY-MM-DD`) or Trello timestamp, optional |
| `children` | `{ "id", "status", "statusType" }[]`, optional; `completed` and `canceled` are closed types |
| `blockers` | string[], optional: IDs of open tickets blocking this one |

**FullTicket**: a Ticket with `sourceType`, `ref`, `description`, `points`, `relations`, `attachments`, `comments`, and `subIssues` (Tickets).

**WorkOrder**: the stored order: `id`, `owner`, `reviewer`?, `stage`, `rev`, `handed_off`?, `train` (`branch`, `mr`, `gated_head`, `merged_commit`, `version`), `tickets` (`id`, `state`, `branch`, `mr`, `head`, `review`, `tests`, ...), and `log`. See [work orders](./work-orders.md).

**TicketResult**: `{ "id", "ok", "detail", "unchanged"?, "status"?, "code"? }`; `code` (an error code) on a failed ticket.

## Commands

### `help`, `version`

| Command | `data` |
|---------|--------|
| `ttt help --json`, `ttt --json` | `{ "commands": string[] }` |
| `ttt <command> --help --json` | `{ "help": string }`: the help text |
| `ttt version --json` | `{ "version": string }` |

### `init`

| Field | Type |
|-------|------|
| `initialized` | boolean |
| `aborted` | boolean, only when the overwrite was declined |
| `source` | `linear`, `trello`, `local`, `github`, or `gitlab` |
| `team` | string |
| `user` | string or string[] |
| `shared` | boolean: `project.toon` is shared |
| `personal` | boolean: a personal init against a shared `project.toon` |
| `paths` | `{ "config", "local", "env", "project" }`; `project` is null when private |

GitHub, GitLab, and Trello `--resolve` print the [pre-3.22 documents](#pre-322-json-output).

```json
{"v":1,"command":"init","ok":true,"data":{"initialized":true,"source":"local","team":"mp","user":"alice","shared":false,"personal":false,"paths":{"config":"/home/a/.config/ttt/projects/3de6…/config.toon","local":"/home/a/.config/ttt/projects/3de6…/local.toon","env":"/home/a/.config/ttt/projects/3de6…/.env","project":null}}}
```

### `sync`

| Field | Type |
|-------|------|
| `source` | string |
| `synced` | boolean; `false` on the local board |
| `reason` | `local-board`, only when `synced` is false |
| `all` | boolean: `--all` |
| `single` | string or null: the one ticket synced |
| `cycle` | `{ "id", "name", "updatedAt" }` or null |
| `count` | number |
| `tickets` | `[{ "id", "title", "status", "localStatus" }]` |
| `store` | `{ "created", "bound", "refreshed", "ended", "reopened", "failed" }`: what the sync changed in the work store's records of remote tickets; null on a store with no binding |
| `push` | `{ "pushed", "failed", "reviewed" }` with `--update`, else null |

A ticket the source refused to take from `--update` exits 3; `error.details.notPushed` lists them.

### `claim` (`work-on`)

| Field | Type |
|-------|------|
| `dryRun` | boolean |
| `claimed` | Ticket[]: claimed by this run (with `--dry-run`, the ones it would claim) |
| `alreadyInProgress` | string[]: IDs already in progress, separate from new claims |
| `reclaimed` | `true` when this run recorded at least one ticket already in progress and assigned to you; omitted otherwise, including on `--dry-run` |
| `skipped` | `[{ "id", "status", "localStatus" }]`: done, in review, or blocked |
| `notClaimed` | string[]: the source refused them |
| `order` | `{ "id", "created", "added", "tickets", "withdrawn"? }` with `--order`; `{ "id", "wouldTake" }` with `--dry-run` |
| `pending` | `0`, only when there was nothing to claim |

Exit 3 when a ticket moved on at the source or the source refused it; exit 8 when someone else holds it (`details.taken`) or took it during the claim.

```json
{"v":1,"command":"claim","ok":true,"data":{"dryRun":false,"claimed":[{"id":"MP-1","sourceId":"MP-1","title":"First","status":"In Progress","localStatus":"in-progress","priority":0,"labels":[]}],"alreadyInProgress":[],"skipped":[],"notClaimed":[]}}
```

### `estimate`

`{ "id", "estimate": { "hours", "note"?, "updatedAt" } | null, "cleared": boolean }`

### `done`

| Field | Type |
|-------|------|
| `tickets` | `[{ "id", "outcome", "status"?, "localStatus"?, "code"?, "reason"?, "title"?, "parent"?: { "id", "status" }, "commit"?, "commented"?: true, "localOnly"?: true }]`; `outcome` is `done`, `already-done`, or `failed` |
| `commit` | `{ "hash", "shortHash", "message", "url" }` or null |
| `message` | string or null |
| `inProgress` | `0`, only when no ticket was in progress |

`parent` is the parent ticket that moved because this was its last open child. It can be present on a `failed` ticket whose status moved before its comment or the read-back failed; `commented` can too, and `reason` then says the ticket is done.
`commented` means this run posted the completion comment, which it also does for an `already-done` ticket that lacks it.
`localOnly` means `status_source` is `local`: the completion is recorded on this machine, the source is unchanged, and the message was not posted.

A failed ticket sets the exit code from its own `code`. The full result is then at `error.details.result`. A ticket whose work-store record is bound to another source is refused (exit 3) before any ticket changes; `error.details.crossSource` lists `[{ "id", "reason" }]`.

Check `features` for `done-list` before using `ttt done --list <file|->`, which takes `[{ "id", "commit"?, "repo"?, "message"? }]`.
There each ticket's `commit` is the full hash recorded for it, the top-level `commit` and `message` are null, and every refusal, a ticket bound to another source included, is that ticket's own `failed` outcome.
Only a malformed list (exit 2) or an unreadable file (exit 7) stops the run, before any ticket changes.

### `status`

| Field | Type |
|-------|------|
| `ticket` | Ticket, or null when nothing is in progress |
| `tickets` | Ticket[], only when nothing is in progress |
| `set` | string: the `--set` value |
| `changed` | `{ "localStatus": { "from", "to" } \| null, "status": { "from", "to" } \| null }` with `--set` |

### `show`

| Mode | `data` |
|------|--------|
| Search, local or `--remote` | `{ "remote", "tickets": Ticket[], "count", "scopeLimitedTo"?, "truncated"?, "unmatched"?: string[] }` |
| One ticket | `{ "remote", "local", "ticket": FullTicket, "risk"? }` |
| `<id> --remote --toon` | `{ "ticket", "comments", "handoffs", "risk"? }`: the fields of the TOON document |

Check `features` for `list-fields` before relying on `--user any`, comma-separated priorities and statuses, or the remote list fields above.
On Linear, `children` and `blockers` are empty arrays when there are none; a missing field means the source did not supply it.
A remote search sets `truncated` to `true` and warns on stderr if Linear has more than 500 matches or more than 250 labels, children, or incoming relations on a ticket.
It does the same when `--limit` cuts the list, and when GitHub's search holds more than the 1000 results it serves.
In that case `count` is the number returned, not the total available.

Check `features` for `source-search` before relying on `--limit`, `unmatched`, or `--query` on GitHub and GitLab. Whether the workspace's own source can search text is `workspace.capabilities.textSearch`.
`unmatched` explains each filter that can match nothing at the source, so an empty list is not read as “no such tickets”: a `--status` or `--label` name it does not have, a `--user` no user matches (checked when the list is empty), or a `--priority` where tickets have none.
The same feature covers `--open`.

On Linear, `ticket.teamConfigured` of one ticket read with `--remote` says whether its team is one of `config.teams`. Other sources leave it out.

For `<id> --remote --toon`, `ticket.priority` is the numeric priority read from the source: `0` (none), `1` (urgent), `2` (high), `3` (medium), or `4` (low).
For Trello, ttt derives the priority from the card’s labels.
The GitHub and GitLab adapters have no priority field to read, so they always return `0`.
With `--json`, the same number appears at `data.ticket.priority`.

`risk` is the latest trusted declaration from a handoff or a declaration comment. It is absent if none was found.

### `pickup`

`ttt pickup <id> [--toon]` reads one ticket at the source without claiming it. Its `data` matches `show <id> --remote` with the same output flag.

### `capabilities`

`{ "ttt", "features", "sources", "workspace" }`: the fields of `--toon`.

### `comments`

`{ "ticket", "comments": [{ "id", "user", "createdAt", "length", "preview", "handoff", "attachments" }] }` for the index, newest first; `{ "ticket", "comment": { "id", "user", "createdAt", "body" } }` with `--show`.
The ticket and comment IDs are strings; `createdAt` includes the local UTC offset.
A page past the oldest comment is empty; an unknown cursor, ID or relative position returns `not_found`.

`attachments` is the count of distinct recognized file references in that comment, not a count of successful downloads.
With `--show ... --attachments <dir>`, the full comment document also has the two top-level arrays described below.

### `attachments`

`{ "ticket", "attachments": [{ "name", "url", "path", "bytes", "mime" }], "links": [{ "url", "reason" }] }` with `--out <dir>`; `--comment <id>` restricts the source to one comment.
`name` is the saved filename, `path` is absolute, and `bytes` counts the saved bytes.
`links` lists the URL and reason for each failed or unsupported reference; display URLs omit credentials, queries and fragments.
File failures, including access denials, are data in a successful response. An invalid invocation or failure to read the ticket itself still exits nonzero.
`<dir>/<comment-id>/.ttt-attachments.json` (or `<dir>/ticket/` for the ticket body) records URL identity, saved filename, byte count, MIME and content hash, without persisting signed query strings.

### `comment`

`{ "id", "title", "sourceId", "commented": true, "length" }`

### `handoff`

| Mode | `data` |
|------|--------|
| `--dry-run` | `{ "ticket", "dryRun": true, "posted": false, "digest", "at", "body", "handoff" }` |
| Post | `{ "ticket", "posted", "alreadyPosted"?, "digest", "at", "released", "handoff" }` |

`handoff` is the signed block: `ticket`, `by`, `at`, `branch`, `head`, `tests`, `blockers`, `next`, and the optional fields.
A digest that does not match the preview exits 8.

### `declare`

Preview `ttt declare <id> --risk "<line>" --dry-run`, then repeat the same declaration with `--digest <digest> --at <at>` after confirmation.

| Mode | `data` |
|------|--------|
| `--dry-run` | `{ "ticket", "at", "digest", "risk", "body", "posted": false, "dryRun": true }` |
| Post | `{ "ticket", "at", "digest", "risk", "posted", "alreadyPosted" }` |

### `create`

`{ "ticket": Ticket, "cached": boolean }`

### `assign`

`{ "id", "assignee": { "key", "id", "name", "email" }, "cached" }`

### `edit`

`{ "id", "title", "changed": string[], "fields", "relations", "cached", "ticket"? }`; `title` is the title before the edit.

Check `features` for `strict-labels` before passing `--strict-labels`: with it, an `-l` name found neither in the config nor at the source refuses the edit (exit 7) and changes nothing.
With `quick-action-guard`, GitLab text with a line that starts with a quick action such as `/close` is refused (exit 3) by `create`, `edit`, `comment` and `done` before any write.

### `cancel`

`{ "id", "sourceId", "canceled": true, "removedFromCache" }`

### `order`

| Command | `data` |
|---------|--------|
| `order open`, `order show`, `order train`, `order reclaim` | `{ "order": WorkOrder }` |
| `order list` | `{ "all", "orders": [{ "id", "stage", "rev", "owner", "handedOff", "tickets": [{ "id", "state" }] }] }` |
| `order set` | `{ "order", "ticket" }` |
| `order review` | `{ "order", "moved": string[], "results": TicketResult[] }` |
| `order seal` | `{ "order", "forced": string[] }` |
| `order drop` | `{ "order", "dropped", "notice", "block"? }` |
| `order rework` | `{ "order", "ticket", "reworked", "reason"? }` |
| `order return` | `{ "order", "returned", "alreadyReturned", "notice", "block" }` |
| `order carry` | `{ "order", "created", "carried", "droppedFrom": [{ "order", "tickets" }] }` |
| `order export` | `{ "order", "handedOff", "block", "pr"? }` |
| `order import` | `{ "kind": "order", "order" }` or `{ "kind": "returns", "recorded": [{ "order", "returned" }], "missing": [{ "order", "tickets" }] }` |
| `order close` | `{ "order", "alreadyClosed", "dryRun", "results": TicketResult[] }` |
| `order`, `order help` | `{ "help" }` |

`order export` refreshes declarations for active tickets on a writable copy; pass `--cached-risk` to export the stored declarations without looking them up.
After `order close` completes a ticket, `results[].risk` contains the declaration used for that ticket, if it has one. It is not a top-level field.

`block` is the fenced text to send to the other side. `notice` is the return notice it holds.
An order that stays open after `close`, or a ticket `review`, `rework`, or `return` could not move, fails with each ticket's code in `details.items`; the exit follows the batch precedence. Each ticket's code is its own failure's: not found at the source 7, a rule 3, a failed status write or a failed `close` comment after the status moved by its HTTP status (401 gives 5, 502 gives 6).

### `migrate`

`--to linear`: `{ "to", "team", "dryRun", "migrated", "mapping", "steps": string[] }`; `steps` are the plan or progress lines.

`--to-store`: `{ "to": "store", "migrated": string[], "skipped": string[], "aliases": { <board id>: <alias> }, "prefix", "next", "newStore", "store", "movedTo" }`. `migrated` are the board ids this run moved, `skipped` those an earlier run did, `aliases` each record's alias (the board id itself, unless the store kept its own prefix), `store` the work-store folder, `movedTo` where `.ttt/local` went. A local-board command against an unmigrated `.ttt/local` exits 3 (refused) and its message names `ttt migrate --to-store`.

### `skills`, `skill`

| Command | `data` |
|---------|--------|
| `skills` | `{ "skills": [{ "name", "description", "pages": [{ "name", "description" }] }] }` |
| `skill <name> [page]` | `{ "name", "page", "text" }` |

### `config`

| Command | `data` |
|---------|--------|
| `config`, `config show` | `{ "source", "team", "teams", "currentUser", "labels", "excludeLabels", "statusTransitions", "statusSource", "completionMode" }` |
| `config paths` | The [pre-3.22 document](#pre-322-json-output) |
| `config status` | `{ "statusTransitions" }` |
| `config filters` | `{ "labels", "excludeLabels" }` |
| `config teams` | `{ "team", "devTestingStatus", "completionMode", "qaPmTeams" }` |

`statusTransitions` holds only the fields ttt knows: `todo`, `in_progress`, `done`, `testing`, `blocked` (those set); other keys of `status_transitions` are not printed.

### `label`

| Command | `data` |
|---------|--------|
| `label list` | The [pre-3.22 document](#pre-322-json-output) |
| `label create` | `{ "label": { "name", "color", "description" } }` |
| `label edit` | `{ "label", "renamedFrom" }` |
| `label bind` | `{ "role", "label" }` |
