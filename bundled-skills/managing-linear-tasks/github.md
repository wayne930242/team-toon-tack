---
description: GitHub issues (source github): init through gh, ticket id forms, label-mapped statuses, the claim proof and its refusals, and what is refused.
---

# GitHub issues

A workspace whose `config.toon` has `source: { type: github }` works on the issues of one repository through the logged-in GitHub CLI.
ttt runs `gh api`; it never reads or prints the token.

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

`ttt estimate 42 3` sets 3 hours on `SKALD-42`; one number alone (`ttt estimate 3`) is the current ticket's hours.

## Statuses

Statuses come from the issue: `Open`, the mapped in-progress and in-review labels (in review wins), `Closed`, and `Not planned` (closed as not planned or duplicate).
Moving a ticket adds the target's label, removes the other mapped label, then opens or closes the issue.
`ttt done` closes as completed and `ttt cancel` as not planned; an issue closed as not planned is never reopened: `ttt done` on it fails and says so.
An issue with several assignees is yours when you are among them.

## What a repo without mapped labels can do

`sync`, `show`, `create`, `comment`, `assign`, `edit`, `done`, and `cancel` work.
`claim`, `status --set in-progress`, and `order rework` refuse naming `source.github.labels.in_progress`; `status --set in-review` and `order review` refuse naming `source.github.labels.in_review`.
They refuse before any request, and list the repo's labels. Ask the user which existing labels stand for In Progress and In Review; never create one with `gh label create` yourself.
A mapped label the repo lacks is refused the same way, at the command.

## Claiming

`ttt claim SKALD-42` reads the issue, adds the in-progress label, adds you as an assignee (others stay), and reads it again.
Exit 0 means that read showed the label, you, and no new assignee besides you.
A ticket already in progress and assigned to you is a re-claim: nothing is written.

| Exit 1 says | What happened | What to do |
| --- | --- | --- |
| `is already <label> (assigned to X)` | Someone holds it | Pick another ticket; do not retry |
| `contested by <login>` | Another machine claimed it at the same moment; your assignment was taken back, the label stays | Leave it to them; if both backed off, ask the user |
| `GitHub did not keep <login> as an assignee` | GitHub dropped you (no access to the repo); the label was taken back | Ask the user for repo access |
| `the "<label>" label is gone` | Someone took the label off meanwhile; your assignment was taken back | Check the issue at GitHub before claiming again |
| `no label stands for In Progress` | No label mapped | See the previous section |

The proof tells claimers apart only when they are different logins and neither was assigned before the claim.
A ticket already assigned to someone else, or one login on two machines, can give two exit-0 claims, as on Linear: before claiming one that is assigned to another person, ask the user.
A partial claim's undo can, in a short window, remove the label of a claimer assigned after its last read; if a ticket you hold loses its label, run `ttt claim` again.

## Writing

- `ttt create -t "..." -a <login> -l bug` matches `gh issue create -a <login> -l bug`; a login the repo cannot assign is refused, since GitHub would drop it silently. `--parent SKALD-1` makes a sub-issue, refused where sub-issues are unavailable.
- `ttt comment SKALD-42 -m "..."`, `ttt done SKALD-42 -m "..."` (one completion comment, also across reruns), `ttt cancel SKALD-42 --yes`.
- `ttt edit -l` sets the other labels and keeps the status label.
- Refused: `--priority`, `--estimate` (GitHub has no such fields), `--blocks`, `--blocked-by`, `--related`, and `ttt config teams|filters|status` (Linear only).

## Failures

- gh missing: install it from https://cli.github.com, then `gh auth login --hostname <host>`.
- gh not logged in: the message names `gh auth login --hostname <host>`.
- A repo this login cannot read fails the command naming the repo; it is never reported as "not found".
- 401, 403, 429, and 5xx answers fail the command (`GitHub API error (<status>)`); only a 404 on an issue reads as "not found".
