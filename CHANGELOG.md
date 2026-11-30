# Changelog

## 3.20.0

- Trello: non-interactive setup requires a matching board and member. Use `ttt init --source trello --team <board> --user <member> --resolve --json` to verify their identities without writing a workspace. Pass confirmed IDs with `--team-id` and `--user-id` to match them exactly.

- GitHub and GitLab: `ttt init --create-labels` creates missing in-progress and in-review labels and binds those already present. Interactive setup offers both choices. Use `--label-color` and `--label-description` for newly created labels, and `--json` for the result.
- `ttt label list [--json]`, `create`, `edit`, and `bind` manage repository or project labels without reinitializing the workspace. GitLab also supports binding its canceled status. Ticket commands still do not create labels.
