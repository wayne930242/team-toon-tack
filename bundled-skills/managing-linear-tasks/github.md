---
description: GitHub issues (source github, read-only preview): init through gh, ticket id forms, what reads and what is refused.
---

# GitHub issues (read-only preview)

A workspace whose `config.toon` has `source: { type: github }` reads the issues of one repository through the logged-in GitHub CLI.
ttt runs `gh api`; it never reads or prints the token.
This release reads only: every command that would write to GitHub refuses with "GitHub writes arrive in the next release" before any request.

## Setup

```bash
gh auth login --hostname github.com     # once, if 'gh auth status' says you are not logged in
ttt init --source github --repo wayne930242/skald -y
ttt init --source github --repo owner/name --in-progress-label "status: in progress" --in-review-label "status: in review" -y
```

- `--repo owner/name` is required with `-y`; one repo per workspace.
- `--key` sets the ticket key; the default is the repo name upper-cased without punctuation (`skald` → `SKALD`).
- `--in-progress-label` and `--in-review-label` name labels the repo already has. Init never creates a label, and refuses a name the repo lacks, listing its labels.
- `--user <login>` sets you; the default is gh's logged-in login. Users are matched by login, not email.

## Ticket ids

A ticket is `<KEY>-<number>`, for example `SKALD-42`. Every command also takes:

| Input | Resolves to |
| --- | --- |
| `42`, `'#42'` (quote it: `#` starts a shell comment), `skald-42` | `SKALD-42` |
| `wayne930242/skald#42`, `https://github.com/wayne930242/skald/issues/42` | `SKALD-42` |

Refused, before anything is read or written:

- another repo or another host: "SKALD workspaces take wayne930242/skald on github.com only";
- a pull request or merge request (`.../pull/42`, `!42`, or a number GitHub answers as a pull request): "is a pull request; ttt tickets are issues".

## What works

- `ttt sync`: open issues assigned to you (all of them with no `current_user`), pull requests left out, comments included. `ttt sync SKALD-3` syncs one issue; a failed lookup changes nothing.
- `ttt show`, `ttt show SKALD-3`, `ttt show 3 --remote`, `ttt show --remote` (the repo's issues for you).
- `ttt status` without `--set`, `ttt estimate` (local only).

Statuses come from the issue: `Open`, the mapped in-progress and in-review labels (in review wins), `Closed`, and `Not planned` (closed as not planned or duplicate).
An issue with several assignees is yours when you are among them.

## What is refused in this release

`claim`, `done`, `comment`, `create`, `assign`, `edit`, `cancel`, `status --set`, `sync --update`, and `ttt order review|rework|return|close`, and `ttt config teams|filters|status` (Linear only).
For now, write with `gh` itself: `gh issue create --repo owner/name -a <login>`, `gh issue comment`, `gh issue close`.

## Failures

- gh missing: install it from https://cli.github.com, then `gh auth login --hostname <host>`.
- gh not logged in: the message names `gh auth login --hostname <host>`.
- A repo this login cannot read fails the command naming the repo; it is never reported as "not found".
- 401, 403, 429, and 5xx answers fail the command (`GitHub API error (<status>)`); only a 404 on an issue reads as "not found".
