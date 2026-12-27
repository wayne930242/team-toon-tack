---
description: GitHub and GitLab issues (source github, gitlab): init through gh or glab, ticket id forms, label-mapped statuses, the claim proof and its refusals, and what is refused.
---

# GitHub and GitLab issues

Check the source with `ttt capabilities`. A GitHub workspace takes issues from one repository; a GitLab workspace takes plain issues from one project. Each uses its configured CLI login or token.
ttt runs `gh api` or `glab api`; it never reads or prints the token.
Everything below is GitHub's; [GitLab](#gitlab) lists what differs there.

## Setup

```bash
gh auth login --hostname github.com     # once, if 'gh auth status' says you are not logged in
ttt init --source github --repo wayne930242/skald -y
ttt init --source github --repo owner/name --in-progress-label "status: in progress" --in-review-label "status: in review" -y
```

- `--repo owner/name` is required with `-y`; one repo per workspace.
- `--key` sets the ticket key; the default is the repo name upper-cased without punctuation (`skald` → `SKALD`).
- Suggest existing or new names for `--in-progress-label` and `--in-review-label` and confirm them with the user. Pass `--create-labels` only when they choose creation; a missing name otherwise stops init. Without explicit names that flag uses `status: in progress` and `status: in review`. Optional `--label-color` and `--label-description` apply to new labels only. `--json` reports each binding as `created`, `bound`, or `null` if unmapped.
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
They refuse before any request, and list the repo's labels. Use `ttt label list --json` to see the choices. Once the user confirms, `ttt label bind in-progress|in-review <name>` maps an existing label; `ttt label create <name>` creates one before binding. To change a name, color or description, use `ttt label edit <name> --name <new>`, `--color <hex>`, or `--description <text>`.
A mapped label the repo lacks is refused the same way, at the command.

## Claiming

`ttt claim SKALD-42` reads the issue, adds the in-progress label, adds you as an assignee (others stay), and reads it again.
Exit 0 means that read showed the label, you, and no new assignee besides you.
A ticket already in progress and assigned to you is a re-claim: nothing is written.

| A failed claim says | Exit | What happened | What to do |
| --- | --- | --- | --- |
| `is already <label> (assigned to X)` | 8 | Someone holds it | Pick another ticket; do not retry |
| `contested by <login>` | 8 | Another machine claimed it at the same moment; your assignment was taken back, the label stays | Leave it to them; if both backed off, ask the user |
| `GitHub did not keep <login> as an assignee` | 3 | GitHub dropped you (no access to the repo); the label was taken back | Ask the user for repo access |
| `the "<label>" label is gone` | 3 | Someone took the label off meanwhile; your assignment was taken back | Check the issue at GitHub before claiming again |
| `no label stands for In Progress` | 3 | No label mapped | See the previous section |

Exit codes: the table in docs/machine-interface.md.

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

## GitLab

```bash
glab auth login --hostname gitlab.com   # once; the token needs the api scope
ttt init --source gitlab --project group/sub/skald --in-progress-label "status: in progress" --in-review-label "status: in review" --canceled-label "status: canceled" -y
```

What differs from GitHub:

- `--project <path>` (nested groups included) instead of `--repo`. The project's members are its users.
- A ticket is `<KEY>-<IID>`: the number GitLab shows, never the issue's global id. `group/sub/skald#42` and `https://gitlab.com/group/sub/skald/-/issues/42` resolve too.
- Refused as tickets: a merge request (`!42`, `.../-/merge_requests/42`): "is a merge request"; an incident or a work item: "ttt tickets are plain issues".
- A closed GitLab issue has no close reason, so canceled is a label: `ttt cancel` needs `source.gitlab.labels.canceled` (refused naming it otherwise) and adds that label and closes the issue. `ttt done` never reopens a canceled one.
- Text with a line that starts with a quick action (`/close`, `/assign @x`) is refused before any write, since GitLab would run it: indent the line, or put it in backticks or a code fence.
- `--parent` is refused: GitLab child items need the work-items API.
- A login who is not a member is refused by `create -a`, `assign`, and `claim`, before any write.
- A token without the `api` scope fails every write saying "lacks the api scope"; reads still work.

Claims follow the same proof. GitLab's assignee write replaces the whole list, so ttt reads the assignees right before writing them back with you added last.
`source.gitlab.multi_assignee` says whether an issue keeps several assignees; init reads it from the namespace's plan (`false` when GitLab does not show it, as on Free).

| A failed claim says (GitLab only) | Exit | What happened | What to do |
| --- | --- | --- | --- |
| `this forge keeps one assignee: claiming would replace them` | 3 | The issue is assigned to someone else, or someone was assigned during the claim; nothing of theirs was replaced | Pick another ticket, or ask the user whether to take it over at GitLab |
| `GitLab kept one assignee ... set source.gitlab.multi_assignee to false` | 3 | The config says several, the project keeps one; the claim took its label back | Set the key to `false`, then claim again |
| `cannot be assigned in <project>` | 3 | You are no member of the project | Ask the user for membership |
| `glab is not logged in to <host>` | 5 | No token, or one GitLab refused | Ask the user to run `glab auth login --hostname <host>` |

## Work orders on pull and merge requests

A train's work order can live in its pull or merge request description: `ttt order export <id> --handoff --to-pr <n>` (coordinator) and `ttt order import --from-pr <n>` (integrator); see `ttt skill managing-linear-tasks orders-coordinator` and `orders-integrator`.
A PR number is taken here because it names a pull request, not a ticket; an issue, another repo, or another host is refused.
`export --to-pr` refuses from a handed-off copy and over the PR's block of another order or a newer revision: import that block, or ask its writer.
