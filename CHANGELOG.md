# Changelog

## 4.5.1

- Linear now syncs through the same engine as Trello, GitHub and GitLab. No change in what `ttt sync` does or prints.
- Linear 現在和 Trello、GitHub、GitLab 共用同一套同步程式。`ttt sync` 的行為與輸出不變。

## 4.5.0

- `ttt done` and `ttt handoff --release` refuse while a work order file on this machine cannot be read, name the file and change nothing. Before, they went on as if no order held the ticket, and could close or release one a train still carried. `ttt done --force` still completes it, with a warning. `ttt handoff --risk` and `ttt declare` now refuse before they post instead of after.
- 本機有工單檔讀不出來時，`ttt done` 和 `ttt handoff --release` 會拒絕，指出是哪個檔案，並且什麼都不改。先前會當成沒有工單持有這張票而繼續執行，可能把還在列車上的票結案或釋出。`ttt done --force` 仍可完成，並印出警告。`ttt handoff --risk` 和 `ttt declare` 現在會在貼出前就拒絕，不再等貼出後才失敗。
- A file in the orders folder whose name ttt could never have written, such as `2026-12-28-a copy.toon` or `._2026-12-28-a.toon`, is skipped. Before, one such copy stopped every `ttt order` command that lists orders.
- 工單資料夾裡若有 ttt 不可能寫出的檔名，例如 `2026-12-28-a copy.toon` 或 `._2026-12-28-a.toon`，現在會略過。先前只要有一個這樣的副本，所有會列出工單的 `ttt order` 指令都會停下。
- ttt now requires `@toon-format/toon` 2.3.1 or later. Version 2.1.0 cannot read the empty lists 2.3.1 writes, so an install that still had it refused such order files. A handoff text with `[2]:` in it no longer has to be reworded.
- ttt 現在需要 `@toon-format/toon` 2.3.1 以上。2.1.0 讀不懂 2.3.1 寫出的空清單，仍裝著舊版的環境因此會拒絕這類工單檔。交接文字裡有 `[2]:` 時，也不必再改寫。
- On Linear, `ttt done` reports a parent as moved only when Linear moved it. When Linear refuses, `upstream_strict` now falls back to the testing status, as it does for any parent that cannot move.
- 在 Linear 上，母票真的移動了，`ttt done` 才會說它已移動。Linear 拒絕移動時，`upstream_strict` 現在會改用測試狀態，和其他無法移動母票的情況相同。
- `ttt done` keeps every comment and attachment of a Linear ticket in `cycle.toon`, not only the first 50 of each.
- `ttt done` 會在 `cycle.toon` 保留 Linear 票的所有留言和附件，不再各只留前 50 筆。
- `ttt order close` records a Linear ticket already in another status of type completed, such as “Released”, as `completed` here instead of `pending`.
- Linear 上的票若已處於其他「completed」類型的狀態（例如「Released」），`ttt order close` 現在會在本機記為 `completed`，不再記成 `pending`。
- On Linear, `ttt show --remote --toon` reports a ticket marked Duplicate as `closed`, and in `ttt show --remote` lists such a ticket no longer counts as an open blocker.
- 在 Linear 上，`ttt show --remote --toon` 會把標為 Duplicate 的票列為 `closed`；`ttt show --remote` 的清單也不再把這種票算成未結的阻擋票。
- Without `status_transitions` in the config, a Trello card in a “Testing” list now syncs as `in-review`. `ttt sync --update` sends a review to your `dev_testing_status`, or else to “Testing” where the source has that status; with neither, the review stays local. On Linear, “Testing” used to come before `dev_testing_status`.
- 設定檔沒有 `status_transitions` 時，Trello 上位於「Testing」清單的卡片，同步後現在是 `in-review`。`ttt sync --update` 會把審查中的票送到你設定的 `dev_testing_status`；沒設定時，來源有「Testing」這個狀態才送過去；兩者都沒有時，審查狀態只留在本機。在 Linear 上，先前「Testing」會排在 `dev_testing_status` 前面。
- A `status_source` that ttt does not know, such as `Local`, now means `local` to `ttt sync` as well. `claim`, `status` and `done` already read it that way, and the next sync undid their change.
- `status_source` 若是 ttt 不認得的值（例如 `Local`），`ttt sync` 現在也視為 `local`。`claim`、`status` 和 `done` 原本就這樣解讀，但下一次同步會把它們的變更還原。

## 4.4.1

- `ttt sync` ends local work on a ticket the source closed, on every source. A GitHub or GitLab issue closed as not planned no longer keeps its local claim and fails each `ttt sync --update` with exit 3, and `--update` no longer reopens a Linear ticket marked Duplicate. The run says “closed there; not pushed” and exits 0. The ticket's work-store record ends at that sync too.
- 來源已關閉的票，`ttt sync` 會結束本機的工作，各來源都一樣。GitHub 或 GitLab 上以「不處理」關閉的 issue，不再保留本機的領取，也不再讓每次 `ttt sync --update` 以結束代碼 3 失敗；`--update` 也不再重新開啟 Linear 上標為 Duplicate 的票。執行時會顯示「closed there; not pushed」，結束代碼為 0。該票的 work-store 紀錄也在這次同步結束。
- On Linear, a cached ticket in any status of type completed, such as “Released”, now syncs as `completed` instead of `pending`.
- 在 Linear 上，快取的票若處於任何「completed」類型的狀態（例如「Released」），同步後現在是 `completed`，不再變回 `pending`。
- `ttt sync <id>` and `ttt done` find a Linear ticket that search has not indexed yet, instead of exiting 7. When the parent is the one missing from search, `ttt done` now moves it too.
- Linear 的搜尋還沒收錄某張票時，`ttt sync <id>` 和 `ttt done` 現在也找得到，不再以結束代碼 7 結束。若搜尋缺的是母票，`ttt done` 現在也會一併移動它。
- `ttt done` leaves a Linear ticket that is already in any status of type completed where it is, in every completion mode. It still posts the message, and for a ticket claimed here it still moves the parent. Before, a “Released” ticket went to Done, and `strict_review` or `upstream_strict` could send even a Done one back to testing.
- Linear 上已處於任何「completed」類型狀態的票，`ttt done` 不論完成模式都不再改變它的狀態；說明照樣張貼，在本機領取的票也照樣移動母票。先前「Released」的票會被改成 Done，`strict_review` 和 `upstream_strict` 還可能把已是 Done 的票退回測試狀態。
- On Linear, `ttt claim`, `ttt order review` and `ttt order close` no longer move a ticket marked Duplicate, and `ttt done` no longer moves a parent that is canceled or a duplicate. A duplicate sub-issue no longer holds its parent back.
- 在 Linear 上，`ttt claim`、`ttt order review` 和 `ttt order close` 不再移動標為 Duplicate 的票，`ttt done` 也不再移動已取消或標為 Duplicate 的母票。標為 Duplicate 的子票不再擋住母票。
- A commit link and a `git fetch` error no longer show a token that stands before an encoded `@` (`%40`), after a slash in the password, or in the query string of the `origin` URL.
- `origin` 網址中的權杖若在編碼過的 `@`（`%40`）之前、密碼的斜線之後，或在查詢字串裡，現在也不會出現在 commit 連結和 `git fetch` 的錯誤訊息中。
- On GitLab, `/promote`, `/remove_epic`, `/spent` and the other quick actions its documentation leaves out are refused as well. A code fence indented by up to three spaces now counts as one.
- 在 GitLab 上，`/promote`、`/remove_epic`、`/spent` 等官方文件沒列出的快速操作現在也會拒絕。縮排三個空格以內的程式碼區塊現在也算程式碼區塊。

## 4.4.0

- `ttt show --remote --query` now searches GitHub and GitLab issues by title and description, closed ones included, and combines with `--status`, `--label` and `--user`. The forge does the filtering where it can. Check `ttt capabilities` for `source-search`.
- `ttt show --remote --query` 現在也能搜尋 GitHub 和 GitLab issue 的標題與描述，包括已關閉的 issue，並可搭配 `--status`、`--label` 和 `--user`；能由平台篩選的條件都交給平台處理。可用 `ttt capabilities` 確認是否支援 `source-search`。
- `ttt show --remote --limit <n>` caps a list and says when more match. In `--json`, `data.unmatched` names a status, label or assignee the source does not have; on Linear, `--query` checks the names too.
- `ttt show --remote --limit <n>` 限制清單筆數，還有其他符合的票時會提示。`--json` 的 `data.unmatched` 會指出來源沒有的狀態、標籤或負責人；Linear 的 `--query` 也會檢查這些名稱。
- `ttt show --label bug,ui` lists tickets that have both labels. `--remote --open` lists every open status, In Review and Backlog included.
- `ttt show --label bug,ui` 會列出兩個標籤都有的票。`--remote --open` 會列出所有未結狀態的票，包括 In Review 和 Backlog。
- `ttt done` refuses a ticket canceled at Linear or on the local board instead of turning it into Done. Reopen it with `ttt status <id> --set todo` first if its work did land.
- 票若已在 Linear 或本機看板上取消，`ttt done` 會拒絕，不再改成 Done。如果工作其實已經完成，先用 `ttt status <id> --set todo` 重新開啟。
- `--json` tells more about each write: `done` adds `title`, `commented` and `localOnly` per ticket, and `comment` and `edit` add `title`. On Linear, `show <id> --remote` adds `ticket.teamConfigured`.
- `--json` 會提供更多寫入結果：`done` 的每張票新增 `title`、`commented` 和 `localOnly`，`comment` 和 `edit` 新增 `title`。在 Linear 上，`show <id> --remote` 新增 `ticket.teamConfigured`。
- `ttt done --list <file|->` closes several tickets, each with its own commit, repository and message, whether or not anyone claimed them. One failure does not stop the others. Check for `done-list`.
- `ttt done --list <file|->` 一次結案多張票，每張各附 commit、儲存庫和說明，沒人領過的票也可以；一張失敗不影響其他票。可確認是否支援 `done-list`。
- `ttt done` names the Linear parent that moved with its last child (`tickets[].parent` in `--json`).
- 最後一張子票結案時若連帶移動了 Linear 母票，`ttt done` 會寫出該母票（`--json` 的 `tickets[].parent`）。
- `ttt edit --strict-labels` refuses an edit whose `-l` names an unknown label. Without it, the label is still skipped with a warning.
- `ttt edit --strict-labels` 遇到 `-l` 指定不存在的標籤時會拒絕修改；不加時仍會略過該標籤並警告。
- The commit link in a completion comment no longer carries the user, password or token of the `origin` URL, and it now works for remotes with credentials and for `ssh://` ones. An error from `git fetch` leaves them out too. If you ran `ttt done --commit` from a checkout whose HTTPS remote holds a token, check those comments and replace the token.
- 完成留言裡的 commit 連結不再帶有 `origin` 網址中的帳號、密碼或權杖；遠端網址含憑證或使用 `ssh://` 時，連結現在也能開啟。`git fetch` 的錯誤訊息同樣會去掉憑證。若你曾在 HTTPS 遠端含權杖的 checkout 執行 `ttt done --commit`，請檢查那些留言並更換權杖。
- On GitLab, `create`, `edit`, `comment` and `done` refuse text with a line that starts with a quick action such as `/close`, which GitLab would run. Indent the line, or put it in backticks or a code fence. Check for `quick-action-guard`.
- 在 GitLab 上，文字若有以 `/close` 這類快速操作開頭的行，GitLab 會直接執行，因此 `create`、`edit`、`comment` 和 `done` 會拒絕；請把該行縮排，或放進反引號或程式碼區塊。可確認是否支援 `quick-action-guard`。
- When the source closed a ticket but reading it back failed, `ttt done` says the ticket is done and keeps its title, parent and `commented` in the result.
- 來源已結案、但讀回失敗時，`ttt done` 會寫明票已結案，結果也會保留標題、母票和 `commented`。

## 4.3.0

- On a second machine with the same login, `ttt claim` reports “already yours” and sets `data.reclaimed: true` rather than counting the ticket as a new claim.
- 在另一台機器用同一帳號重新領票時，`ttt claim` 會顯示「already yours」並回傳 `data.reclaimed: true`，不計入新領的票。
- On Linear and Trello, `claim` checks for a competing assignment just before writing and reports conflicts with exit 8. Returning a ticket to Todo removes only the assignment that this machine recorded adding at claim time.
- 在 Linear 和 Trello 上，`claim` 會在寫入前再查一次負責人，發現衝突時結束代碼為 8。退回待辦時，只會解除這台機器記錄為領票時新增的指派。
- `ttt show` accepts `--user any`, multiple statuses, and priorities by name or number (`--priority urgent,high`). Linear filters and returns tickets by page, including child statuses, open blockers and due dates in `--json`. A partial result warns and sets `data.truncated`. Check `ttt capabilities` for `list-fields`.
- `ttt show` 支援 `--user any`、多個狀態，以及用名稱或數字指定的優先度（例如 `--priority urgent,high`）。Linear 會先篩選再分頁回傳，`--json` 包含子票狀態、未結的阻擋票號及到期日。資料不完整時會顯示警告，並將 `data.truncated` 設為 `true`。可用 `ttt capabilities` 確認是否支援 `list-fields`。
- `ttt claim` now assigns unassigned Linear tickets and Trello cards in the same write that moves them to In Progress, then verifies both changes. It never takes over an unassigned ticket already in progress.
- `ttt claim` 領取未指派的 Linear 票或 Trello 卡片時，會一次寫入負責人和進行中狀態，再讀回兩者確認。已在進行中但未指派的票不會自動改派。

## 4.2.3

- On Linux, and on WSL2 above all, a corrected system clock no longer lets a second process take the lock of a work-store record that another process still holds (`@weihung1017/work-store` 0.2.3). Update every tool that shares the store, sb included: two processes that both run an older version can still take each other's lock.
- 在 Linux 上（尤其是 WSL2），系統時鐘校正後，另一個行程不會再拿走仍有人持有的工作存放區紀錄鎖（`@weihung1017/work-store` 0.2.3）。共用同一個存放區的工具都要更新，包括 sb：兩個都跑舊版的行程仍可能互相拿走對方的鎖。

## 4.2.2

- `ttt status <id> --set todo` (also `pending`, or a step back to it) now gives your claim on the ticket's work-store record back once the source took the move, so sb's `pool claim` and other sessions can take it. The record's cached status is refreshed, and a record that ended when its ticket closed is open again. A record someone else holds keeps its holder.
- `ttt status <id> --set todo`（以及 `pending`，或退回該狀態的步進）在來源接受變更後，現在會一併歸還你在工作存放區紀錄上的認領，讓 sb 的 `pool claim` 和其他工作階段可以接手。紀錄快取的狀態會更新；因票關閉而結束的紀錄會重新開啟。由他人持有的紀錄維持原持有者。

## 4.2.1

- `ttt show <id> --remote --toon` and `ttt pickup <id> --toon` now include the source priority in `ticket.priority` (`data.ticket.priority` with `--json`), including `0` when no priority is set.
- `ttt show <id> --remote --toon` 和 `ttt pickup <id> --toon` 現在會在 `ticket.priority` 回傳來源的優先序（加上 `--json` 時為 `data.ticket.priority`），未設定時回傳 `0`。

## 4.2.0

- A bound ticket’s `remote.cache.mine` is `true` when any assignee is one of your configured identities and `false` when all assignees are other people. An unassigned ticket has no `mine` field. Refreshing a record replaces the previous value. For Trello, ttt matches assignees by board member ID and stores that ID in `remote.cache.assignee`. Sync no longer creates records for cards assigned only to other members.
- `ttt capabilities` now lists `work-store` and `create-item` so callers can check for bound ticket records and `ttt create --item` before using them.

## 4.1.0

- In a Linear, GitHub, GitLab or Trello workspace the work store keeps a record of each remote ticket ttt hands over, bound to it: `remote` names the source, target and id, with the creation time and a cache of the status, its kind, priority and assignee as last read (work-store spec phase 4). Every write goes through the store's ops and ownership check: the binding, refresh, end and reopen are the `sync` writer's, a claim, a hand to you and a return are `ttt`'s. A record an sb session or another device holds keeps its holder, and work sb offers to named sessions is never seen or bound.
- `ttt sync` refreshes the record of every ticket it reads, ends it (done or dropped) when the ticket closed, reopens it when the ticket is open again, and gives a Todo ticket that is yours or unassigned a record when it has none. It binds the records sb's pool migrated with a ticket (`ext.sb.ticket`). It reopens only a record that ended because its ticket was read closed (one sb finished stays done), and a read older than the record's last one changes nothing. A full sync also reads at the source the tickets the store still holds open that it did not read, so one closed outside the filter ends its record: up to 20 per sync, those last read over 6 hours ago, the longest unread first. `--json` reports the changes in `store`.
- `ttt claim` records you as the holder of the ticket's record (made if missing, reopened if it had ended); another person's claim is handed to you.
- `ttt done` and `ttt order close` end the record of a completed ticket (one stopped at the testing status keeps it open), making one if missing so `ticket:` waits are reached. `ttt cancel` drops it, also when an sb session or device holds it; sb tells the holder. In local mode `ttt done` leaves the record until the sync that reads the ticket closed.
- `ttt done`, `ttt order close`, `ttt cancel` and `ttt handoff` refuse (exit 3) a ticket whose work-store record is bound to another source or a target outside the binding, before anything changes.
- `ttt handoff` binds the ticket's record; with `--release` your claim on it goes back to open, in the todo status when the release took the in-progress label off.
- `ttt create` gives the new ticket a record when it is yours or unassigned. `ttt create --item <record>` binds an existing record to the new ticket instead, keeping its uid and its `item:` waiters; the record's title and body are the defaults, and a missing, bound, ended or offered record, a store with no binding yet, or a local board is refused before anything is created.
- A store write that fails after the source moved is reported on stderr; the command's result and exit code stand.
- Tickets read from Linear, GitHub and GitLab carry their status kind and creation time; Trello cards their creation time and board, so a card on a QA board binds to that board, and a ticket outside the store's binding is skipped.

## 4.0.0

- **Breaking:** the local board lives in the work store (`@weihung1017/work-store`), `<configHome>/projects/<key>/work/`, one record per issue, shared by every worktree of the project and by sb's pool. The board's statuses, labels, team name and cycle are `store.json` `ext.ttt.board`; the team key is the store's alias prefix. `.ttt/local` is no longer read or written.
- **Breaking:** every local-board command refuses (exit 3) while `.ttt/local` holds a ttt 3 board, and the message names `ttt migrate --to-store`. That command moves the board into the store by the work-store spec's mapping: ids kept as aliases in a new store (the next one continues the numbering) or as former ids in a store sb's pool made first, Todo assignees as `for {user}`, started issues held by their assignee (else the creator, else the configured user), done and canceled ones with `ended` from `completed_at`/`canceled_at`, else `updated_at`, else `created_at`; each record's last change time is the issue's `updated_at`; comments as notes with their ids and authors, blocked-by as `item:` waits. It runs under the store lock. `.ttt/local` becomes `.ttt/local.migrated`; a rerun creates only the issues not yet in the store, and still keeps their ids when the store holds only this board's records.
- **Breaking:** the personal folder is keyed by the store's project root, read from files without running `git`: a submodule checkout and its worktrees use the superproject's folder, unless the submodule's main checkout holds its own `.ttt/` (a separate workspace, with its own folder and store, which its linked worktrees share), and the path case is the disk's. `config.toon`, `local.toon` and `.env` kept under ttt 3's key move to the new folder once.
- **Breaking:** local-board writes go through the store's ops and ownership check.
  - `ttt claim` takes a ticket for you: one assigned to someone else, blocked by an open one, or blocked until a later time is refused with the reason. `ttt status --set in-progress` starts a ticket for its assignee, else for you.
  - A done or canceled ticket's title, description, priority and estimate take no edits until it is reopened (`ttt status <id> --set todo`); its labels, and its status name within the same kind, still change.
  - A ticket an sb session or another device holds can only be canceled through ttt (sb tells its holder). Its title, description, priority, estimate, assignee and status kind cannot change through ttt; labels and the status name within the started kind (In Progress, In Review) still can.
  - A started ticket keeps a holder: unassigning it is refused, and reassigning it hands the claim to the new assignee.
- On the local board a move the store has no single transition for (Backlog → In Progress, Done → In Progress or Canceled, In Progress → Backlog) runs as one write of several steps under the record's lock: no other writer sees it half-moved, and a refused step writes nothing and names itself. A Todo or Backlog ticket moves to Done in one step, without being started.
- The status shown for a local record is the stored status only while its type matches the record's state; otherwise the board's default status for that state, so a record sb's pool claimed shows the started status and one it returned the todo status.
- **Breaking:** work sb offers to named sessions (a record with `local.reach`) is invisible to every ttt command: it is not on the board, not given out by `claim next`, and cannot be shown, changed or canceled through ttt, by alias or uid. A record waiting on it shows the wait as "other work", and the wait is reached when that work ends.
- `ttt claim next` on the local board hands out only records the store calls claimable: never a Backlog one, one waiting on another record, one blocked until later, one assigned to someone else, or one a session, device or person holds. Your own come first, else unassigned ones, and the claim records you as the holder.
- Tickets in `--json` output carry `link`: `item:<uid>` for a local record, `ticket:<id>` for a remote ticket (`ref` stays a forge ticket's place). The envelope stays `v: 1`.
- Every workspace has a work store. In a Linear, GitHub, GitLab or Trello workspace, `local:<alias>`, a record's uid, or a store alias names a local record, and `show`, `comment`, `assign`, `edit` and `cancel` act on it. `ttt init`, `ttt sync` and `ttt migrate` write the store's binding (the Linear team and its QA teams by key, the forge repo or host/project, the Trello boards) and remote keys; a local prefix equal to a remote key moves to `L`, every local record is renumbered under it, and its old id is kept as a former alias (`local:<old id>` still finds it).
- `ttt migrate --to linear` reads the board from the store, keeps its journal and lock in the personal folder, and after the switch binds the live records to their Linear issues.
- **Breaking:** finish a `ttt migrate --to linear` that ttt 3 started (its journal and lock are in `.ttt/local`) with ttt 3 before upgrading: ttt 4 looks for them in the personal folder and does not see them.
- `ttt config paths` also prints `store`, the work store's folder. Cached tickets whose labels an older ttt wrote as the string `"[]"` read as a list again, and `ttt migrate --to-store` rewrites them.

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
