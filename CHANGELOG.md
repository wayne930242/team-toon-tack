# Changelog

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
