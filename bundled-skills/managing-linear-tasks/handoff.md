---
description: Handoffs (ttt handoff) - leave verified evidence, blockers, and the next step on a ticket for a session on another machine, preview first, post only on the user's confirmation.
---

# Handoffs

A handoff is one comment on the ticket that lets a fresh session, possibly on another machine without this `.ttt`, the transcript, or sb, finish the work.
It holds verified evidence, blockers, and the next step only.

## Rules

- **Preview, show, confirm, then post.** Run `ttt handoff ... --dry-run`, show the user the comment it prints, and post only after the user confirms. Never post in the background, from a todo replay, or after a compaction.
- **Only verified values.** ttt checks each value before the preview and refuses one that fails. Do not work around a refusal by leaving the value out of the flags and writing it into `--next` or `--blocker` as "reported": fix the cause (push the branch, rerun the test on the head) or leave the value out.
- **Post what was previewed.** The post repeats the preview's arguments with its `--digest` and `--at`; a changed argument is refused, so preview again.
- **Worker risk.** On projects that request it, include `--risk '<light|medium|heavy> @ <sha40> | scope: <what changes for whom> | signals: <signal>; <signal>'`. The SHA must equal `--head`. After every new commit (including review fixes), preview and confirm `ttt declare <ticket> --risk '<new line>'`; update the scope when review widened the feature. `ttt pickup <ticket>` reads the latest signed declaration.
- **Retries.** A rerun with the same ticket, head, next step, and declaration posts nothing; that is not an error.

## Commands

Run in the checkout of the work branch.

```bash
# Preview: prints the comment, its digest, and its time; posts nothing
ttt handoff SKALD-42 --branch feat/skald-42 --head <sha> --next 'Merge after the review' \
  --reviewed-head <sha> --review 'P0/P1=0' \
  --tests 'bun test tests/unit/lib @ <sha> = pass' \
  --blocker 'CI runner is down' --pr 51 --dry-run
# After the user confirms: the same arguments, plus the preview's digest and time
ttt handoff SKALD-42 ... --digest <digest> --at <at>
```

| Flag | Checked against |
| --- | --- |
| `--head` | `origin/<branch>` after `git fetch origin <branch>` |
| `--reviewed-head` (with `--review`) | the head or an ancestor of it |
| `--tests "<cmd> @ <sha> = pass\|fail"` | the sha is the head or an ancestor; repeatable |
| `--pr <n>` | an open pull request (GitLab: merge request) of `--branch`, in this repo, not a fork |
| `--order <id>` | a work order on this machine that holds the ticket |

`--next` and each `--blocker` are one line; a value that keeps the block from reading back is refused, so reword it.
`--dry-run --toon` prints one TOON document: `digest`, `at`, and the exact comment in `comment[1]{body}`.

## Releasing the claim

`--release` gives your claim back before the post: your assignment comes off, and the in-progress label too when nobody else is assigned. Use it when another session will pick the ticket up. A refused release posts nothing; if the release worked but the post failed, preview again without `--release` and post that.
It is refused on a ticket you are not assigned to, on a source without a mapped in-progress label, and on a ticket a work order on this machine carries: hand the order off with `ttt order export <id> --handoff` instead.

## Picking up

`ttt show <id> --remote --toon` lists the ticket's handoffs under `handoffs`, newest first. Before continuing from one, check that its `head` is still `origin/<branch>`; if the branch moved, the evidence describes an older head.
A block's `by` is your identity at the source: your login on GitHub and GitLab, your configured email on Linear, Trello, and the local board, where the comment's author is the configured user with the comment's author id. Only a block whose comment author is its `by` (case-insensitive) counts; with a GitHub app installation token (`auth: token`, init with `--user`), a comment by the app's bot counts too, but only when `source.github.app_slug` (init `--app-slug <slug>`) names the app and GitHub records the comment as posted through that app by `<slug>[bot]`; without the setting, no app counts. A block anyone else posted is ignored: it is not listed and does not mark a handoff as posted.
