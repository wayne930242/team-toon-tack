# Changelog

## 3.25.0

- `ttt comments <ticket>` lists a ticket's comments newest first, 10 by default (`-n`), one line each: id, author, time, length, a 79-character preview, whether it holds a trusted handoff, and its attachment count. `--before <comment-id>` pages back. `--show <id|last|last~N>` prints one comment's full body exactly. The singular `ttt comment -m` still posts. Capability `comment-read`.
- `ttt comments <ticket> --show … --attachments <dir>` downloads the comment's attachments into `<dir>/<comment-id>/`, and `ttt attachments <ticket> [--comment <id>] --out <dir>` downloads those of the ticket body and every comment (or one). Each saved file is listed with name, source URL, local path, bytes and MIME. Capability `attachments`.
- Downloads use ttt's own credentials only on the tracker's own hosts: Linear uploads, GitHub user attachments (private-repo images through the issue's or comment's rendered HTML when the token is refused), GitLab project uploads, Trello card attachments. Local boards copy only regular files inside `<workspace>/attachments/`. Other URLs are listed as links, never fetched. Credentials are dropped on any cross-host redirect, and `http` redirects are not followed.
- A file that cannot be downloaded (refused, missing, over 50 MiB, past 30 s) is listed in `links` with its reason. The comment and the other files still come back, with exit 0. Rereading reuses an unchanged saved file (manifest `.ttt-attachments.json`, checked by SHA-256) and never overwrites; a changed one is saved as a new numbered copy.

## 3.24.0

- `ttt sync` reads Linear issue details in batches of 10 instead of one request per issue (147 issues: about 15 s, previously over 3 min) and reports progress on stderr.
- `ttt show --remote --query <text>` searches Linear issue text across the configured teams. `--remote` help says the read includes comments.
- `ttt create` keeps the new issue's id when a later step fails: it names the created issue, the step left undone and how to finish it. When the create call's outcome is unknown it says the issue may have been created and gives a search command; it never retries. A definite refusal prints `Issue not created:`.
- `ttt done` without `--commit` attaches no commit (it no longer records the current HEAD), and a rerun posts no duplicate comment. `--repo` without `--commit` is refused.

## 3.23.0

- `handoff --risk` records the worker’s functional risk at the exact head. `declare` previews a new declaration and posts it by digest; `pickup` and `show` read the latest signed declaration. Work orders retain it per ticket through export, import, and close. The CLI advertises this as `risk-declaration`.

## 3.22.0

- Every command takes `--json`: stdout holds one envelope, `{"v":1,"command","ok","data"}` or `{"v":1,"command","ok":false,"error":{"code","message","details"}}`, with the command's result as data; all other output goes to stderr. `config paths`, `label list`, and the GitHub, GitLab, and Trello `init --json` documents keep their shape. See [docs/machine-interface.md](./docs/machine-interface.md).
- Exit codes follow one table in text and JSON mode: 1 internal, 2 usage, 3 refused, 4 needs confirmation, 5 auth, 6 network or tracker API, 7 not found, 8 conflict or stale state. Failures that exited 1 now exit with their own code.
- With `--json`, or when stdin is not a terminal, no command prompts: a step that would ask exits 4 and names the question in `details.prompt`. `--yes` and explicit flags still answer it.
- In `--json` mode neither stream holds a secret ttt holds: its credential variables, `.ttt/.env` values, tokens read at run time, and the base64 form of a Basic credential it builds are masked as `[redacted]` wherever they appear, also URL-, form-, JSON-, and base64-encoded, from 8 characters. Text the user wrote (titles, descriptions, comments, labels, paths) is otherwise left as written. Values under credential keys of ttt's documents are masked, subtree and all. In a user-keyed map, a key at any depth that holds or names a credential becomes one placeholder no other key of its object has, with its whole subtree as one `[redacted]`. Only string values change, never the keys of ttt's documents or JSON syntax; stderr shows an error's message only, never the object.
- This masking also covers Linear access tokens obtained on retry, Trello credentials passed to `init --resolve` as flags, and OAuth client secrets echoed in form bodies.
- `config show` and `config status --json` print `statusTransitions` with only the fields ttt knows (`todo`, `in_progress`, `done`, `testing`, `blocked`).
- One classifier decides every failure's code from the HTTP status any tracker answered: 401/403 exit 5, 404/410 7, 409/412 8, 5xx/408/429 and connection errors 6, any other 4xx 3. A command over several tickets (`done`, `claim`, `sync --update`, and `order review`, `rework`, `return`, `close`) lists each one's code in `details.items` and exits by one precedence (5, 6, 1, 8, 7, 3, 2, 4). `order close` keeps a failed comment's own code after the status moved; only `done` reports that case as 3.
- `ttt create -l` refuses a label it cannot resolve (exit 7, or the lookup's code) instead of creating the ticket without it.
- A Linear comment answered with `success=false` is refused (exit 3), never reported posted.
- Commands that write tickets (create included) read their arguments through one parser that accepts only their own options and ticket-id count, `--name=value` included: anything else exits 2 before any request, so `ttt sync --MP-1 --update` or `ttt sync MP_1 --update` no longer syncs every ticket.
- `ttt capabilities` lists the feature `json`.

## 3.21.1

- In a clone with `project.toon`, `ttt init` checks any explicit target before writing files or contacting the source, even on first setup. Use the exact team ID for Linear, board ID for Trello, or board key for a local source. A mismatch leaves the workspace and personal settings unchanged.

## 3.21.0

- `ttt init --share-project` makes project settings available to commit as `.ttt/project.toon`. A new clone needs only personal setup. Init warns before sharing Linear or Trello IDs from a public repository or one of unknown visibility.
- Personal settings and optional credentials now live in the user's config directory, keyed by checkout. Existing repo-local settings remain readable. `ttt config paths --json` reports which files a workspace uses.
- Credentials are bound to the confirmed source target. After a team, board, host, or repository changes, run personal init again before making network requests.

## 3.20.0

- Trello: non-interactive setup requires a matching board and member. Use `ttt init --source trello --team <board> --user <member> --resolve --json` to verify their identities without writing a workspace. Pass confirmed IDs with `--team-id` and `--user-id` to match them exactly.

- GitHub and GitLab: `ttt init --create-labels` creates missing in-progress and in-review labels and binds those already present. Interactive setup offers both choices. Use `--label-color` and `--label-description` for newly created labels, and `--json` for the result.
- `ttt label list [--json]`, `create`, `edit`, and `bind` manage repository or project labels without reinitializing the workspace. GitLab also supports binding its canceled status. Ticket commands still do not create labels.
