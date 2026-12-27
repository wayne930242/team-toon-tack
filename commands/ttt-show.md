---
name: ttt:show
description: Show issue details or search issues from local cycle data
arguments:
  - name: issue-id
    description: Issue ID to show (e.g., MP-624)
    required: false
  - name: label
    description: Filter by label; of several comma-separated names a ticket needs every one
    required: false
  - name: status
    description: "Comma-separated statuses (e.g., 'Todo,In Progress')"
    required: false
  - name: user
    description: "Assignee: email, 'me', 'unassigned', or 'any' for all"
    required: false
  - name: priority
    description: "Comma-separated priorities, e.g. 'urgent,high' or '1,2'"
    required: false
  - name: remote
    description: Read from the source; with one issue ID, show its details and comments
    required: false
  - name: query
    description: Search titles and descriptions, closed tickets included. Needs remote; Linear, GitHub or GitLab
    required: false
  - name: creator
    description: "Filter by creator ('me', email, or name). Needs remote; Linear only"
    required: false
  - name: any-cycle
    description: Search outside the current cycle. Needs remote
    required: false
  - name: export
    description: Output as markdown format
    required: false
---

<law>
YOU MUST execute the `ttt show` command using the Bash tool.
DO NOT read cycle.toon directly — the CLI handles formatting and filtering.
DO NOT simulate or fabricate issue data.
</law>

# /ttt:show — Show Issues

## Execution

Build the command from arguments and run it.
For a keyword search, pass the entire query as one shell-quoted argument to `--query`.

```bash
ttt show {{ issue-id }} \
  {{ "--label \"" + label + "\"" if label }} \
  {{ "--status \"" + status + "\"" if status }} \
  {{ "--user " + user if user }} \
  {{ "--priority " + priority if priority }} \
  {{ "--query <quoted-text>" if query }} \
  {{ "--creator " + creator if creator }} \
  {{ "--any-cycle" if any-cycle }} \
  {{ "--remote" if remote }} \
  {{ "--export" if export }}
```

### Common Examples

```bash
ttt show                                    # List all local issues
ttt show MP-624                             # Show specific issue
ttt show MP-624 --remote                    # Show fresh details and comments
ttt show MP-624 --export                    # Export as markdown
ttt show --label frontend                   # Filter by label
ttt show --status "In Progress" --user me   # My in-progress issues
ttt show --remote --user any --priority urgent,high  # Everyone's and unassigned issues
ttt show --export                           # Export all as markdown
ttt show --remote --status Backlog --creator me   # Backlog tickets I created
ttt show --remote --status Backlog --user me      # Backlog tickets assigned to me
ttt show --remote --any-cycle --creator me        # My tickets in any cycle
ttt show --remote --query "print layout" --status Done  # Matching completed issues
```

## Full CLI Reference

```
Usage: ttt show [issue-id] [options]

Arguments:
  issue-id              Optional. Show specific issue (e.g., MP-624)

Options:
  --remote              Read from the source; with one issue ID, show its details and comments.
  --export              Output as markdown format
  --label <names>       Filter by label; of several comma-separated names a ticket
                        needs every one
  --status <names>      Comma-separated status names
  --user <who>          me, unassigned, any (all), or an email substring
  --priority <values>   Comma-separated: 0/none, 1/urgent, 2/high, 3/medium, 4/low
  --creator <who>       Filter by creator ("me", email, or name). Needs --remote,
                        Linear only. Without --user, the assignee scope is lifted
  --any-cycle           Search outside the current cycle. Needs --remote
  --open                Every open status, Backlog and In Review too. Needs --remote;
                        not with --status or --query
  --query <text>        Search titles and descriptions at the source (Linear: all configured
                        teams; GitHub, GitLab: the repository or project).
                        Needs --remote; no default cycle, status or assignee filter.
  --limit <n>           At most n tickets; warns when more match. Needs --remote
```

`--status Backlog` implies `--any-cycle`. `--creator` and `--any-cycle` fail
without `--remote` instead of being ignored, and `--creator` fails on Trello.

## After Execution

Present the output to the user. If `--export` was used, the output is markdown-formatted and can be used as context.

## Error Handling

| Error | Solution |
|-------|----------|
| `No cycle data found` | Run `ttt sync` first |
| `Issue not found` | Try `ttt show <id> --remote` or `ttt sync <id>` |
| `LINEAR_API_KEY not set` | Required for `--remote`; ask user to set it |
