# team-toon-tack

`ttt` syncs Linear, Trello, a local board, or GitHub or GitLab issues into `.ttt/cycle.toon` and carries train batches in work orders. See README.md for commands and configuration.

## Check before a commit

`bun run type`, `bun run lint`, and `bun test`: the release workflow runs the same three. A change to `claim`, `done`, `status`, `sync`, or `ttt order` also reruns `node docs/state-models/run.mjs`; when a verdict moves, update the spec and its `configs.mjs` in the same change.

## Where things live

| Path | Purpose |
|------|---------|
| `bin/cli.ts` | CLI entry point |
| `scripts/*.ts` | Command implementations |
| `scripts/lib/adapters/` | The source seam (Linear, Trello, local board, GitHub, GitLab); a provider rule goes here, not in a command |
| `scripts/lib/adapters/forge/` | What the forges share: the `gh api` transport, ticket id parsing and refusals, statuses from labels, the claim protocol (`claim.ts`) |
| `live/` | Live checks against real GitHub (`bun live/github.live.ts --slice <n>`) and GitLab (`bun live/gitlab.live.ts --slice <n>`, glab logged in or a token with the api scope; `GITLAB_HOST` picks a self-managed host), and the pi-team-work acceptance scenario (`bun live/acceptance.live.ts`, needs tmux and `~/projects/pi-team-work`); not shipped, checked by `bunx tsc -p live` |
| `scripts/lib/ticket-state.ts` | What a ticket's state means: closed, done, local status, kind, mine, writes the source. Commands and adapters ask it; `scripts/source-routing.test.ts` fails on a second copy |
| `scripts/lib/sync/` | `ttt sync`: one engine (`run.ts`) for every source. A source gives it a port (`adapter.ts` for Trello and the forges, `linear.ts`): reads, the status write and wording, never a phase |
| `scripts/lib/order/` | Work orders: model, store, transfer, the block in a PR or MR description (`pr-store.ts`), close |
| `scripts/lib/handoff/` | `ttt handoff`: the `toon ttt-handoff` block, its checks against git and the forge, the claim release (H1) |
| `bundled-skills/` | Skill text printed by `ttt skill <name>`; `skills/` holds only stubs |
| `docs/state-models/` | TLA+ models of the ticket, cache, auth, and order lifecycles |

## Rules

- Credentials (`LINEAR_API_KEY`, `LINEAR_CLIENT_SECRET`, `TRELLO_API_KEY`, `TRELLO_TOKEN`) live in the environment or `.ttt/.env`. Never print one or commit `.ttt/`: each grants write access to the team's tracker.
- Change `README.md` and `README.zh-TW.md` together in one commit, and the `docs/work-orders*.md` pair likewise, with matching sections, headings, code blocks, and tables.
- Biome with tabs, TypeScript strict, named exports, `type` imports.
