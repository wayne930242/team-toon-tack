# 機器介面

繁體中文 | [English](./machine-interface.md) · [回到 README](../README.zh-TW.md)

適用 `ttt` 3.22.0 以後的版本。`ttt capabilities` 的 features 會列出 `json`。
使用 `declare`、`pickup` 或 `handoff --risk` 前，先確認 features 也列有 `risk-declaration`。

從 4.2.0 起，使用共用工作池的工單整合前，先確認 `features` **同時列有** `work-store` 和 `create-item`。`work-store` 表示 ttt 會寫入已綁定的工單紀錄：讀取工單時，只要任一受指派者符合目前使用者的任一身分，`remote.cache.mine` 就是 `true`；若全部都是別人，就是 `false`；無人受指派時則沒有這個欄位。若已指派的工單最後由 4.1.0 讀取，也不會有 `mine`，必須重新讀取才能判定歸屬。`create-item` 表示支援 `ttt create --item <uid>`，可將既有紀錄綁定到新工單，保留原本的 uid。

## 全域 `--json`

每個指令都接受 `--json`，放在命令列任何位置皆可。

- stdout 只有一份 JSON 文件，後面接一個換行。
- 其餘輸出（進度、表格、警告、說明文字）一律寫到 stderr。
- 指令不會提問；見[提問](#提問)。
- 結束碼依照[結束碼表](#結束碼)。

不加 `--json` 時輸出不變，只有結束碼改依此表。

## 外層格式

成功：

```json
{"v":1,"command":"claim","ok":true,"data":{}}
```

失敗：

```json
{"v":1,"command":"claim","ok":false,"error":{"code":"not_found","message":"Issue MP-9 not found in local data.","details":{"id":"MP-9"}}}
```

| 欄位 | 型別 | 意義 |
|------|------|------|
| `v` | `1` | 外層格式版本 |
| `command` | string | 指令名稱；`order`、`config`、`label` 帶子指令（`order close`、`config show`、`label create`）；`work-on` 記為 `claim` |
| `ok` | boolean | 結束碼為 0 時是 `true` |
| `data` | object | `ok` 為 `true` 時，指令的結果（見[各指令](#各指令)） |
| `error.code` | string | [結束碼表](#結束碼)中的一個代碼 |
| `error.message` | string | 失敗原因，與文字模式印出的相同 |
| `error.details` | object | 選填。指出失敗位置的欄位（`id`、`prompt`、`available` 等） |
| `error.details.result` | object | 指令失敗前已完成部分工作時才有：它原本會回傳的 `data` |

## 結束碼

文字模式與 `--json` 模式相同。

| 結束碼 | `error.code` | 意義 |
|--------|--------------|------|
| 0 | 無 | 成功 |
| 1 | `internal` | 內部錯誤；未預期的例外 |
| 2 | `usage` | 不認得的指令、選項或值；缺少參數；`config.toon` 無效 |
| 3 | `refused` | 規則拒絕這次變更：來源沒有這項能力、工單階段不允許、來源沒有接受寫入（下列以外的 HTTP 4xx，例如 400、405、422；Linear 回 `success=false`） |
| 4 | `needs_confirmation` | 這一步需要提問；問題放在 `details.prompt` |
| 5 | `auth` | 憑證缺少、被拒或過期（HTTP 401 或 403）；forge CLI 不存在或未登入 |
| 6 | `network` | 追蹤系統的 API 失敗或連不上：HTTP 5xx、408、429，連線錯誤，forge CLI 沒有收到回應 |
| 7 | `not_found` | 票、工單、使用者、團隊、標籤、狀態、檔案或 cycle 資料不存在（HTTP 404 或 410） |
| 8 | `conflict` | 狀態過期或有人爭用：另一個寫入者、鎖、較新的副本、預覽已變（HTTP 409 或 412） |

一次處理多張票的指令（`done` 帶多個 id、`claim`、`sync --update`、`order review`、`order rework`、`order return`、`order close`）把每張失敗票的代碼列在 `error.details.items`（`[{ "id", "code" }]`），結束碼取下列順序中第一個出現的代碼：5、6、1、8、7、3、2、4。

`ttt migrate` 被中斷時以 130、143 結束（SIGINT、SIGTERM），不印外層格式。

## 提問

加上 `--json`，或 stdin 不是終端機時，任何指令都不會提問。
原本要提問的步驟改以結束碼 4 結束：

```json
{"v":1,"command":"cancel","ok":false,"error":{"code":"needs_confirmation","message":"Needs an answer: Cancel MP-2 (Login page)? ...","details":{"prompt":{"kind":"confirm","message":"Cancel MP-2 (Login page)?","default":false}}}}
```

| `details.prompt` 欄位 | 意義 |
|-----------------------|------|
| `kind` | `confirm`、`input`、`password`、`select` 或 `checkbox` |
| `message` | 問題 |
| `choices` | `select` 與 `checkbox` 才有：`[{ "value", "name" }]` |
| `default` | 有預設答案時才有；`password` 永遠沒有 |

用指令自己的選項回答，再執行一次：

| 指令 | 提問 | 選項 |
|------|------|------|
| `cancel` | 確認 | `--yes` |
| `claim` | 選票 | 票號，或 `next [n]` |
| `done` | 選票（多張進行中） | 票號 |
| `done` | 完成說明 | `-m <text>`（選填；沒有終端機時略過） |
| `estimate` | 選票、工時 | 票號與工時 |
| `assign` | 選使用者 | `-a <user-key>` |
| `create` | 標題、描述、負責人、優先度 | `-t <title>`：給了標題就不再提問 |
| `edit` | 要改的欄位 | `--title`、`--description`、`--priority`、`--label` 等 |
| `init` | 覆寫既有設定 | `--force`（`details.flag`） |
| `init` | 任何設定問題 | 對應的選項；`init` 以 `-y` 的方式執行 |
| `config status`、`config filters`、`config teams` | 只有互動模式 | 改為直接編輯 `config.toon` 與 `local.toon` |

## 機密

JSON 文件不會含有 ttt 持有的任何秘密值；`--json` 模式下 stderr 也不會。
stdout 的文件只遮字串值，不動 ttt 文件的鍵與 JSON 語法，所以有沒有秘密值，文件形狀都一樣；stderr 的每次寫入在寫出時遮掉。
stderr 上的錯誤只顯示訊息與代碼；其他物件只顯示種類。
以下的值出現在任何字串值裡（標題、描述、留言、標籤、路徑、錯誤訊息、提示訊息）或 stderr 上，都會遮掉：

- `LINEAR_API_KEY`、`LINEAR_ACCESS_TOKEN`、`LINEAR_CLIENT_SECRET`、`TRELLO_API_KEY`、`TRELLO_TOKEN`、`GH_TOKEN`、`GITHUB_TOKEN`、`GITLAB_TOKEN`，以及 `gh`、`glab` 讀取的其他 token 變數的值；
- `.ttt/.env` 中的每個值、傳輸層或 Linear OAuth 流程讀到的每個 token，以及 ttt 組出的每個 Basic 憑證的 base64 傳輸形式；
- 以上各值的 URL 編碼、表單編碼、JSON 跳脫與 base64 形式。

不足 8 個字元的值不遮。其他文字照原樣輸出：`Authorization: add unit tests` 保持原樣。

另外遮掉：

- 鍵由使用者決定的對照表（`statusTransitions` 底下的值）裡，每一層的每個鍵都檢查：含有上述值或名稱像憑證（`*_TOKEN`、`client_secret` 等）的鍵換成同一物件裡沒有其他鍵使用的佔位字（`[redacted]`，否則 `[redacted 2]` 等），其下整個子樹換成一個 `[redacted]`，不保留任何子鍵；文件本身的鍵不變；
- ttt 文件裡任何層級下 `Authorization`、`Cookie`、`PRIVATE-TOKEN`、`token`、`apiKey`、`accessToken`、`clientSecret`、`password` 等鍵的整個值，含其子樹。

以上都換成 `[redacted]`。

## 3.22 以前的 JSON 輸出

下列指令在外層格式出現前就會印 JSON。成功時照舊印出原本的文件；失敗時印錯誤外層格式。

| 指令 | 成功時的 stdout |
|------|-----------------|
| `ttt config paths --json` | `{"project","config","local","env","cache","cycle","store"}`：絕對路徑；`store` 是工作存放區目錄 |
| `ttt label list --json` | `[{"name","color","description"}]` |
| `ttt init --source github ... --json` | `{"source":"github","host","repo","user","labels"}` |
| `ttt init --source gitlab ... --json` | `{"source":"gitlab","host","project","user","labels"}` |
| `ttt init --source trello ... --resolve --json` | `{"board":{"id","name"},"member":{"id","username","fullName"}}` |

## 型別

**Ticket**

| 欄位 | 型別 |
|------|------|
| `id` | string，例如 `MP-123`、`SKALD-42` |
| `sourceId` | string：來源自己的 id（遠端來源旁的本機紀錄為 `local:<alias>`） |
| `link` | string：sb 與工作存放區稱呼它的代號：本機看板紀錄為 `item:<uid>`，遠端票為 `ticket:<id>`。`ref` 是 forge 票的位置，不是這個 |
| `title` | string |
| `status` | string：來源上的狀態名稱 |
| `localStatus` | `pending`、`in-progress`、`in-review`、`completed` 或 `blocked` |
| `assignee` | string，選填 |
| `assignees` | string[]，選填 |
| `priority` | number，0–4 |
| `labels` | string[] |
| `url` | string，選填 |
| `branch` | string，選填 |
| `estimate` | `{ "hours", "note"?, "updatedAt" }`，選填 |
| `parentIssueId` | string，選填 |
| `createdAt` | ISO 8601 時間戳記，選填 |
| `dueDate` | 日期（`YYYY-MM-DD`）或 Trello 時間戳記，選填 |
| `children` | `{ "id", "status", "statusType" }[]`，選填；`completed` 和 `canceled` 表示已結束 |
| `blockers` | string[]，選填：仍在阻擋這張票的未結票號 |

**FullTicket**：Ticket 再加上 `sourceType`、`ref`、`description`、`points`、`relations`、`attachments`、`comments` 與 `subIssues`（Ticket 陣列）。

**WorkOrder**：儲存的工單：`id`、`owner`、`reviewer`?、`stage`、`rev`、`handed_off`?、`train`（`branch`、`mr`、`gated_head`、`merged_commit`、`version`）、`tickets`（`id`、`state`、`branch`、`mr`、`head`、`review`、`tests` 等）與 `log`。見[工單](./work-orders.zh-TW.md)。

**TicketResult**：`{ "id", "ok", "detail", "unchanged"?, "status"?, "code"? }`；失敗的票帶 `code`（錯誤代碼）。

## 各指令

### `help`、`version`

| 指令 | `data` |
|------|--------|
| `ttt help --json`、`ttt --json` | `{ "commands": string[] }` |
| `ttt <command> --help --json` | `{ "help": string }`：說明文字 |
| `ttt version --json` | `{ "version": string }` |

### `init`

| 欄位 | 型別 |
|------|------|
| `initialized` | boolean |
| `aborted` | boolean，只在拒絕覆寫時出現 |
| `source` | `linear`、`trello`、`local`、`github` 或 `gitlab` |
| `team` | string |
| `user` | string 或 string[] |
| `shared` | boolean：`project.toon` 共用 |
| `personal` | boolean：對共用 `project.toon` 做的個人設定 |
| `paths` | `{ "config", "local", "env", "project" }`；不共用時 `project` 為 null |

GitHub、GitLab 與 Trello `--resolve` 印的是 [3.22 以前的文件](#322-以前的-json-輸出)。

```json
{"v":1,"command":"init","ok":true,"data":{"initialized":true,"source":"local","team":"mp","user":"alice","shared":false,"personal":false,"paths":{"config":"/home/a/.config/ttt/projects/3de6…/config.toon","local":"/home/a/.config/ttt/projects/3de6…/local.toon","env":"/home/a/.config/ttt/projects/3de6…/.env","project":null}}}
```

### `sync`

| 欄位 | 型別 |
|------|------|
| `source` | string |
| `synced` | boolean；本機看板為 `false` |
| `reason` | `local-board`，只在 `synced` 為 false 時出現 |
| `all` | boolean：`--all` |
| `single` | string 或 null：只同步的那張票 |
| `cycle` | `{ "id", "name", "updatedAt" }` 或 null |
| `count` | number |
| `tickets` | `[{ "id", "title", "status", "localStatus" }]` |
| `store` | `{ "created", "bound", "refreshed", "ended", "reopened", "failed" }`：這次同步在工作存放區的遠端票紀錄改了什麼；存放區沒有綁定時為 null |
| `push` | 加 `--update` 時為 `{ "pushed", "failed", "reviewed" }`，否則為 null |

`--update` 時來源拒絕接受的票以結束碼 3 結束；`error.details.notPushed` 列出這些票。

### `claim`（`work-on`）

| 欄位 | 型別 |
|------|------|
| `dryRun` | boolean |
| `claimed` | Ticket[]：這次領到的票（加 `--dry-run` 時為會領的票） |
| `alreadyInProgress` | string[]：已在進行中的票號，與新領的票分開列出 |
| `reclaimed` | 本次記錄的票中，至少有一張原本已在進行中且指派給你時，值為 `true`；其他情況（含 `--dry-run`）省略此欄位 |
| `skipped` | `[{ "id", "status", "localStatus" }]`：已完成、審查中或被阻擋 |
| `notClaimed` | string[]：來源拒絕的票 |
| `order` | 加 `--order` 時為 `{ "id", "created", "added", "tickets", "withdrawn"? }`；加 `--dry-run` 時為 `{ "id", "wouldTake" }` |
| `pending` | `0`，只在沒有票可領時出現 |

票在來源上已往下一步走、或來源拒絕時，結束碼為 3；票由別人持有（`details.taken`）或在認領途中被別人搶走時為 8。

```json
{"v":1,"command":"claim","ok":true,"data":{"dryRun":false,"claimed":[{"id":"MP-1","sourceId":"MP-1","title":"First","status":"In Progress","localStatus":"in-progress","priority":0,"labels":[]}],"alreadyInProgress":[],"skipped":[],"notClaimed":[]}}
```

### `estimate`

`{ "id", "estimate": { "hours", "note"?, "updatedAt" } | null, "cleared": boolean }`

### `done`

| 欄位 | 型別 |
|------|------|
| `tickets` | `[{ "id", "outcome", "status"?, "localStatus"?, "code"?, "reason"?, "title"?, "parent"?: { "id", "status" }, "commit"?, "commented"?: true, "localOnly"?: true }]`；`outcome` 為 `done`、`already-done` 或 `failed` |
| `commit` | `{ "hash", "shortHash", "message", "url" }` 或 null |
| `message` | string 或 null |
| `inProgress` | `0`，只在沒有進行中的票時出現 |

`parent` 是因最後一張未結子票結案而連帶移動的母票。若票的狀態已移動，之後留言或讀回才失敗，`failed` 的票也可能有這個欄位；`commented` 也是，這時 `reason` 會寫明票已結案。
`commented` 表示這次執行貼出了完成留言；`already-done` 的票若缺這則留言，也會補貼。
`localOnly` 表示 `status_source` 是 `local`：完成只記在這台機器，來源沒有變更，說明也沒有貼出。

失敗的票以它自己的 `code` 決定結束碼，完整結果則放在 `error.details.result`。工作存放區紀錄綁到別的來源的票，在任何票變更之前就被拒絕（結束碼 3）；`error.details.crossSource` 列出 `[{ "id", "reason" }]`。

使用 `ttt done --list <file|->` 前，先確認 `features` 列有 `done-list`。輸入格式為 `[{ "id", "commit"?, "repo"?, "message"? }]`。
此時每張票的 `commit` 是記在該票上的完整 hash，最外層的 `commit` 和 `message` 為 null；所有拒絕，包括綁到別的來源的票，都是該票自己的 `failed` 結果。
只有清單格式錯誤（結束碼 2）或檔案無法讀取（結束碼 7）會在任何票變更前中止。

### `status`

| 欄位 | 型別 |
|------|------|
| `ticket` | Ticket；沒有進行中的票時為 null |
| `tickets` | Ticket[]，只在沒有進行中的票時出現 |
| `set` | string：`--set` 的值 |
| `changed` | 加 `--set` 時為 `{ "localStatus": { "from", "to" } \| null, "status": { "from", "to" } \| null }` |

### `show`

| 模式 | `data` |
|------|--------|
| 搜尋，本機或 `--remote` | `{ "remote", "tickets": Ticket[], "count", "scopeLimitedTo"?, "truncated"?, "unmatched"?: string[] }` |
| 單張票 | `{ "remote", "local", "ticket": FullTicket, "risk"? }` |
| `<id> --remote --toon` | `{ "ticket", "comments", "handoffs", "risk"? }`：TOON 文件的欄位 |

使用 `--user any`、以逗號分隔的優先度與狀態，或上述遠端清單欄位前，先確認 `features` 列有 `list-fields`。
Linear 沒有子票或阻擋票時，對應的 `children` 或 `blockers` 是空陣列；欄位不存在表示來源未提供資料。
若 Linear 符合條件的票超過 500 張，或單張票的標籤、子票、指向該票的關聯任一項超過 250 筆，遠端搜尋會將 `truncated` 設為 `true`，並在 stderr 顯示警告。
`--limit` 截斷清單，或 GitHub 搜尋結果超過可提供的 1000 筆時也一樣。
此時 `count` 是實際回傳的筆數，不代表符合條件的總數。

使用 `--limit`、`unmatched`，或在 GitHub、GitLab 上使用 `--query` 前，先確認 `features` 列有 `source-search`。目前工作區的來源能否搜尋文字，則看 `workspace.capabilities.textSearch`。
`unmatched` 會說明哪個篩選條件在來源不可能有結果，避免把空清單誤認為沒有這種票：來源沒有的 `--status` 或 `--label` 名稱、沒有使用者符合的 `--user`（清單為空時才檢查），或在沒有優先度的來源使用 `--priority`。
這項功能也包括 `--open`。

在 Linear 上以 `--remote` 讀取單張票時，`ticket.teamConfigured` 表示票的團隊是否列在 `config.teams`。其他來源沒有這個欄位。

`<id> --remote --toon` 的 `ticket.priority` 是從來源讀取的優先序，以數字表示：`0`（未設定）、`1`（緊急）、`2`（高）、`3`（中）或 `4`（低）。
Trello 的優先序由 ttt 依卡片標籤判斷。
GitHub 和 GitLab 的票沒有可供 ttt 讀取的優先序欄位，因此一律回傳 `0`。
加上 `--json` 時，從 `data.ticket.priority` 讀取同一個數值。

`risk` 是交接或補申報留言中最新的可信申報。找不到時，不回傳這個欄位。

### `pickup`

`ttt pickup <id> [--toon]` 從來源讀取單張票，不認領。`data` 與使用相同輸出選項的 `show <id> --remote` 一致。

### `capabilities`

`{ "ttt", "features", "sources", "workspace" }`：與 `--toon` 的欄位相同。

### `comments`

索引為 `{ "ticket", "comments": [{ "id", "user", "createdAt", "length", "preview", "handoff", "attachments" }] }`，由新到舊排列；加上 `--show` 則為 `{ "ticket", "comment": { "id", "user", "createdAt", "body" } }`。
票號與留言 ID 都是字串，`createdAt` 含本機的 UTC 時差。
從最舊的留言再往前翻會得到空頁；若游標或指定的留言不存在，則傳回 `not_found`。

索引的 `attachments` 是這則留言中可辨認的附件連結數，同一網址不重算，不代表已下載。
用 `--show ... --attachments <dir>` 時，全文文件最外層會多出下節的兩個陣列。

### `attachments`

`--out <dir>` 傳回 `{ "ticket", "attachments": [{ "name", "url", "path", "bytes", "mime" }], "links": [{ "url", "reason" }] }`；加 `--comment <id>` 只讀指定留言。
`name` 是存檔後的檔名，`path` 是絕對路徑，`bytes` 是實際檔案大小。
`links` 逐項列出下載失敗或不支援的網址與原因；顯示的網址不含登入資料、查詢參數與片段識別碼。
單一檔案無法存取時，指令仍成功傳回文件；參數錯誤或無法讀取票本身，才會以非零狀態結束。
`<dir>/<留言 ID>/.ttt-attachments.json` 記錄網址識別碼、檔名、位元組數、MIME 與內容雜湊，不儲存簽署網址的查詢參數；票本身的清單則放在 `<dir>/ticket/`。

### `comment`

`{ "id", "title", "sourceId", "commented": true, "length" }`

### `handoff`

| 模式 | `data` |
|------|--------|
| `--dry-run` | `{ "ticket", "dryRun": true, "posted": false, "digest", "at", "body", "handoff" }` |
| 張貼 | `{ "ticket", "posted", "alreadyPosted"?, "digest", "at", "released", "handoff" }` |

`handoff` 是簽署的區塊：`ticket`、`by`、`at`、`branch`、`head`、`tests`、`blockers`、`next` 與選填欄位。
digest 與預覽不符時，結束碼為 8。

### `declare`

先用 `ttt declare <id> --risk "<line>" --dry-run` 預覽。確認後，用相同申報搭配 `--digest <digest> --at <at>` 張貼。

| 模式 | `data` |
|------|--------|
| `--dry-run` | `{ "ticket", "at", "digest", "risk", "body", "posted": false, "dryRun": true }` |
| 張貼 | `{ "ticket", "at", "digest", "risk", "posted", "alreadyPosted" }` |

### `create`

`{ "ticket": Ticket, "cached": boolean }`

### `assign`

`{ "id", "assignee": { "key", "id", "name", "email" }, "cached" }`

### `edit`

`{ "id", "title", "changed": string[], "fields", "relations", "cached", "ticket"? }`；`title` 是修改前的標題。

傳入 `--strict-labels` 前，先確認 `features` 列有 `strict-labels`：加上後，`-l` 的名稱若在設定和來源都找不到，就拒絕修改（結束碼 7），票不會有任何變更。
`features` 列有 `quick-action-guard` 時，GitLab 的文字若有以 `/close` 這類快速操作開頭的行，`create`、`edit`、`comment` 和 `done` 會在寫入前拒絕（結束碼 3）。

### `cancel`

`{ "id", "sourceId", "canceled": true, "removedFromCache" }`

### `order`

| 指令 | `data` |
|------|--------|
| `order open`、`order show`、`order train`、`order reclaim` | `{ "order": WorkOrder }` |
| `order list` | `{ "all", "orders": [{ "id", "stage", "rev", "owner", "handedOff", "tickets": [{ "id", "state" }] }] }` |
| `order set` | `{ "order", "ticket" }` |
| `order review` | `{ "order", "moved": string[], "results": TicketResult[] }` |
| `order seal` | `{ "order", "forced": string[] }` |
| `order drop` | `{ "order", "dropped", "notice", "block"? }` |
| `order rework` | `{ "order", "ticket", "reworked", "reason"? }` |
| `order return` | `{ "order", "returned", "alreadyReturned", "notice", "block" }` |
| `order carry` | `{ "order", "created", "carried", "droppedFrom": [{ "order", "tickets" }] }` |
| `order export` | `{ "order", "handedOff", "block", "pr"? }` |
| `order import` | `{ "kind": "order", "order" }` 或 `{ "kind": "returns", "recorded": [{ "order", "returned" }], "missing": [{ "order", "tickets" }] }` |
| `order close` | `{ "order", "alreadyClosed", "dryRun", "results": TicketResult[] }` |
| `order`、`order help` | `{ "help" }` |

`order export` 會從來源更新可寫工單上進行中或審查中票券的申報；若要直接匯出已記錄的值而不查詢來源，加上 `--cached-risk`。
`order close` 完成一張有申報的票後，該票結案採用的申報記在 `results[].risk`，不是最外層欄位。

`block` 是要交給另一方的圍欄文字，`notice` 是其中的退回通知。
`close` 之後工單仍未結案，或 `review`、`rework`、`return` 有票移動失敗時，每張票的代碼列在 `details.items`，結束碼依批次優先順序決定。每張票的代碼依它自己的失敗：來源找不到為 7，規則拒絕為 3，狀態寫入失敗或 `close` 在狀態已移動後留言失敗則依 HTTP 狀態（401 為 5，502 為 6）。

### `migrate`

`--to linear`：`{ "to", "team", "dryRun", "migrated", "mapping", "steps": string[] }`；`steps` 是計畫或進度的各行。

`--to-store`：`{ "to": "store", "migrated": string[], "skipped": string[], "aliases": { <看板 id>: <alias> }, "prefix", "next", "newStore", "store", "movedTo" }`。`migrated` 是這次搬過去的看板 id，`skipped` 是先前一次已搬的，`aliases` 是各紀錄的別名（除非存放區保留自己的前綴，否則就是原看板 id），`store` 是工作存放區目錄，`movedTo` 是 `.ttt/local` 改名後的位置。對尚未搬遷的 `.ttt/local` 執行本機看板指令會以 3（拒絕）結束，訊息會指名 `ttt migrate --to-store`。

### `skills`、`skill`

| 指令 | `data` |
|------|--------|
| `skills` | `{ "skills": [{ "name", "description", "pages": [{ "name", "description" }] }] }` |
| `skill <name> [page]` | `{ "name", "page", "text" }` |

### `config`

| 指令 | `data` |
|------|--------|
| `config`、`config show` | `{ "source", "team", "teams", "currentUser", "labels", "excludeLabels", "statusTransitions", "statusSource", "completionMode" }` |
| `config paths` | [3.22 以前的文件](#322-以前的-json-輸出) |
| `config status` | `{ "statusTransitions" }` |
| `config filters` | `{ "labels", "excludeLabels" }` |
| `config teams` | `{ "team", "devTestingStatus", "completionMode", "qaPmTeams" }` |

`statusTransitions` 只含 ttt 認得的欄位：`todo`、`in_progress`、`done`、`testing`、`blocked`（有設定的才有）；`status_transitions` 的其他鍵不印出。

### `label`

| 指令 | `data` |
|------|--------|
| `label list` | [3.22 以前的文件](#322-以前的-json-輸出) |
| `label create` | `{ "label": { "name", "color", "description" } }` |
| `label edit` | `{ "label", "renamedFrom" }` |
| `label bind` | `{ "role", "label" }` |
