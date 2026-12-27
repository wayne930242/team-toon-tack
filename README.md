# team-toon-tack (ttt)

[繁體中文](./README.zh-TW.md) | English

`ttt` is a task CLI for Linear, Trello, a local board, GitHub issues, or GitLab issues, built for coding agents such as Claude Code and Codex.
Agents can read cycle data from a local TOON cache instead of making repeated API or MCP calls.

## Why ttt

- Claim tickets in batches or pick the highest-priority pending tickets.
- Keep human-effort estimates in the cache across syncs.
- Download issue attachments for local inspection.
- Record review and test evidence in work orders and close each batch after its train merges.
- Start with a board that needs no account and migrate it to Linear later.

## Install

### CLI

```bash
npm install -g team-toon-tack
```

Run `ttt init` in your project after choosing a task source below.

### Claude Code plugin

```text
/plugin marketplace add wayne930242/team-toon-tack
/plugin install team-toon-tack@ttt-marketplace
```

| Command | Purpose |
| --- | --- |
| `/ttt:assign` | Reassign an issue. |
| `/ttt:cancel` | Cancel an issue. |
| `/ttt:comment` | Add a comment. |
| `/ttt:create` | Create an issue and add it to the cache. |
| `/ttt:done` | Complete one or more issues. |
| `/ttt:edit` | Edit issue fields. |
| `/ttt:estimate` | Save a local effort estimate. |
| `/ttt:order` | Manage a train batch as a work order. |
| `/ttt:show` | Show or search issues. |
| `/ttt:status` | Show or change an issue's status. |
| `/ttt:sync` | Sync issues to the local cache. |
| `/ttt:work-on` | Claim tickets and start work. |
| `/ttt:write-work-on-skill` | Write a project-specific work-on skill. |

The plugin's `managing-linear-tasks` skill is a stub that runs `ttt skill managing-linear-tasks` to read instructions from the installed CLI.

### Codex plugin

Install and initialize the CLI first; the plugin's skill calls it through the shell.
To install from GitHub:

```bash
codex plugin marketplace add wayne930242/team-toon-tack
codex plugin add team-toon-tack@ttt-marketplace
```

To install from a local checkout, run these commands at its root:

```bash
codex plugin marketplace add "$PWD"
codex plugin add team-toon-tack@ttt-marketplace
```

When switching an existing GitHub marketplace to a local checkout, run `codex plugin marketplace remove ttt-marketplace` before adding the local path.
After changing an installed copy without changing its version, run `codex plugin remove team-toon-tack@ttt-marketplace`, then run `codex plugin add` as above.
Start a new Codex conversation and invoke `$managing-linear-tasks` or ask Codex to sync and list your tasks with `ttt`.

## Set up a task source

### Linear

Set `LINEAR_API_KEY` to your personal API key, or use OAuth below.

```bash
ttt init --source linear
```

Choose a development team and, optionally, its testing status.
You can also choose QA teams and their testing statuses for updates to parent issues across teams.
Choose a [completion mode](#completion-modes) and a status source: `remote` writes status changes immediately; `local` keeps them locally until `ttt sync --update`.

### Linear OAuth app

An OAuth app gives unattended jobs a rate-limit quota separate from your personal key.
In Linear, go to **Settings → API → OAuth applications → New**, create an app, and enable **Client credentials**.
Set the app credentials, then run `ttt` as usual:

```bash
export LINEAR_CLIENT_ID="..."
export LINEAR_CLIENT_SECRET="..."
export LINEAR_OAUTH_SCOPE="read,write"
export LINEAR_TTT_USER="you@example.com"
```

`LINEAR_API_KEY` takes precedence over `LINEAR_ACCESS_TOKEN`, which takes precedence over the client ID and secret.
Use one `LINEAR_OAUTH_SCOPE` per OAuth app, on every machine and in every job that uses the app.
When Linear mints a token for one scope it revokes the app's tokens of every other scope, so two processes with different scopes keep revoking each other's tokens and fail with `Linear still rejected the OAuth token after a refresh`.
To use another scope, create another app.
The CLI caches the client-credentials token in a `0600` file, renews it when less than 24 hours remain, and fetches a new token on a `401`; requests in flight together share that one new token, and a second `401` fails.

App authentication uses `current_user` from `local.toon`, then `LINEAR_TTT_USER`, to resolve “me”; Linear's `viewer` is the app, not a person.
Without either setting, commands that need your identity fail rather than query for everyone.
`LINEAR_ACCESS_TOKEN` is treated as an app token too, and comments and updates appear as the app.

### Trello

Get an API key from [Trello](https://trello.com/power-ups/admin) and generate a token using the authorization URL shown during setup.
Set `TRELLO_API_KEY` and `TRELLO_TOKEN` in your environment.
Choose a board, your Trello username, the lists that correspond to Todo (one or more), In Progress, and Done, and optional label filters.

```bash
ttt init --source trello
```

### Local board

A local board needs no account and uses a team key to number issues (`MP-1`, `MP-2`, and so on).
Use `--email` to override `<name>@local` and `--team-name` to override the team display name.

```bash
ttt init --source local --team MP --user Alice --members Bob,Carol --labels Bug,Feature --yes
ttt init --source local --team MP --statuses 'Todo,In Progress,Review:started,Shipped:completed,Canceled'
```

The default workflow is Backlog, Todo, In Progress, In Review, Done, Canceled.
Use `Name:type` to choose a status type (`backlog`, `unstarted`, `started`, `completed`, or `canceled`), or leave the type out to infer it from the name.
Init uses these types to pick claim, done, and review statuses; reinitializing keeps issues, numbering, and statuses and adds new members and labels.

```text
<configHome>/projects/<hash>/work/   # The work store (ttt 4), shared with sb's pool
├── store.json                       # ext.ttt.board: team name, statuses, labels
├── counter.json                     # The team key (alias prefix) and next number
├── records/<uid>.json               # One record per issue
└── archive/                         # Done or canceled issues a week old
```

Users are stored in `config.toon`; children are issues that name a parent.
A blocked-by link is a wait of the blocked record on the other one; related links are kept on both.
Issue numbers come from the store's counter and are never reused; every worktree of the project shares the board.
The status shown follows the record's state, so a record sb's pool claimed shows the board's started status.
The board lives outside Git, in your personal config folder; back it up or [migrate it to Linear](#ttt-migrate).
A ttt 3 board in `.ttt/local` is refused until `ttt migrate --to-store` moves it into the store.

Every workspace, whatever its source, has a work store. In a Linear, GitHub, GitLab, or Trello workspace, `local:<alias>`, a record's uid, or a store alias (`L-3`) names a local record, which `show`, `comment`, `assign`, `edit`, and `cancel` act on.

In those workspaces the store also keeps a record of each remote ticket ttt hands over, bound to the ticket (`remote`, with the source's status, its kind, priority, assignee and creation time as last read), so sb sees the ticket without asking the tracker:

- `ttt sync` refreshes the record of every ticket it reads, ends it when the ticket closed and reopens it when the ticket is open again, gives a Todo ticket that is yours or unassigned a record, and binds the records sb's pool tied to a ticket. A full sync also reads at the source the tickets the store still holds open that the sync did not read: up to 20 per sync, those last read over 6 hours ago, the longest unread first.
- `ttt claim` records you as the record's holder. A record an sb session or another device holds keeps its holder; sb moves it.
- `ttt done`, `ttt order close` and `ttt cancel` end the record (`ttt cancel` drops one an sb session or device holds, and sb tells the holder). `ttt done`, `ttt order close`, `ttt cancel` and `ttt handoff` refuse a ticket whose record is bound to another source, before anything changes.
- `ttt handoff --release` returns your claim on the record to open.
- `ttt create` gives the new ticket a record when it is yours or unassigned; `--item` binds an existing record instead (a promotion keeps its uid and waiters).

Work sb offers to named sessions is never bound. A store write that fails after the source moved is reported on stderr; the command's result stands.

### GitHub

A GitHub workspace works on the issues of one repository through the logged-in [GitHub CLI](https://cli.github.com); ttt runs `gh api` and never reads the token.
An unattended run can use a token in an environment variable instead (`--auth token`, see [Headless setup and forge auth](#headless-setup-and-forge-auth)).

```bash
gh auth login --hostname github.com
ttt init --source github --repo wayne930242/skald -y
ttt init --source github --repo owner/name --in-progress-label "status: in progress" --in-review-label "status: in review" -y
```

`--key` sets the ticket key; the default is the repo name upper-cased without punctuation, so tickets are `SKALD-42`.
`--in-progress-label` and `--in-review-label` bind existing labels by name; add `--create-labels` to create any that are missing.
Users are matched by GitHub login, not email; `--user` defaults to gh's logged-in login.

Every command takes a ticket as `42`, `'#42'` (quoted, since `#` starts a shell comment), `SKALD-42` in any case, `wayne930242/skald#42`, or the issue URL.
Another repo or host, and a pull request (its URL, `!42`, or a number GitHub answers as a pull request), are refused.
Statuses come from the issue: `Open`, the mapped labels (in review wins over in progress), `Closed`, and `Not planned` (closed as not planned or duplicate).

Moving a ticket to a status adds that status's label, removes the other mapped label, then opens or closes the issue: `ttt done` closes it as completed, `ttt cancel` closes it as not planned, and an issue closed as not planned is never reopened.
A repo without mapped labels can still `sync`, `show`, `create`, `comment`, `done`, and `cancel`.
`claim`, `status --set in-progress`, and `order rework` need `source.github.labels.in_progress`; `status --set in-review` and `order review` need `source.github.labels.in_review`.
Without them these commands refuse before any request and name the key to set; set the same name in `status_transitions` (`in_progress`, `testing`), or rerun init with the label flags.
A mapped label the repo lacks is refused with the repo's labels listed, since GitHub would create it on an add.
GitHub issues have no priority or estimate field, so `--priority` and `--estimate` are refused; `--parent` makes a sub-issue and is refused where sub-issues are unavailable; relations (`--blocks`, `--related`) are refused.
`create -a <login>` and `assign` take a configured login, as `gh issue create -a` does, and refuse one the repo cannot assign, which GitHub would drop silently.

A claim on GitHub reads the issue, adds the in-progress label, adds you as an assignee (the other assignees stay), and reads the issue again.
It exits 0 only when that second read shows the label, you, and no one assigned who was not there before.
A re-claim of a ticket already in progress and assigned to you writes nothing.
It refuses in two ways after writing, and takes back its own part each time:

- **Contested:** someone else was assigned between your write and your read, so another machine claimed the ticket at the same time. The claim removes only your assignment and exits 8 with `contested by <login>`; the label stays, since the other claimer added it too.
- **Partial:** the label landed but you are not an assignee (GitHub drops a login without access to the repo silently, or the write failed), or someone took the label off. The claim removes the label it added, unless another claimer was assigned meanwhile, and your assignment, and exits 3.

The proof has limits, since GitHub has no compare-and-set. It tells two claimers apart only when they are different logins and neither was assigned before the claim. When one of them was already assigned, or the same login claims from two machines, that claim adds no assignee for the other to see, and both can exit 0. In those cases a GitHub claim is no safer than a Linear one, which reads the ticket first and can still race.
A short window also remains in which a partial claim's undo can remove the label of a claimer who was assigned after the undo's last read.

### GitLab

A GitLab workspace works on the plain issues of one project through the logged-in [GitLab CLI](https://gitlab.com/gitlab-org/cli); ttt runs `glab api` and never reads the token.
The token needs the `api` scope; with `read_api` only, reads work and every write fails naming the scope.

```bash
glab auth login --hostname gitlab.com
ttt init --source gitlab --project group/sub/skald -y
ttt init --source gitlab --project group/skald --in-progress-label "status: in progress" --in-review-label "status: in review" --canceled-label "status: canceled" -y
```

`--project` is the project path, nested groups included. `--key`, `--user`, and the label flags work as on GitHub; tickets are `SKALD-42`, where 42 is the issue's IID (the number GitLab shows), never its global id.
Every command takes `42`, `'#42'`, `SKALD-42`, `group/sub/skald#42`, or the issue URL.
Another project or host, a merge request (`!42` or its URL), an incident, and a work item are refused.

Statuses come from the issue as on GitHub, with one difference: a closed GitLab issue has no close reason, so a canceled issue is a closed one carrying the label `--canceled-label` names.
`ttt cancel` adds that label and closes the issue, and needs `source.gitlab.labels.canceled`; without it cancel refuses before any request. `ttt done` closes an issue and removes the mapped labels, and never reopens a canceled one.
`--priority`, `--estimate`, `--parent` (child items need GitLab's work-items API), and relations are refused.
`create -a <login>` and `assign` take a configured username and refuse one who is not a member of the project, whom GitLab would drop silently.
GitLab runs a line that starts with a [quick action](https://docs.gitlab.com/user/project/quick_actions/), such as `/close`, instead of posting it. A comment, description, or completion message with such a line is refused before anything changes: indent the line, or put it in backticks or a code fence.

The claim is the GitHub claim, with one change: GitLab's write sets the whole assignee list, so the claim reads the assignees just before it writes them with you added last.
On GitLab Free an issue keeps one assignee. Init reads the plan of the project's namespace and writes `source.gitlab.multi_assignee`; when GitLab does not show the plan, it writes `false`.
With one assignee, a claim of an issue assigned to someone else is refused before any write, and refused again when someone was assigned between the claim's label write and its assignee write, so a claim never replaces another person.
When `multi_assignee` is `true` but GitLab keeps only one assignee, the claim is refused, takes its label back, and names the key to set to `false`.

### GitHub and GitLab labels

Interactive init lets you bind an existing label, create one, or leave the status unmapped.
For non-interactive setup, pass `--create-labels` to use `status: in progress` and `status: in review`, or specify your own names:

```bash
ttt init --source github --repo owner/name --create-labels --json
ttt init --source gitlab --project group/name --create-labels --in-progress-label "Doing" --in-review-label "QA" --label-color "#61758a" --label-description "Team workflow" --json
```

`--label-color` and `--label-description` apply only to new labels; existing labels keep their spelling, color, and description.
Defaults for new labels are gray (`#ededed`) and a description of the status.
Use `--force` to rerun init over an existing workspace; labels already present are not created again.
GitLab's `--canceled-label` always names an existing label.

`--json` disables prompts and writes one success object to stdout: `source`, `host`, `repo` (GitHub) or `project` (GitLab), `user`, and `labels`.
Under `labels`, `in_progress`, `in_review`, and (GitLab only) `canceled` are `null` when unmapped, `{"name":"QA","action":"bound"}` for an existing label, or `{"name":"QA","action":"created","color":"#ededed","description":"Issues in review."}` for a new one.
Errors go to stderr with a nonzero exit code.

To change labels without rerunning init:

```bash
ttt label list --json
ttt label create "QA" --color "#61758a" --description "Ready for review"
ttt label bind in-review "QA"
ttt label edit "QA" --name "Review" --color 445566 --description "Awaiting review"
```

`list --json` returns an array of `{name,color,description}` objects; colors include `#`, and a missing description is an empty string.
`create` and `edit` use the workspace's CLI or token login and need permission to write labels at the forge.
`bind` verifies the label exists, then changes the mapping in this workspace only; it accepts `in-progress`, `in-review` (underscores also work), and on GitLab, `canceled`.
Renaming a label updates any matching status mapping in this workspace; rebind it in other workspaces that use the old name.

### Headless setup and forge auth

With `-y`, or when stdin is not a terminal, `ttt init` never prompts: a flag it still needs stops it with an error naming that flag.
For Trello, specify a board (`--team` or `--team-id`) and a member (`--user` or `--user-id`); an unknown or ambiguous selection stops setup and lists the choices.
To verify the selection without creating or changing a workspace, run `ttt init --source trello --team 'Product Board' --user alice --resolve --json` with `TRELLO_API_KEY` and `TRELLO_TOKEN` set.
The result contains `board` (`id`, `name`) and `member` (`id`, `username`, `fullName`).
Pass confirmed IDs to init or resolve with `--team-id=<id> --user-id=<id>`; these flags match IDs exactly, including case, and never fall back to names.
On GitHub and GitLab, `--repo` and `--project` default to the path of `git remote get-url origin` when that remote is on `--host`.

A forge workspace reaches its host in one of two ways, named in `local.toon` as `auth`, with no fallback from one to the other:

| `--auth` | How ttt reaches the forge | Token |
| --- | --- | --- |
| `cli` (default) | `gh api` or `glab api`, as the logged-in CLI (`gh auth login`, `glab auth login`) | Held by the CLI; ttt never reads it. |
| `token` | HTTPS to `api.github.com`, `<host>/api/v3`, or `<host>/api/v4` with a bearer token | Read at each request from the variable `--token-env` names (default `GH_TOKEN` or `GITLAB_TOKEN`), in the environment or the project's personal `.env`. |

```bash
GH_TOKEN=... ttt init --source github -y --auth token --token-env GH_TOKEN --in-progress-label "status: in progress" </dev/null
```

The token mode takes any bearer token: GitHub personal, fine-grained, and app installation tokens, and GitLab personal, project, and OAuth tokens.
A GitHub app installation token has no user, so init with one needs `--user <login>`: with `--user`, init skips reading the logged-in user. ttt then acts as the app on that login's behalf: comments and issues are the app's, and a claim assigns the login `--user` names. Add `--app-slug <slug>` (the app's `github.com/apps/<slug>`, saved as `source.github.app_slug`) so handoffs the app posts for teammates are trusted. A user token (personal or fine-grained) keeps claims and comments under your own name; installation tokens are not covered by the live check.
No flag takes a token value, since other processes can read a command line. `local.toon` stores the variable's name only, and the token never appears in output, an error, or a file.
`--auth token` with an empty variable stops init before any request; `--auth cli` stops it when the CLI is not logged in to the host.
With `auth: cli`, gh or glab runs without the token variables loaded from the project's personal `.env` and without the one `token_env` names, so it uses its own login; a token variable set in your own shell stays, since that is how you chose to run the CLI.

### Completion modes

These modes apply to Linear only.
Trello and local boards use simple completion: move the ticket to Done and comment with the commit.

| Mode | Result |
| --- | --- |
| `simple` | Move the ticket and its parent to Done; default without a QA team. |
| `strict_review` | Move the ticket to dev testing and its parent to QA testing. |
| `upstream_strict` | Move the ticket to Done and its parent to testing; without a parent, move the ticket directly to dev testing instead. Default with a QA team. |
| `upstream_not_strict` | Move the ticket to Done and its parent to testing; without a parent, there is no fallback. |

A ticket already in a completed status, such as Released, keeps it in every mode; a canceled or duplicate parent is not moved.

## Daily workflow

In Claude Code, use `/ttt:sync`, `/ttt:work-on next`, `/ttt:estimate MP-123 6`, and `/ttt:done`.
The corresponding CLI workflow is:

```bash
ttt sync
ttt claim next
ttt estimate MP-123 6
ttt done MP-123 --message 'Fixed the login redirect'
```

## Commands

Every command takes `--json` (one JSON document on stdout) and exits with a fixed code: see [Machine interface](./docs/machine-interface.md).

| Command | Purpose |
| --- | --- |
| [`init`](#ttt-init) | Set up a task source. |
| [`sync`](#ttt-sync) | Refresh the local cache. |
| [`claim`](#ttt-claim) (`work-on`) | Start work on tickets. |
| [`estimate`](#ttt-estimate) | Save an estimate in hours. |
| [`done`](#ttt-done) | Complete tickets. |
| [`status`](#ttt-status) | Read or change status. |
| [`show`](#ttt-show) | Look up or search issues. |
| [`comment`](#ttt-comment) | Post a comment. |
| [`comments`](#ttt-comments) | List recent comments or read one in full. |
| [`attachments`](#ttt-attachments) | Save files from a ticket or a single comment. |
| [`handoff`](#ttt-handoff) | Leave verified state for the next session. |
| [`declare`, `pickup`](#ttt-declare-and-ttt-pickup) | Update a worker’s risk declaration or read the latest one. |
| [`create`](#ttt-create) | Create an issue. |
| [`assign`](#ttt-assign) | Change the assignee. |
| [`edit`](#ttt-edit) | Update issue fields. |
| [`cancel`](#ttt-cancel) | Cancel an issue. |
| [`order`](#ttt-order) | Track a train batch. |
| [`migrate`](#ttt-migrate) | Move a ttt 3 board into the work store, or a local board to Linear. |
| [`skills` / `skill`](#ttt-skills--ttt-skill) | List or print bundled instructions. |
| [`config`](#ttt-config) | Inspect or change settings. |
| [`capabilities`](#ttt-capabilities) | Report what this ttt and the source can do. |

### `ttt init`

Initialize configuration in the current directory.

```bash
ttt init --help                                     # List setup options
ttt init --source linear --team ENG --user alice@example.com --labels Frontend,Backend
ttt init --source trello --team 'Product Board'      # Select a Trello board
ttt init --source local --team MP --yes              # Create a local board without prompts
ttt init --source github --repo owner/name -y        # Read a GitHub repo's issues through gh
ttt init --source gitlab --project group/name -y     # Read a GitLab project's issues through glab
ttt init --force                                    # Replace existing configuration
```

Use environment variables for credentials; the equivalent flags are `--api-key`, `--trello-key`, and `--trello-token`.
The local source also accepts `--email`, `--members`, `--team-name`, and `--statuses`.
The GitHub source takes `--repo`, `--host`, `--key`, `--in-progress-label`, and `--in-review-label`.
The GitLab source takes `--project` in place of `--repo`, the same flags, and `--canceled-label`.
Both forges take `--auth cli|token` and `--token-env <NAME>` (see [Headless setup and forge auth](#headless-setup-and-forge-auth)).
On Unix, ttt writes personal files with mode `0600`, including replacements. Keep `TTT_CONFIG_HOME` outside the checkout.

### `ttt sync`

Refresh `cycle.toon` from the configured source.

```bash
ttt sync                 # Fetch Todo and In Progress issues
ttt sync --all           # Include other statuses
ttt sync MP-123          # Fetch a specific issue (on Trello, the card's shortLink; on GitHub and GitLab, 42 or SKALD-42)
ttt sync --update        # Push local status changes before fetching
```

Sync filters by `current_user` in `local.toon` and by any configured labels; leave `current_user` empty for a team-wide sync unless using Linear OAuth, which requires an identity.
Effort estimates are preserved.
In remote mode each ticket takes its status from the source.
In local mode a local change that waits for `--update` (a claim, a review, a completion) stays until the source shows it applied or closes the ticket, even when someone moved the ticket at the source meanwhile; the next `sync --update` pushes it from where the source has it now.
A local status with nothing to push, such as blocked, stays until the source moves the ticket.
A ticket in progress or in review here stays in `cycle.toon` while it is open at the source, even when it left the filter.
So does a ticket whose push failed, or, in local mode, one whose local change `--update` has not pushed yet, so a later `sync --update` can still push it; a label in `exclude_labels` does not hide such a ticket while it is open at the source.
A ticket another command added or changed in any field while the sync ran, such as a claim or an estimate, also stays, and a field another command wrote meanwhile keeps that command's value.
[docs/specs/2026-11-29-sync-merge.md](docs/specs/2026-11-29-sync-merge.md) gives the merge rule.
Only `--update` writes to the source: in-progress goes to the in-progress status, in-review to the testing status, and completed to the done status, where remote-mode `ttt done` leaves it.
It reads each ticket at the source before it pushes, and what it reads decides: a change the source already shows is not pushed again, and a ticket closed there (done or canceled) is not reopened; its local change ends.
A ticket the source refuses keeps its local status and the other tickets still go; the sync then exits 3.
`ttt sync <id> --update` looks the ticket up first and pushes only that ticket.
A sync that fails, or a ticket the source does not have (exit 7), exits nonzero and leaves `cycle.toon` unchanged.
A local board writes directly to disk and has nothing to sync.
Sync also writes the [work store's records](#local-board) of the tickets it reads; `--json` reports what changed in `store`.

### `ttt claim`

Move tickets to in-progress; `ttt work-on` is an alias.

```bash
ttt claim                               # Select interactively
ttt claim MP-123 MP-124                  # Claim explicit IDs
ttt claim next 3 --dry-run               # Preview the top pending tickets
ttt claim MP-123 --order auto --project app  # Also record the ticket in a work order
```

Completed, canceled, in-review, and blocked tickets are reported and skipped.
In remote mode, claim reads each ticket at the source first, and the source decides, whatever the cache says.
For an unassigned Linear ticket or Trello card, `claim` sets the status and assignee in one write and reads both back before recording the claim.
It uses the first configured current user, refuses to write without that user’s source ID, and leaves existing assignees in place.
A ticket already in progress and assigned to you is a re-claim, even on a second machine using the same login.
`claim` reports “already yours”, sets `data.reclaimed` to `true` in `--json`, records the ticket locally, and exits 0 without writing to the source.
A ticket in progress there and not assigned to the current user, including an unassigned one, is refused, and nothing is claimed.
If an unassigned ticket in progress is yours, run `ttt assign <id> -a <your-user-key>` on Linear or join the card on Trello, then claim again.
A ticket in review, done, or canceled there is reported and not claimed, and claim exits 3 after claiming the others.
Before assigning a Linear ticket or Trello card, `claim` checks its status and assignees again and exits 8 without writing if either changed.
Someone can still change the ticket between that check and the write: neither source can make the write conditional on what `claim` read.
If the read-back shows another assignee, `claim` reports a conflict and exits 8.
A ticket the source refuses to move is left as it was, and claim exits 3.
An ID missing from the cache is fetched from the source and stored unless previewing; if an ID cannot be found at all, nothing is claimed.
In local mode a cached ticket is decided from the cache, and one fetched from the source follows the remote-mode rule above.
A later full sync removes cached tickets outside the cycle; `ttt done --from-remote` can still complete them.

`next` selects your pending tickets by priority. On a local board it takes only records the work store calls claimable (never a Backlog one, one waiting on another or blocked until later, one assigned to someone else, or one an sb session, device, or person holds): your own first, else unassigned ones, with you as the holder.
`--order` accepts an explicit order ID or `auto`, which uses the open order for `--project` (default: the directory holding `.ttt`) or opens the next one.
An order that cannot take the ticket is rejected before anything is claimed.
The ticket joins the order before the source moves, and a ticket the source refuses leaves the order again.

### `ttt estimate`

Save a human-effort estimate in hours in `cycle.toon`.

```bash
ttt estimate 2.5                            # Estimate the current in-progress task
ttt estimate MP-123 6 --note 'API pending'   # Save hours and an assumption
ttt estimate MP-123 --clear                  # Remove the estimate
```

Decimal hours are accepted; these are local estimates, not the source's estimate points.

### `ttt done`

Complete tickets using the configured completion mode.

```bash
ttt done                                     # Complete the sole in-progress task
ttt done MP-123 MP-124 --message 'Merged'    # Use one message for both tickets
ttt done MP-123 --from-remote                 # Bypass the cache or complete directly from Todo
ttt done MP-123 --commit 1a2b3c4 --repo ~/projects/app  # Record an earlier commit in another checkout
ttt done MP-123 --force                       # Complete a ticket a work order still holds
ttt done --list closes.json                   # Several tickets, each with its own commit and message
```

Without `--from-remote`, tickets must be in progress unless they qualify for a skip; `--from-remote` can complete a Todo ticket without an intermediate In Progress transition.
Without `--commit`, no commit is attached; `-m` posts just the completion message.
With `--commit`, Git reads the named commit from `--repo` or the current directory.

Options apply to every ID, and IDs repeated with different capitalization count once.
Every ID must resolve before any ticket moves; an unknown or ineligible ID aborts the batch before completion starts.
Tickets already done, or already at the testing status under `strict_review`, are reported and skipped.
Each ticket gets a result line; after validation, a failing ticket does not stop the rest, and any failure gives a nonzero exit code.
With `--message`, exit 0 means the completion comment exists at the source; if the status moved but the comment failed, `done` reports `the completion comment is missing` and exits 3, and a rerun posts the comment once.
Use [`ttt order`](#ttt-order) to close an entire train batch after merge.
On Linear, a parent that moves because its last open child closed is named on that child's result line.
If the source took the completion but reading it back failed, the ticket is reported as failed and the reason says it is done; run the same command again to finish.
A ticket canceled at Linear or on the local board is refused, as on GitHub and GitLab. If its work did land, reopen it with `ttt status <id> --set todo`, then close it.

`--list <file|->` reads a JSON array from a file or stdin, for tickets that each have their own commit, repository, or message:

```json
[
  { "id": "MP-123", "commit": "1a2b3c4", "repo": "apps/web", "message": "Fixed the redirect" },
  { "id": "MP-124", "message": "Shipped in 1.2.0" }
]
```

Only `id` is required; `repo` is relative to the current directory and defaults to it, and a `commit` needs a `message`, because the completion comment records it.
Each ticket is read at the source, as with `--from-remote`, so none needs a claim.
A malformed list, or one that names a ticket twice, exits 2 before anything changes.
After that each ticket stands alone: one that is unknown, held by a work order, or refused by the source is reported as failed, the rest still close, and the exit code is nonzero.
A ticket that a work order on this machine still holds (in progress or in review, the order not closed, a handed-off copy included) is refused before anything moves: the order's writer closes it after the merge with `ttt order close`. While an order file cannot be read, `ttt done` refuses too and names the file. `--force` completes it anyway, with a warning.

### `ttt status`

Show or change a ticket's status.

```bash
ttt status                        # Show the in-progress task
ttt status MP-123                 # Show a specific issue
ttt status MP-123 --set +1         # Advance one step
ttt status MP-123 --set blocked    # Mark it as blocked
```

`--set` accepts `+1`, `-1`, `+2`, or `-2` to move through `pending` → `in-progress` → `completed`, or those names to set the status directly.
Use `todo` or `done` to target the corresponding source status; `blocked` syncs to Linear if a blocked status is configured.
In remote mode a change the source refuses leaves the ticket as it was and exits 3.
Once the source takes a move back to a todo status, your claim on the ticket's [work-store record](#local-board) is given back; a record someone else holds keeps its holder.
On Linear and Trello, `ttt status <id> --set todo` also removes your assignment if `cycle.toon` on this machine records that `claim` added it.
Without that record, `ttt` keeps the assignees and tells you so.

### `ttt show`

Show issue details or search the local cache or source.

```bash
ttt show MP-123 --export                             # Export cached details as Markdown
ttt show --label frontend --priority 1                # Find urgent frontend issues
ttt show --remote --status Backlog --user me          # Find your assigned backlog tickets
ttt show --remote --any-cycle --creator me             # Find tickets you created across cycles
ttt show --remote --query "print layout" --status Done  # Search completed tickets by keyword
ttt show --remote --any-cycle --user any --status Todo --priority urgent,high --json
ttt show --remote --any-cycle --open                  # All your open tickets, In Review and Backlog too
ttt show --remote --query "map marker" --status Closed --limit 20  # GitHub or GitLab: closed issues, 20 at most
```

Remote searches default to the current cycle, configured assignee, and Todo/In Progress; `--status` and `--user` override their respective filters.
`--open` covers every open status, In Review and Backlog included; it needs `--remote` and goes with neither `--status` nor `--query`.
Use `--user me` for your tickets, `--user unassigned` for tickets without an assignee, or `--user any` to include both and everyone else’s tickets.
The result count names the assignee filter; without `--remote`, only cached tickets can match.
Separate multiple statuses or priorities with commas, as in `--status "Todo,In Progress"` or `--priority 1,2`; a ticket matches if it has any of them.
Commas separate labels too, but a ticket needs all of them: `--label bug,ui`.
Priorities are `0`/`none`, `1`/`urgent`, `2`/`high`, `3`/`medium`, and `4`/`low`; an invalid value exits 2.
Linear lists include due dates where set, child statuses, and open blockers in `--json`.
A warning and `data.truncated: true` mean the list or a ticket’s details hit a limit.

`--remote --query <text>` searches titles and descriptions at the source, regardless of cycle, status or assignee: on Linear across all teams in `config.teams`, on GitHub and GitLab in the configured repository or project, closed issues included. Trello and the local board refuse it.
GitHub's search index can lag a new or edited issue by a moment.
Add `--label`, `--status`, `--user`, `--priority` or `--creator` to narrow the results.
`--limit <n>` returns at most `n` tickets from a remote search and warns when more match.
If a `--status`, `--label` or `--user` name matches nothing at the source, `data.unmatched` in `--json` says so and lists the names there are.
`--creator` and `--any-cycle` require `--remote`; `--creator` is Linear-only and accepts `me`, an email, or a name.
With `--creator` and no `--user`, the search is not scoped by assignee.
`--status Backlog` lifts the remote cycle filter; `--any-cycle` has no effect on Trello, which has no cycles.
On a local board, `--remote` reads the board rather than the cache.

`ttt show <id> --remote --toon` prints one TOON document for programs: `ticket` (id, title, status, `state` open or closed, `priority`, labels, assignees, url, description) and `comments` (id, user, createdAt, body), oldest first, and `handoffs`, the comments' [handoff](#ttt-handoff) blocks, newest first.
Progress messages go to stderr, so stdout holds the document only.

### `ttt comment`

Add a comment to an issue at the source.

```bash
ttt comment MP-123 --message 'Fixed the layout bug'  # Comment on a named issue
ttt comment -m 'Still investigating'                 # Comment on the current task
```

One of `--message` and `--file` is required; without an ID, the command needs a current in-progress task.
`--file <path>` posts a file's text exactly, and `--file -` reads it from stdin, for bodies with newlines or code fences that shell quoting would mangle.

```bash
ttt comment SKALD-42 --file notes.md
printf '%s\n' "Line one" "Line two" | ttt comment SKALD-42 --file -
```

### `ttt comments`

Read the latest 10 comments on a ticket, newest first, without syncing or claiming it.
Each row shows the source's comment ID, author, local time with UTC offset, body length in Unicode code points, attachment count, and up to 80 characters of the first line.
`[handoff]` marks a handoff that `ttt pickup` recognizes as signed by the comment's author.

```bash
ttt comments MP-123                            # Latest 10
ttt comments MP-123 --before "$id" -n 5        # Five older than this comment
ttt comments MP-123 --show "$id"               # Header and exact body
ttt comments MP-123 --show last                # Newest comment
ttt comments MP-123 --show 'last~1' --toon     # Previous comment, as TOON
```

Use `--toon` on either form: `ticket` is the ticket ID, and `comments` holds the index rows or `comment` holds one full comment.
Use the last row's ID as the next page's `--before`; it is excluded from that page.

### `ttt attachments`

```bash
ttt comments MP-123 --show last --attachments ./files --toon  # Latest comment and its files
ttt attachments MP-123 --out ./files                         # Ticket body, attachment list, and all comments
ttt attachments MP-123 --comment "$id" --out ./files --toon   # Files from one comment
```

Ticket files go under `./files/ticket/`; each comment gets a directory named after its ID.
The index counts distinct recognized attachment references without downloading them.
Downloads use the workspace login for Linear uploads, GitHub attachments, GitLab project uploads, or Trello card files.
External URLs remain links; credentials never follow a redirect to another host.
On a local board, use relative links such as `[plan](attachments/plan.pdf)`: only regular files inside the workspace's `attachments/` directory can be copied.
Each download has a 50 MiB limit and a 30-second timeout. An unavailable file adds its URL and reason to `links`; the command still returns the comment and any files it could save.
For a private GitHub image, ttt can also use a matching signed image URL in the source issue or comment's authenticated HTML. If GitHub supplies none, the image stays a link.
Each output group has a `.ttt-attachments.json` manifest. On a repeated URL, ttt checks the saved file's size and SHA-256 before reusing it; it never overwrites a changed or unrelated file.
`--toon` returns the file manifest; without it, `comments --show` keeps the original body on stdout and writes the manifest to stderr.

### `ttt declare` and `ttt pickup`

Use `--risk` on `handoff` to report what the work changes and who would be affected by a failure.
Choose `light` for a change inside one module, `medium` for a shared contract or multiple modules, and `heavy` for a dependency, migration, permission, or other change on which the rest of the project relies.
The SHA must be the full `--head`; keep `scope` within 160 characters and give 1–6 signals of up to 80 characters each, separated by `; `.
If the project has a rating command, put `rated <tier> by <command>` first and explain a lower declaration in the next signal.

After another commit, even a review fix, use `declare` at the new head. If review widened the feature, say how in `scope`.
While an order file on this machine cannot be read, `handoff --risk` and `declare` refuse before anything is posted and name the file.

```bash
ttt declare SKALD-42 --risk "medium @ $HEAD40 | scope: checkout totals | signals: two payment routes" --dry-run --toon
# After confirmation, repeat with --digest <digest> --at <time> instead of --dry-run --toon.
ttt pickup SKALD-42 --toon
```

`pickup` reads at the source without claiming the ticket. Like `show <ticket> --remote`, it reports the latest declaration whose comment author signed it, whether from `handoff` or `declare`.
The TOON document includes `risk` when present; plain `show` uses the last synced comments.

### `ttt handoff`

Leave a ticket's verified state on the issue for the next session, which may run on another machine without this one's `.ttt`: one comment with a short summary (the next step, the blockers) and a fenced `toon ttt-handoff` block.
It posts only what you previewed, and only once.

```bash
# 1. Preview: checks every value and prints the comment, its digest, and its time; posts nothing
ttt handoff SKALD-42 --branch feat/skald-42 --head 2b3c4d5 \
  --next 'Merge after the review' --reviewed-head 2b3c4d5 --review 'P0/P1=0' \
  --tests 'bun test tests/unit/lib @ 2b3c4d5 = pass' --pr 51 --dry-run
# 2. Post that comment: the same arguments with the preview's digest and time
ttt handoff SKALD-42 ... --digest 4f1c2a9b0e7d3c58 --at 2026-11-30T10:00:00+08:00
```

Each value is checked before the preview, and one that fails is refused, never posted as reported: `--head` must be `origin/<branch>` after `git fetch origin <branch>` (run it in the branch's checkout); `--reviewed-head` (with `--review`) and each `--tests` commit must be that head or an ancestor of it, and a test's result `pass` or `fail`; `--pr` must be an open pull request (GitLab: merge request) of this repo, not a fork, whose head branch is `--branch`; `--order` must be a work order on this machine that holds the ticket.
A post needs `--digest` and `--at` from the preview and refuses when the comment built from the arguments differs from the one previewed. `--dry-run --toon` prints `digest`, `at`, and the exact comment in `comment[1]{body}`.
A rerun with the same ticket, head, next step, and risk declaration posts nothing.
`--blocker <text>` and `--tests` repeat; `--next` and each blocker are one line. A value that keeps the block from reading back as written is refused: reword it.

`--release` gives your claim back before the post: it takes off your assignment, reads the issue again, and takes off the in-progress label only when nobody else is assigned, then reads it once more. A refused release posts nothing; if the release worked and the post then fails, the command exits 3: preview again without `--release`.
It is refused on a ticket you are not assigned to (before anything posts), on a source without a mapped in-progress label, and on a ticket a work order on this machine carries: hand the order off with `ttt order export <id> --handoff` instead. While an order file cannot be read, `--release` refuses too and names the file.

`ttt show <id> --remote --toon` lists the issue's handoff blocks under `handoffs`, newest first.
A block's `by` is your identity at the source: your login on GitHub and GitLab, your configured email on Linear, Trello, and the local board, where the comment's author is the configured user with the comment's author id. Only a block whose comment author is its `by` (case-insensitive) counts; with a GitHub app installation token (`auth: token`, init with `--user`), a comment by the app's bot counts too, but only when `source.github.app_slug` (init `--app-slug <slug>`) names the app and GitHub records the comment as posted through that app by `<slug>[bot]`; without the setting, no app counts. A block anyone else posted is ignored: it is not listed and does not mark a handoff as posted.

### `ttt create`

Create an issue at the source and add it to the local cache.

```bash
ttt create                              # Answer interactive prompts
ttt create --title 'Fix login' --description 'Redirect repeats' --assignee alice --priority 2 --label Bug --status Todo --no-interactive
ttt create --title 'Write regression test' --parent MP-123 --estimate 3  # Create a child with points
ttt create --item L-3                   # A ticket from work-store record L-3, bound to it
```

`--title` is required with `--no-interactive`; use a configured user key for `--assignee`, `0`–`4` for `--priority`, and commas between labels.
Trello rejects `--parent`; source estimate points are for Linear and the local board.
`--item` takes the record's title and body as defaults; a record already bound, ended, offered to sb sessions, or missing is refused before anything is created, and so is `--item` on a local board.

### `ttt assign`

Change an issue's assignee.

```bash
ttt assign MP-123 --assignee alice   # Use a configured user key
ttt assign MP-123                    # Select a user interactively
ttt assign --assignee alice          # Reassign the current task
```

An unknown user key fails; without an issue ID, the command needs a current task.

### `ttt edit`

Update an existing issue's fields or add relations.

```bash
ttt edit MP-123                        # Edit interactively
ttt edit MP-123 --title 'Fix redirect' --description 'Login loops' --priority 2 --label Bug,Frontend --no-interactive
ttt edit MP-123 --estimate 3 --blocks MP-124 --blocked-by MP-120 --related MP-125  # Set points and add relations
```

Without an ID, edits apply to the current task.
`--label` replaces existing labels. A name missing from the config is skipped with a warning; add `--strict-labels` to look it up at the source and refuse the edit if it is not there either.
Relation flags add links and take comma-separated IDs.
Trello does not support relations or source estimate points.

### `ttt cancel`

Move an issue to the source's canceled status.

```bash
ttt cancel MP-123          # Confirm before canceling
ttt cancel MP-123 --yes    # Skip confirmation
```

The issue ID is required, and the command fails if it cannot find a canceled status at the source or the source is Trello.
Declining confirmation exits successfully without making changes.

### `ttt order`

A work order is one TOON file per train batch.
It tracks tickets from claim to Done, including their branches, MRs, heads, reviews, and test runs.
Use it when tickets share an integration branch and must close together after merge.

```bash
# Coordinator: collect tickets, record evidence, and hand off in the train MR
ttt claim MP-1 --order auto --project app
ttt order set app/2026-11-11-a MP-1 --branch feat/mp-1 --mr '!812' --head 1a2b3c4 \
  --review 'P0/P1=0' --tests 'bun test scripts/x = pass'
ttt order review app/2026-11-11-a MP-1
ttt order train app/2026-11-11-a --branch agent-train/2026-11-11-a --mr '!900'
ttt order seal app/2026-11-11-a --gated-head 5d6e7f8
ttt order export app/2026-11-11-a --handoff --to-pr 900   # into the train MR's description

# Integrator: import before closing the merged batch
ttt order import --from-pr 900
ttt order close app/2026-11-11-a --merged 9a8b7c6 --version v1.2.0 --dry-run
ttt order close app/2026-11-11-a --merged 9a8b7c6 --version v1.2.0
```

| Subcommand | Purpose |
| --- | --- |
| `open` | Open a project order; use `--reviewer` to record its reviewer. |
| `list` | List orders; `--all` includes closed orders. |
| `show` | Show an order; `--toon` prints the stored data. |
| `set` | Record ticket metadata and append test runs. |
| `review` | Move tickets to testing; `--status` overrides the destination. |
| `train` | Record the train branch and MR. |
| `seal` | Stop taking tickets and record the gated head; requires each ticket in review to have a head and a review on it, unless `--force`. |
| `drop` | Exclude a ticket with `--reason`; `--notice` prints a return notice. |
| `rework` | Send a ticket back to in-progress within the order. |
| `return` | Hand tickets back with their history. |
| `carry` | Bring tickets and their history into another order (`--to`, `--from`, `--text`). |
| `export` | Print a transferable block; `--handoff` makes the local copy read-only; `--to-pr <n>` (GitHub, GitLab) also writes it into that pull or merge request's description. |
| `import` | Read a handed-off order or a return notice (`--id`, `--force`, `--returns`, `--order`); `--from-pr <n>` reads the order from a pull or merge request's description. |
| `reclaim` | Take back the pen if the order came back without an export. |
| `close` | Complete the batch after merge. |

A train ticket is closed by the order's current writer after the merge (`ttt order close`); the coordinator only confirms it closed, and `ttt done` refuses it while the order holds it.
See [Work orders](./docs/work-orders.md) for the full rules and command arguments.

### `ttt migrate`

Move a ttt 3 board into the work store (ttt 4), or a local board into a Linear team.

```bash
ttt migrate --to-store               # .ttt/local into the work store
```

`--to-store` turns each issue into a work-store record and keeps its ID (`GAM-1` stays `GAM-1`; numbering continues). In a store sb's pool made first, the store keeps its own prefix and each board ID stays a former ID that still names its record. Comments, assignees, blocked-by links, estimates, priorities, labels, and the board's statuses go over; `.ttt/local` is renamed `.ttt/local.migrated`. A rerun after a failure creates only the issues not yet in the store.

```bash
ttt migrate --to linear --dry-run    # Plan only; no writes
ttt migrate --to linear --team ENG   # Migrate to the chosen team
ttt sync                             # Refresh the cache from Linear
```

Linear credentials are required; use `--team` with a key, name, or ID when credentials can see multiple teams.
Issues keep their status (same name, otherwise first status of the same type), labels (created if missing), priority, estimate, parent, comments (with original author and date in the text), and blocks/related relations.
Assignees are matched by email, then by an unambiguous name; unmatched users leave their issues unassigned.
The plan reports what is not transferred: estimates off the team's scale, cycles, creator, and started/completed/canceled dates.

Each step is journaled with its destination ID before it is sent, so interrupted runs can resume without duplicates and send local edits as updates.
A lock prevents concurrent migrations.
Only after success do configuration, cached tasks, and work orders switch to Linear IDs. The journal is `migration-linear.toon` in the personal folder; the board's live records stay in the work store, bound to their Linear issues.
A run records `.ttt/migration.toon` before it reads anything, and refuses to start while a command that writes is running (each holds a lease in `.ttt/leases/` while it runs); while that file exists, every command that writes tickets, work orders, the board, or the configuration refuses, `ttt init` included, so none acts on one ticket under two IDs. In 3.21 and later, the file identifies a plan held in your personal directory. After a crash, `ttt migrate --to linear` verifies that plan against the workspace and journal before resuming. Before a plan is recorded, nothing of the switch is written: a run stopped by Ctrl+C or SIGTERM removes the file itself, and one a killed run left can be rerun or removed safely, as the refusal says.

**Interrupted before upgrading to 3.21?** Older versions kept the switch plan in the workspace. A plan from Git cannot prove who created it, so 3.21 will neither execute it nor remove it. Recover a trusted backup of the original workspace taken after the interruption, including its ignored `.ttt` directory. Check that `.ttt/local/migration-linear.toon` names the expected Linear team. Use the same ttt version that started the migration there: check `ttt --version`, run `ttt migrate --to linear`, and confirm the journal has `finished_at` and `.ttt/migration.toon` is gone. Upgrade the recovered workspace only after those checks. If you cannot establish the backup's origin, do not run the prior version against the plan.
Reading commands still run.
An order still working a ticket missing from the board blocks migration rather than leaving an ambiguous ID.

### `ttt skills` / `ttt skill`

List or print skill instructions bundled with the installed CLI.

```bash
ttt skills                                          # List skills, pages, and CLI version
ttt skill managing-linear-tasks                     # Print the main instructions
ttt skill managing-linear-tasks orders-coordinator   # Print the coordinator page
ttt skill managing-linear-tasks orders-integrator    # Print the integrator page
```

The CLI reads `bundled-skills/<name>/index.md` or `<page>.md` inside the installed package, not from the working directory.

### `ttt config`

Inspect or change configuration.

```bash
ttt config show      # Show configuration; ttt config does the same
ttt config status    # Set Todo, In Progress, Done, and testing mappings
ttt config filters   # Set included and excluded labels
ttt config teams     # Select teams
ttt config paths --json  # Resolved project, config, local, env, cache and cycle paths
```

### `ttt capabilities`

Report what this ttt and the workspace's source can do, for a program to check before it relies on a command.

```bash
ttt capabilities          # Version, features, sources, and the source's capabilities
ttt capabilities --toon   # The same as one TOON document
```

It reads the installed version and workspace settings without contacting the source or writing files.
`--toon` prints `ttt` (the version), `features` (`capabilities`, `show-toon`, `comment-file`, `comment-read`, `attachments`, `handoff`, `json`, `risk-declaration`, `work-store`, `create-item`, `list-fields`, `source-search`, `done-list`, `strict-labels`, `quick-action-guard`), `sources`, and `workspace`: the source, its project, key, and `auth` on a forge, and its capabilities (`claims`, `reviews`, `cancels`, and the rest). Outside a workspace, `workspace` is `null`.

## Configuration

### Project and personal files

```text
.ttt/
├── project.toon    # Optional: settings shared through Git
├── cache.toon      # Label IDs and metadata (ignored)
├── cycle.toon      # Cycle cache and local effort estimates
├── orders/         # Work orders: <project>/<code>.toon
├── output/         # Downloaded attachments
└── local.migrated/ # A ttt 3 board after ttt migrate --to-store
```

`ttt init` asks once whether to make `project.toon` available to commit. It recommends sharing, but does not stage or commit anything. Without a terminal, settings stay private unless you pass `--share-project`. Use `--no-share-project` to decline. Every other file under `.ttt/` stays ignored, including leases and orders; the local board is in the work store, outside the checkout.

The shared file names the source, forge host and repository or project, key, team or board IDs, status and label mappings, completion mode, status source, and QA teams. Sharing from a public repository can disclose Linear team or Trello board IDs. Init warns if the remote is public or its visibility cannot be verified.

On Linux and macOS, personal settings live under `$XDG_CONFIG_HOME/ttt` (default `~/.config/ttt`); on Windows, under `%APPDATA%\ttt`. `TTT_CONFIG_HOME` overrides either location. Each project gets `projects/<hash>/`, keyed by the main checkout's real path as the disk spells it, read from files without running `git`: registered Git worktrees and submodule checkouts reuse the main (super)project's folder, but a separate clone does not, nor does a submodule whose checkout holds its own `.ttt/` (its worktrees share its folder). Its `work/` folder is the work store. Settings ttt 3 kept under another key move there once. `config.toon` holds users and private source data, plus project settings if sharing is off. `local.toon` holds `current_user`, authentication mode, token variable name, sharing choice, and the confirmed target. The optional `.env` sits alongside them. Personal files use mode `0600` and their directory `0700` on Unix; Windows uses inherited ACLs.

After cloning, run `ttt init` to set up your identity and credentials for the displayed target. Headless setup for a custom forge also needs `--host`. Changing the tracked target blocks network access until you confirm it again with `ttt init`. An existing `.ttt/config.toon`, `local.toon`, and `.env` still work until you migrate with `ttt init --share-project`. Git-tracked personal files are refused. Confirm the target when prompted, or name the repository, project, team or board explicitly in headless mode (include `--host` for a custom forge). The old files stay ignored. For integrations, `ttt config paths --json` returns the actual paths, including this legacy fallback.

### Environment variables

| Variable or option | Purpose |
| --- | --- |
| `LINEAR_API_KEY` | Personal Linear key; takes precedence over OAuth. |
| `LINEAR_ACCESS_TOKEN` | Linear OAuth access token; used if no API key is set. |
| `LINEAR_CLIENT_ID` | Linear OAuth app ID; used with the secret if neither credential above is set. |
| `LINEAR_CLIENT_SECRET` | Secret for the Linear OAuth app. |
| `LINEAR_OAUTH_SCOPE` | App token scope; default: `read,write`. Use the same scope everywhere the app is used. |
| `LINEAR_OAUTH_TOKEN_CACHE` | Token cache path; default: `$XDG_STATE_HOME/team-toon-tack/linear-oauth-<hash>.json`, with `~/.local/state` as the state directory if unset. |
| `LINEAR_TTT_USER` | OAuth identity (email, config key, or Linear ID) if `current_user` is unset. |
| `TRELLO_API_KEY` | Required Trello API key. |
| `TRELLO_TOKEN` | Required Trello authorization token. |
| `GH_TOKEN`, `GITLAB_TOKEN` | Forge token for `auth: token`; another name is set with `--token-env`. Unused with `auth: cli`. |
| `TOON_DIR` | Override the settings directory; otherwise use the nearest ancestor's `.ttt`, or `.ttt` in the current directory if none is found. |
| `TTT_ACTOR` | Work-order writer; default: `<current_user>@<hostname>`. |
| `--dir` / `-d` | Override `TOON_DIR`; use `--dir` with `create`, `edit`, and `comment`, where the global `-d` is not recognized. |

### Linear, Trello, local board, GitHub, and GitLab concepts

| Concept | Linear | Trello | Local board | GitHub | GitLab |
| --- | --- | --- | --- | --- | --- |
| Container | Team | Board | Team key in `board.toon` | One repository | One project |
| Task | Issue | Card | `issues/<KEY>-<n>.toon` | Issue (`<KEY>-<number>`; pull requests refused) | Plain issue (`<KEY>-<IID>`; merge requests, incidents, and work items refused) |
| Status | Workflow state | List | Status with a type | Open/closed and mapped labels | Open/closed and mapped labels, canceled included |
| Tag | Label | Label | Label | Label | Label |
| Sprint | Cycle | Not supported | `current_cycle` (optional) | Not supported | Not supported |
| Parent | Parent issue | Not supported | `parent` | Sub-issue (`create --parent`) | Not supported |
| Relations | Blocks / related | Not supported | `relations` | Not supported | Not supported |

## License

[MIT](./LICENSE)
