# team-toon-tack (ttt)

繁體中文 | [English](./README.md)

`ttt` 是給 Claude Code、Codex 等程式開發代理使用的任務指令工具，支援 Linear、Trello、本機看板、GitHub issue 和 GitLab issue。
代理可以直接從本機的 TOON 快取讀取週期資料，不必反覆呼叫 API 或 MCP。

## 為什麼用 ttt

- 一次領多張票，或從優先度最高的待辦票開始領。
- 同步後仍保留本機估計的人工工時。
- 把任務附件下載到本機查看。
- 在工單記下審查與測試結果，等列車合併後整批結案。
- 不用帳號就能先用本機看板，之後再移轉到 Linear。

## 安裝

### CLI

```bash
npm install -g team-toon-tack
```

選好下方的任務來源後，在專案目錄執行 `ttt init`。

### Claude Code 外掛

```text
/plugin marketplace add wayne930242/team-toon-tack
/plugin install team-toon-tack@ttt-marketplace
```

| 指令 | 用途 |
| --- | --- |
| `/ttt:assign` | 更換任務負責人。 |
| `/ttt:cancel` | 取消任務。 |
| `/ttt:comment` | 新增留言。 |
| `/ttt:create` | 建立任務並存入快取。 |
| `/ttt:done` | 完成一張或多張票。 |
| `/ttt:edit` | 修改任務欄位。 |
| `/ttt:estimate` | 儲存本機工時估計。 |
| `/ttt:order` | 用工單管理一批列車票。 |
| `/ttt:show` | 查看或搜尋任務。 |
| `/ttt:status` | 查看或變更任務狀態。 |
| `/ttt:sync` | 把任務同步到本機快取。 |
| `/ttt:work-on` | 領票並開始工作。 |
| `/ttt:write-work-on-skill` | 撰寫專案專用的 work-on 技能。 |

外掛中的 `managing-linear-tasks` 技能只有簡短的入口；它透過 `ttt skill managing-linear-tasks` 讀取已安裝 CLI 隨附的指引。

### Codex 外掛

先安裝並初始化 CLI；外掛的技能會透過 shell 呼叫它。
從 GitHub 安裝：

```bash
codex plugin marketplace add wayne930242/team-toon-tack
codex plugin add team-toon-tack@ttt-marketplace
```

若要從本機工作副本安裝，請在它的根目錄執行：

```bash
codex plugin marketplace add "$PWD"
codex plugin add team-toon-tack@ttt-marketplace
```

若已加過 GitHub 的外掛來源，要換成本機路徑，請先執行 `codex plugin marketplace remove ttt-marketplace`，再加入路徑。
若修改了已安裝的外掛但未調整版本號，先執行 `codex plugin remove team-toon-tack@ttt-marketplace`，再依上方步驟執行 `codex plugin add`。
開啟新的 Codex 對話，呼叫 `$managing-linear-tasks`，或請 Codex 用 `ttt` 同步並列出你的任務。

## 設定任務來源

### Linear

將個人 API 金鑰設為 `LINEAR_API_KEY` 環境變數，或使用下方的 OAuth。

```bash
ttt init --source linear
```

選擇開發團隊，並視需要選擇該團隊的測試狀態。
若要跨團隊更新上層任務，也可以選擇 QA 團隊和各團隊的測試狀態。
選好 [完成模式](#完成模式) 與狀態來源：`remote` 立即寫入狀態變更；`local` 先留在本機，等執行 `ttt sync --update` 才推送。

### Linear OAuth 應用程式

無人值守的工作可使用 OAuth 應用程式，取得與個人金鑰分開計算的 API 呼叫額度。
到 Linear 的 **Settings → API → OAuth applications → New** 建立應用程式，啟用 **Client credentials**。
設定應用程式憑證後，照常執行 `ttt`：

```bash
export LINEAR_CLIENT_ID="..."
export LINEAR_CLIENT_SECRET="..."
export LINEAR_OAUTH_SCOPE="read,write"
export LINEAR_TTT_USER="you@example.com"
```

憑證依序採用 `LINEAR_API_KEY`、`LINEAR_ACCESS_TOKEN`、應用程式的用戶端 ID 與密鑰。
一個 OAuth 應用程式只用一組 `LINEAR_OAUTH_SCOPE`，所有使用該應用程式的機器與排程工作都要設定相同的值。
Linear 為某個權限範圍核發權杖時，會撤銷該應用程式其他範圍的所有權杖；兩個範圍不同的程序會不斷撤銷對方的權杖，最後以 `Linear still rejected the OAuth token after a refresh` 報錯。
需要另一組權限範圍時，請另建一個應用程式。
CLI 以權限 `0600` 的檔案快取用戶端憑證換得的權杖，剩不到 24 小時時更新；遇到 `401` 會重新取得權杖，同時進行中的請求共用這一個新權杖，再遇到 `401` 就報錯。

以應用程式驗證時，CLI 先查 `local.toon` 的 `current_user`，再查 `LINEAR_TTT_USER` 來判定「我」是誰；Linear 的 `viewer` 代表應用程式，不代表個人。
兩者都未設定時，需要辨識使用者的指令會報錯，不會改查所有人。
`LINEAR_ACCESS_TOKEN` 也視為應用程式權杖；留言和更新會以應用程式的身分顯示。

### Trello

到 [Trello](https://trello.com/power-ups/admin) 取得 API 金鑰，再到設定過程顯示的授權網址產生權杖。
設定 `TRELLO_API_KEY` 與 `TRELLO_TOKEN` 環境變數。
選擇看板、你的 Trello 使用者名稱，以及對應 Todo（可選多個）、In Progress、Done 的清單；也可以設定標籤篩選條件。

```bash
ttt init --source trello
```

### 本機看板

本機看板不需要帳號，任務依團隊代碼編號（例如 `MP-1`、`MP-2`）。
可用 `--email` 取代 `<name>@local`，用 `--team-name` 指定團隊顯示名稱。

```bash
ttt init --source local --team MP --user Alice --members Bob,Carol --labels Bug,Feature --yes
ttt init --source local --team MP --statuses 'Todo,In Progress,Review:started,Shipped:completed,Canceled'
```

預設流程依序為 Backlog、Todo、In Progress、In Review、Done、Canceled。
用 `Name:type` 指定類型（`backlog`、`unstarted`、`started`、`completed` 或 `canceled`）；省略類型時，程式會從名稱推斷。
初始化時會依類型選出領票、完成與審查用的狀態；重新初始化會保留票、編號和狀態，並新增成員與標籤。

```text
<configHome>/projects/<hash>/work/   # 工作存放區（ttt 4），與 sb 的 pool 共用
├── store.json                       # ext.ttt.board：團隊名稱、狀態、標籤
├── counter.json                     # 團隊代碼（別名前綴）與下一個編號
├── records/<uid>.json               # 一張票一筆紀錄
└── archive/                         # 完成或取消滿一週的票
```

使用者資料存在 `config.toon`；指定了上層任務的票就是子任務。
受阻關聯記成受阻那筆紀錄對另一筆的等待；相關任務記在兩筆紀錄上。
任務編號由存放區的計數器分配，不會重複使用；同一專案的所有 worktree 共用這個看板。
顯示的狀態跟著紀錄的狀態走，所以被 sb 的 pool 領走的紀錄會顯示看板的進行中狀態。
看板放在 Git 之外的個人設定目錄；請備份或 [移轉到 Linear](#ttt-migrate)。
`.ttt/local` 裡的 ttt 3 看板會被拒絕，直到執行 `ttt migrate --to-store` 搬進存放區。

不論任務來源為何，每個工作區都有工作存放區。在 Linear、GitHub、GitLab 或 Trello 工作區裡，`local:<alias>`、紀錄的 uid 或存放區別名（`L-3`）指的是本機紀錄，`show`、`comment`、`assign`、`edit` 與 `cancel` 都能處理。

在這些工作區裡，存放區也為 ttt 經手的每張遠端票保留一筆紀錄，綁定到那張票（`remote`，存著上次讀到的來源狀態、狀態類型、優先度、負責人與建立時間），讓 sb 不必問追蹤系統就看得到票：

- `ttt sync` 更新它讀到的每張票的紀錄：票關閉了就結束紀錄，票重新打開就重新打開紀錄；你的或沒人負責的 Todo 票若沒有紀錄就建一筆；sb 的池子綁到某張票的紀錄也一併綁定。完整同步還會到來源讀取存放區裡仍開著、但這次同步沒讀到的票：每次最多 20 張，只讀上次讀取已超過 6 小時的，最久沒讀的優先。
- `ttt claim` 把你記成紀錄的持有人。sb 工作階段或另一台裝置持有的紀錄保留原持有人，由 sb 移交。
- `ttt done`、`ttt order close` 與 `ttt cancel` 結束紀錄（`ttt cancel` 會取消 sb 工作階段或裝置持有的紀錄，sb 會通知持有人）。紀錄綁到別的來源時，`ttt done`、`ttt order close`、`ttt cancel` 與 `ttt handoff` 在任何變更之前就拒絕。
- `ttt handoff --release` 把你對紀錄的認領放回開放狀態。
- `ttt create` 在新票是你的或沒人負責時為它建一筆紀錄；`--item` 改為綁定既有紀錄（升級時保留它的 uid 與等待者）。

sb 只提供給指定工作階段的工作永遠不會被綁定。來源已變更後存放區寫入失敗時，會在 stderr 回報，指令的結果照舊。

### GitHub

GitHub 工作區透過已登入的 [GitHub CLI](https://cli.github.com) 處理單一儲存庫的 issue；ttt 執行 `gh api`，從不讀取權杖。
無人值守的執行可改用環境變數裡的權杖（`--auth token`，見[無人值守的設定與 forge 驗證](#無人值守的設定與-forge-驗證)）。

```bash
gh auth login --hostname github.com
ttt init --source github --repo wayne930242/skald -y
ttt init --source github --repo owner/name --in-progress-label "status: in progress" --in-review-label "status: in review" -y
```

`--key` 指定票號代碼；預設為儲存庫名稱轉大寫並去掉標點，票號因此是 `SKALD-42`。
`--in-progress-label` 與 `--in-review-label` 按名稱綁定既有標籤；若要一併建立缺少的標籤，加上 `--create-labels`。
使用者以 GitHub 帳號比對，不用電子郵件；`--user` 預設為 gh 目前登入的帳號。

每個指令都接受 `42`、`'#42'`（要加引號，`#` 在 shell 會開始註解）、大小寫皆可的 `SKALD-42`、`wayne930242/skald#42` 或 issue 網址。
其他儲存庫或主機的票，以及 pull request（其網址、`!42`，或 GitHub 回報為 pull request 的編號）都會被拒絕。
狀態由 issue 推得：`Open`、對應的標籤（審查中優先於進行中）、`Closed`，以及 `Not planned`（以不處理或重複關閉）。

把票移到某個狀態時，ttt 加上該狀態的標籤、拿掉另一個對應標籤，再開啟或關閉 issue：`ttt done` 以完成關閉，`ttt cancel` 以不處理關閉，而以不處理關閉的 issue 一律不會重新開啟。
沒有對應標籤的儲存庫仍可 `sync`、`show`、`create`、`comment`、`done` 和 `cancel`。
`claim`、`status --set in-progress` 和 `order rework` 需要 `source.github.labels.in_progress`；`status --set in-review` 和 `order review` 需要 `source.github.labels.in_review`。
少了它們，這些指令會在送出任何請求前拒絕，並指出要設定的鍵；`status_transitions` 也要設成同一個名稱（`in_progress`、`testing`），或用標籤旗標重跑初始化。
對應的標籤若儲存庫沒有，指令會拒絕並列出儲存庫既有的標籤，因為 GitHub 在加標籤時會自動建立它。
GitHub issue 沒有優先度或估點欄位，所以 `--priority` 和 `--estimate` 會被拒絕；`--parent` 建立子 issue，在無法使用子 issue 的儲存庫會被拒絕；關聯（`--blocks`、`--related`）會被拒絕。
`create -a <帳號>` 和 `assign` 接受設定檔裡的帳號，與 `gh issue create -a` 相同；儲存庫無法指派的帳號會被拒絕，否則 GitHub 會默默丟掉它。

在 GitHub 上領票時，ttt 先讀 issue，加上進行中標籤，把你加為負責人（其他負責人保留），再讀一次 issue。
只有第二次讀到標籤、讀到你，而且沒有先前不在的人被指派時，才以 0 結束。
已在進行中且指派給你的票再領一次，什麼都不寫。
寫入後有兩種拒絕，每次都會收回自己寫的部分：

- **有人搶領：** 在你寫入和讀回之間，有別人被指派，代表另一台機器同時領了這張票。ttt 只拿掉你的指派，以 8 結束並顯示 `contested by <帳號>`；標籤保留，因為對方也加了它。
- **只寫成一半：** 標籤加上了，你卻不是負責人（GitHub 會默默丟掉沒有儲存庫權限的帳號，或寫入失敗），或有人拿掉了標籤。ttt 拿掉它加的標籤（除非這段期間另一位領票者已被指派）和你的指派，以 3 結束。

GitHub 沒有比較後寫入（compare-and-set），這個驗證因此有其限度。它只分得出兩個不同帳號、而且領票前都還沒被指派的領票者。若其中一方先前已被指派，或同一個帳號從兩台機器領票，該次領票不會新增負責人，另一方看不到它，兩邊都可能以 0 結束。這些情況下，GitHub 的領票不比 Linear 安全：Linear 會先讀票，仍可能撞上。
另外還留有一個短暫的空檔：只寫成一半的領票在收回時，可能拿掉另一位領票者的標籤，只要對方是在收回前最後一次讀取之後才被指派。

### GitLab

GitLab 工作區透過已登入的 [GitLab CLI](https://gitlab.com/gitlab-org/cli) 處理單一專案的一般 issue；ttt 執行 `glab api`，從不讀取權杖。
權杖需要 `api` 範圍；只有 `read_api` 時，讀取可以用，每個寫入都會失敗並指出缺少的範圍。

```bash
glab auth login --hostname gitlab.com
ttt init --source gitlab --project group/sub/skald -y
ttt init --source gitlab --project group/skald --in-progress-label "status: in progress" --in-review-label "status: in review" --canceled-label "status: canceled" -y
```

`--project` 是專案路徑，可含巢狀群組。`--key`、`--user` 和標籤旗標的用法與 GitHub 相同；票號是 `SKALD-42`，其中 42 是 issue 的 IID（GitLab 畫面上的編號），不是全域 id。
每個指令都接受 `42`、`'#42'`、`SKALD-42`、`group/sub/skald#42` 或 issue 網址。
其他專案或主機的票、merge request（`!42` 或其網址）、incident 和 work item 都會被拒絕。

狀態取自 issue，與 GitHub 相同，只差一點：GitLab 關閉的 issue 沒有關閉原因，所以取消的 issue 是帶著 `--canceled-label` 指定標籤的已關閉 issue。
`ttt cancel` 加上這個標籤並關閉 issue，需要 `source.gitlab.labels.canceled`；沒有設定時，cancel 在任何請求之前就拒絕。`ttt done` 關閉 issue 並拿掉對應的標籤，絕不重新開啟已取消的 issue。
`--priority`、`--estimate`、`--parent`（子項目要用 GitLab 的 work items API）和關聯都會被拒絕。
`create -a <帳號>` 和 `assign` 接受設定檔裡的帳號；不是專案成員的帳號會被拒絕，否則 GitLab 會默默丟掉它。
行首若是 `/close` 這類[快速操作](https://docs.gitlab.com/user/project/quick_actions/)，GitLab 會直接執行，不會貼出那一行。留言、描述或完成說明若有這種行，ttt 會在任何變更前拒絕；請把該行縮排，或放進反引號或程式碼區塊。

領票與 GitHub 相同，只改了一處：GitLab 的寫入會整份換掉負責人清單，所以 ttt 在寫入前一刻先讀負責人，再把你加在最後一起寫回。
GitLab Free 的 issue 只能有一位負責人。init 讀取專案所屬命名空間的方案，寫入 `source.gitlab.multi_assignee`；GitLab 不顯示方案時寫入 `false`。
只能有一位負責人時，已指派給別人的 issue 在任何寫入之前就拒絕領票；若在加標籤和寫入負責人之間有人被指派，也會再次拒絕，所以領票絕不會換掉別人。
若 `multi_assignee` 是 `true`，GitLab 卻只留下一位負責人，領票會被拒絕、收回標籤，並指出要把這個設定改成 `false`。

### GitHub 與 GitLab 標籤

互動式初始化時，每個狀態都能選擇既有標籤、建立新標籤，或暫不綁定。
若不使用互動選單，`--create-labels` 預設採用 `status: in progress` 和 `status: in review`，也可以指定名稱：

```bash
ttt init --source github --repo owner/name --create-labels --json
ttt init --source gitlab --project group/name --create-labels --in-progress-label "Doing" --in-review-label "QA" --label-color "#61758a" --label-description "Team workflow" --json
```

`--label-color` 和 `--label-description` 只套用在新標籤；既有標籤保留原本的名稱、顏色與說明。
新標籤預設為灰色（`#ededed`），說明取自狀態名稱。
在既有工作區重跑初始化時加上 `--force`；已經存在的標籤不會重建。
GitLab 的 `--canceled-label` 必須指定既有標籤。

`--json` 關閉互動選單，成功時在標準輸出寫一個物件，欄位為 `source`、`host`、`repo`（GitHub）或 `project`（GitLab）、`user`、`labels`。
`labels` 下的 `in_progress`、`in_review` 和 GitLab 專有的 `canceled`，未綁定時為 `null`，沿用既有標籤時為 `{"name":"QA","action":"bound"}`，新建時為 `{"name":"QA","action":"created","color":"#ededed","description":"Issues in review."}`。
失敗時，程式把原因寫到標準錯誤，並以非零狀態碼結束。

不必重新初始化就能調整標籤：

```bash
ttt label list --json
ttt label create "QA" --color "#61758a" --description "Ready for review"
ttt label bind in-review "QA"
ttt label edit "QA" --name "Review" --color 445566 --description "Awaiting review"
```

`list --json` 回傳 `{name,color,description}` 物件陣列；色碼含 `#`，沒有說明時回傳空字串。
`create` 和 `edit` 沿用工作區的 CLI 登入或權杖，帳號必須有寫入遠端標籤的權限。
`bind` 確認標籤存在後，只改這個工作區的狀態對應；可指定 `in-progress`、`in-review`（也接受底線），GitLab 另可指定 `canceled`。
重新命名會一併更新這個工作區的狀態對應；其他工作區若仍用舊名稱，請各自重新綁定。

### 無人值守的設定與 forge 驗證

Trello 的非互動設定必須指定看板（`--team` 或 `--team-id`）與成員（`--user` 或 `--user-id`）；找不到或無法唯一判定時，程式會列出選項並停止設定。
若只想核對看板與成員，不建立或修改工作區，請設定 `TRELLO_API_KEY` 與 `TRELLO_TOKEN`，再執行 `ttt init --source trello --team 'Product Board' --user alice --resolve --json`。
結果包含 `board`（`id`、`name`）和 `member`（`id`、`username`、`fullName`）。
核對後可用 `--team-id=<id> --user-id=<id>` 初始化或再次查詢；這兩個旗標只接受完全相符的 ID，區分大小寫，不按名稱查找。

加上 `-y`，或標準輸入不是終端機時，`ttt init` 從不提問：還缺哪個旗標，就以錯誤結束並指出該旗標。
在 GitHub 和 GitLab 上，若 `git remote get-url origin` 位於 `--host`，`--repo` 和 `--project` 預設取該遠端的路徑。

forge 工作區以兩種方式之一連到主機，記在 `local.toon` 的 `auth`，兩者之間不會自動退回：

| `--auth` | ttt 如何連到 forge | 權杖 |
| --- | --- | --- |
| `cli`（預設） | 以已登入的 CLI（`gh auth login`、`glab auth login`）執行 `gh api` 或 `glab api` | 由 CLI 保管；ttt 從不讀取。 |
| `token` | 以 bearer 權杖透過 HTTPS 連到 `api.github.com`、`<host>/api/v3` 或 `<host>/api/v4` | 每次請求時，從 `--token-env` 指定的變數（預設 `GH_TOKEN` 或 `GITLAB_TOKEN`）讀取，來源是環境變數或該專案的個人 `.env`。 |

```bash
GH_TOKEN=... ttt init --source github -y --auth token --token-env GH_TOKEN --in-progress-label "status: in progress" </dev/null
```

權杖模式接受任何 bearer 權杖：GitHub 的個人、細粒度與 App 安裝權杖，以及 GitLab 的個人、專案與 OAuth 權杖。
GitHub App 安裝權杖沒有使用者，所以用它初始化時要加 `--user <帳號>`：有 `--user` 時，init 不讀取登入的使用者。之後 ttt 以 App 的身分代該帳號操作：留言和 issue 由 App 發出，領票則指派 `--user` 指定的帳號。加上 `--app-slug <slug>`（App 的 `github.com/apps/<slug>`，存為 `source.github.app_slug`），App 代隊友貼的交接才會被信任。使用者權杖（個人或細粒度）讓領票與留言都記在你自己名下；實機檢查沒有涵蓋安裝權杖。
沒有任何旗標接受權杖值，因為其他行程看得到命令列。`local.toon` 只存變數名稱，權杖不會出現在輸出、錯誤訊息或任何檔案中。
`--auth token` 而變數為空時，init 在任何請求之前就結束；`--auth cli` 而 CLI 未登入該主機時，init 也會結束。
`auth: cli` 時，gh 或 glab 執行時不帶從該專案的個人 `.env` 載入的權杖變數，也不帶 `token_env` 指定的變數，因此使用它自己的登入；你在自己 shell 設定的權杖變數會保留，因為那是你選擇的 CLI 執行方式。

### 完成模式

下列模式只適用於 Linear。
Trello 和本機看板一律採簡單完成：把票移到 Done，並留言記下 commit。

| 模式 | 結果 |
| --- | --- |
| `simple` | 把票和上層任務移到 Done；沒有 QA 團隊時的預設模式。 |
| `strict_review` | 把票移到開發團隊的測試狀態，上層任務移到 QA 的測試狀態。 |
| `upstream_strict` | 把票移到 Done、上層任務移到測試；沒有上層任務時，直接把票移到開發團隊的測試狀態。有 QA 團隊時的預設模式。 |
| `upstream_not_strict` | 把票移到 Done、上層任務移到測試；沒有上層任務時，不會改走開發團隊的測試流程。 |

票若已處於完成類型的狀態（例如 Released），不論哪種模式都維持原狀態；已取消或標為重複的上層任務不會移動。

## 日常流程

在 Claude Code 使用 `/ttt:sync`、`/ttt:work-on next`、`/ttt:estimate MP-123 6` 和 `/ttt:done`。
對應的 CLI 流程如下：

```bash
ttt sync
ttt claim next
ttt estimate MP-123 6
ttt done MP-123 --message 'Fixed the login redirect'
```

## 指令

每個指令都接受 `--json`（stdout 只有一份 JSON 文件），並以固定的結束碼結束：見[機器介面](./docs/machine-interface.zh-TW.md)。

| 指令 | 用途 |
| --- | --- |
| [`init`](#ttt-init) | 設定任務來源。 |
| [`sync`](#ttt-sync) | 更新本機快取。 |
| [`claim`](#ttt-claim)（`work-on`） | 領票開始工作。 |
| [`estimate`](#ttt-estimate) | 以小時記錄工時估計。 |
| [`done`](#ttt-done) | 完成任務。 |
| [`status`](#ttt-status) | 查看或變更狀態。 |
| [`show`](#ttt-show) | 查詢或搜尋任務。 |
| [`comment`](#ttt-comment) | 新增留言。 |
| [`comments`](#ttt-comments) | 列出最近的留言，或讀取單則全文。 |
| [`attachments`](#ttt-attachments) | 下載整張票或單則留言的附件。 |
| [`handoff`](#ttt-handoff) | 留下經過驗證的狀態給下一個工作階段。 |
| [`declare`、`pickup`](#ttt-declare-與-ttt-pickup) | 補申報完工風險，或讀取最新申報。 |
| [`create`](#ttt-create) | 建立任務。 |
| [`assign`](#ttt-assign) | 更換負責人。 |
| [`edit`](#ttt-edit) | 修改任務欄位。 |
| [`cancel`](#ttt-cancel) | 取消任務。 |
| [`order`](#ttt-order) | 追蹤一批列車票。 |
| [`migrate`](#ttt-migrate) | 把 ttt 3 看板搬進工作存放區，或把本機看板移轉到 Linear。 |
| [`skills` / `skill`](#ttt-skills--ttt-skill) | 列出或印出隨附的技能指引。 |
| [`config`](#ttt-config) | 查看或修改設定。 |
| [`capabilities`](#ttt-capabilities) | 回報這個 ttt 與任務來源能做什麼。 |

### `ttt init`

在目前的目錄初始化設定。

```bash
ttt init --help                                     # 列出設定參數
ttt init --source linear --team ENG --user alice@example.com --labels Frontend,Backend
ttt init --source trello --team 'Product Board'      # 選擇 Trello 看板
ttt init --source local --team MP --yes              # 不經提示直接建立本機看板
ttt init --source github --repo owner/name -y        # 透過 gh 讀取 GitHub 儲存庫的 issue
ttt init --source gitlab --project group/name -y     # 透過 glab 讀取 GitLab 專案的 issue
ttt init --force                                    # 覆寫既有設定
```

請用環境變數提供憑證；對應的參數為 `--api-key`、`--trello-key` 和 `--trello-token`。
本機來源另支援 `--email`、`--members`、`--team-name` 和 `--statuses`。
GitHub 來源接受 `--repo`、`--host`、`--key`、`--in-progress-label` 和 `--in-review-label`。
GitLab 來源以 `--project` 取代 `--repo`，接受同樣的旗標，另加 `--canceled-label`。
兩種 forge 都接受 `--auth cli|token` 與 `--token-env <名稱>`（見[無人值守的設定與 forge 驗證](#無人值守的設定與-forge-驗證)）。
在 Unix 上，ttt 新建或覆寫個人檔案時都將權限設為 `0600`。`TTT_CONFIG_HOME` 必須放在工作目錄外。

### `ttt sync`

從設定的來源更新 `cycle.toon`。

```bash
ttt sync                 # 抓取 Todo 與 In Progress 的票
ttt sync --all           # 連其他狀態一起抓
ttt sync MP-123          # 只抓指定的票（Trello 用卡片的 shortLink；GitHub 和 GitLab 用 42 或 SKALD-42）
ttt sync --update        # 先推送本機的狀態變更再抓取
```

同步會依 `local.toon` 的 `current_user` 與已設定的標籤篩選；清空 `current_user` 即可同步全團隊，但 Linear OAuth 仍須指定使用者身分。
工時估計會保留。
remote 模式下每張票的狀態以來源為準。
local 模式下，等待 `--update` 推送的本機變更（認領、審查、完成）會一直保留，直到來源顯示已套用或這張票結案；即使期間有人在來源移動了這張票也一樣，下一次 `sync --update` 會從來源目前的狀態推送。
沒有東西要推送的本機狀態（例如受阻）會保留到來源那邊有人移動這張票為止。
在這台機器上進行中或審查中的票，只要在來源仍未結案，即使已不符篩選條件，也會留在 `cycle.toon`。
推送失敗的票，以及 local 模式下本機變更還沒被 `--update` 推上去的票，也同樣保留，之後的 `sync --update` 仍能推送；這種票只要在來源未結案，即使帶有 `exclude_labels` 中的標籤也不會被隱藏。
同步執行期間由其他指令新增，或改動了任何欄位的票（例如認領或工時估計），也會保留；其他指令在這段期間寫入的欄位，保留該指令寫入的值。
合併規則見 [docs/specs/2026-11-29-sync-merge.md](docs/specs/2026-11-29-sync-merge.md)。
只有 `--update` 會寫入來源：進行中推到進行中狀態，審查中推到測試狀態，已完成推到完成狀態，與 remote 模式的 `ttt done` 結果相同。
推送前會先到來源讀取每張票，以讀到的狀態為準：來源已套用的變更不再推送，已在來源結案（完成或取消）的票也不會被重新打開，這筆本機變更就此結束。
來源拒絕的票保留本機狀態，其他票照常推送，同步最後以結束代碼 3 結束。
`ttt sync <id> --update` 會先查到那張票，且只推送那張票。
同步失敗，或來源沒有指定的票（結束代碼 7）時，以非零結束代碼結束，`cycle.toon` 不變。
本機看板直接寫入磁碟，不需同步。
同步也會寫入它讀到的票的[工作存放區紀錄](#本機看板)；`--json` 在 `store` 回報改了什麼。

### `ttt claim`

把票移到進行中；`ttt work-on` 是同一指令的別名。

```bash
ttt claim                               # 互動選擇
ttt claim MP-123 MP-124                  # 領指定的票
ttt claim next 3 --dry-run               # 預覽優先度最高的待辦票
ttt claim MP-123 --order auto --project app  # 同時記進工單
```

已完成、已取消、審查中或受阻的票會列出並略過。
remote 模式下，領票前會先到來源讀取每張票，以來源為準，不看快取怎麼寫。
若 Linear 票或 Trello 卡片尚未指派，`claim` 會一次寫入狀態和負責人，讀回兩者確認後才記錄領票結果。
負責人是 `current_user` 設定的第一位使用者；缺少該使用者在來源的 ID 就不寫入，已有負責人的票則不改派。
已在進行中且指派給你的票，視為重新認領；即使換一台機器，只要用同一個帳號也一樣。
`claim` 會顯示「already yours」，在 `--json` 將 `data.reclaimed` 設為 `true`，只在本機記錄領票，不寫入來源，結束代碼為 0。
來源上已在進行中、但沒有指派給目前使用者的票（包括未指派的票）會遭拒，一張也不領。
若進行中且未指派的票確實是你的，請先在 Linear 執行 `ttt assign <id> -a <你的使用者代碼>`，或在 Trello 加入該卡片，再重新領票。
來源上審查中、已完成或已取消的票會列出且不認領，其他票照領，最後結束代碼為 3。
指派 Linear 票或 Trello 卡片前，`claim` 會再查一次狀態和負責人；任一項有變就不寫入，結束代碼為 8。
從最後一次查詢到寫入之間，別人仍可能改票，因為這兩個來源都無法在寫入時一併核對先前讀到的值。
若寫入後讀回來的票有其他負責人，`claim` 會回報衝突，結束代碼為 8。
來源拒絕移動的票維持原狀，`claim` 的結束代碼為 3。
快取沒有的票會從來源查回並存入快取，預覽時則不寫入；有任何一張票完全查不到，就一張也不領。
local 模式下，快取裡的票依快取決定；從來源查回的票則依上述 remote 模式的規則。
之後執行完整同步時，週期外的票會從快取移除；仍可用 `ttt done --from-remote` 完成這些票。

`next` 按優先度選出指派給你的待辦票。在本機看板上只選工作存放區認定可領的紀錄（Backlog、還在等別筆或要等到之後、指派給別人、或由 sb session、裝置或其他人持有的都不選）：先選你自己的，沒有就選未指派的，並記你為持有人。
`--order` 接受工單 ID 或 `auto`；後者會使用 `--project` 指定專案的開放工單（預設為存放 `.ttt` 的目錄），沒有就開下一張。
工單若不能收票，整批會在領票前遭拒。
票會先記進工單再移動來源狀態；來源拒絕的票會再從工單移除。

### `ttt estimate`

在 `cycle.toon` 以小時記錄人工工時估計。

```bash
ttt estimate 2.5                            # 估計目前進行中的票
ttt estimate MP-123 6 --note 'API pending'   # 記下工時與前提
ttt estimate MP-123 --clear                  # 移除估計
```

工時可以有小數；這是本機估計，不是任務來源的估計點數。

### `ttt done`

依設定的完成模式完成任務。

```bash
ttt done                                     # 完成唯一一張進行中的票
ttt done MP-123 MP-124 --message 'Merged'    # 兩張票共用一則說明
ttt done MP-123 --from-remote                 # 略過快取，或直接從 Todo 完成
ttt done MP-123 --commit 1a2b3c4 --repo ~/projects/app  # 記下另一個工作副本裡較早的 commit
ttt done MP-123 --force                       # 完成仍在工單上的票
ttt done --list closes.json                   # 多張票，各附自己的 commit 和說明
```

不用 `--from-remote` 時，除非票已符合略過條件，否則必須在進行中；用 `--from-remote` 可以直接完成 Todo 的票，不必先轉為 In Progress。
沒有 `--commit` 就不附上 commit；用 `-m` 只會貼出結案說明。
指定 `--commit` 時，Git 會從 `--repo` 或目前目錄讀取該筆提交。

參數套用到每個 ID；同一 ID 重複出現，即使大小寫不同也只算一次。
所有 ID 都須先查到並確認可處理；有任何 ID 不存在或不符合條件，整批都不會開始更新。
已完成的票，以及 `strict_review` 模式下已在測試狀態的票，會列出並略過。
每張票都有一行結果；驗證通過後，單張票的失敗不會中斷其餘票，但只要有失敗，結束代碼就不為零。
加上 `--message` 時，結束代碼為 0 代表來源上已有完成留言；若狀態已移動但留言失敗，`done` 會回報 `the completion comment is missing` 並以 3 結束，重跑時只會補貼一次留言。
列車合併後若要整批結案，請用 [`ttt order`](#ttt-order)。
在 Linear 上，最後一張未結的子票結案時若連帶移動了母票，該子票的結果行會寫出母票。
來源已完成結案、但讀回時失敗的票會列為失敗，原因會寫明票已結案；重跑同一個指令即可收尾。
在 Linear 或本機看板上已取消的票會被拒絕，與 GitHub、GitLab 相同。如果工作其實已經完成，先用 `ttt status <id> --set todo` 重新開啟，再結案。

`--list <file|->` 從檔案或 stdin 讀取 JSON 陣列，適合每張票各有 commit、儲存庫或說明的情況：

```json
[
  { "id": "MP-123", "commit": "1a2b3c4", "repo": "apps/web", "message": "Fixed the redirect" },
  { "id": "MP-124", "message": "Shipped in 1.2.0" }
]
```

只有 `id` 必填；`repo` 以目前目錄為準，省略時就是目前目錄。`commit` 記在完成留言裡，所以必須同時提供 `message`。
每張票都直接從來源讀取，與 `--from-remote` 相同，不必先領票。
清單格式錯誤或重複列出同一張票時，會在任何變更前以 2 結束。
之後每張票各自處理：找不到、仍由工單持有或被來源拒絕的票會列為失敗，其餘照常結案，結束代碼不為零。
本機工單仍持有的票（工單未結案，票在進行中或審查中，已交接的唯讀副本也算）會在任何變更前被拒絕：這種票由工單的寫入者在合併後用 `ttt order close` 結案。工單檔讀不出來時同樣會拒絕，並指出是哪個檔案。`--force` 會照樣完成，並印出警告。

### `ttt status`

查看或變更任務狀態。

```bash
ttt status                        # 顯示進行中的票
ttt status MP-123                 # 顯示指定的票
ttt status MP-123 --set +1         # 往下一個狀態
ttt status MP-123 --set blocked    # 標為受阻
```

`--set` 可用 `+1`、`-1`、`+2` 或 `-2` 在 `pending` → `in-progress` → `completed` 之間移動，也可直接指定這三個狀態。
用 `todo` 或 `done` 可指定來源對應的狀態；Linear 若已設定受阻狀態，`blocked` 會同步到 Linear。
remote 模式下，來源拒絕的變更不會改動這張票，結束代碼為 3。
來源接受退回待辦狀態的變更後，會一併歸還你在這張票[工作存放區紀錄](#本機看板)上的認領；由他人持有的紀錄維持原持有者。
在 Linear 和 Trello 上，若這台機器的 `cycle.toon` 記錄了 `claim` 領票時才把票指派給你，`ttt status <id> --set todo` 也會解除對你的指派。
沒有這筆紀錄時，`ttt` 會保留原負責人並顯示提示。

### `ttt show`

從本機快取或任務來源查看詳細資料或搜尋任務。

```bash
ttt show MP-123 --export                             # 把快取中的資料輸出成 Markdown
ttt show --label frontend --priority 1                # 找緊急的前端票
ttt show --remote --status Backlog --user me          # 找指派給你的 Backlog 票
ttt show --remote --any-cycle --creator me             # 找你建立的票，不限週期
ttt show --remote --query "print layout" --status Done  # 用關鍵字找已完成的票
ttt show --remote --any-cycle --user any --status Todo --priority urgent,high --json
ttt show --remote --any-cycle --open                  # 你所有未結的票，包括審查中和 Backlog
ttt show --remote --query "map marker" --status Closed --limit 20  # GitHub 或 GitLab：找已關閉的 issue，最多 20 張
```

遠端搜尋預設只查目前週期、設定的負責人，以及 Todo／In Progress；`--status` 與 `--user` 可分別取代對應的篩選條件。
`--open` 會列出所有未結狀態的票，包括 In Review 和 Backlog；須搭配 `--remote`，不能和 `--status` 或 `--query` 一起用。
只看自己的票用 `--user me`，只看未指派的票用 `--user unassigned`；`--user any` 會一併列出這兩種票和別人的票。
筆數旁會標明查了誰的票；不加 `--remote` 就只查本機快取。
多個狀態或優先度用半形逗號分隔，例如 `--status "Todo,In Progress"` 或 `--priority 1,2`，符合其中一個就會列出。
多個標籤也用逗號分隔，但票必須全部都有才會列出：`--label bug,ui`。
優先度可填 `0`／`none`、`1`／`urgent`、`2`／`high`、`3`／`medium`、`4`／`low`；值無效時結束代碼為 2。
查 Linear 清單時，加上 `--json` 可讀取到期日（若有設定）、子票狀態，以及仍在阻擋這張票的票號。
若清單或個別票的資料超過上限，ttt 會發出警告，並將 `data.truncated` 設為 `true`。

`--remote --query <text>` 會在來源搜尋標題與描述，不限週期、狀態或負責人：Linear 搜尋 `config.teams` 中的所有團隊，GitHub 和 GitLab 搜尋設定的儲存庫或專案，已關閉的 issue 也包括在內。Trello 和本機看板不支援。
GitHub 的搜尋索引可能比剛建立或修改的 issue 慢一點。
可加上 `--label`、`--status`、`--user`、`--priority` 或 `--creator` 縮小範圍。
`--limit <n>` 讓遠端搜尋最多回傳 `n` 張票，還有其他符合的票時會發出警告。
`--status`、`--label` 或 `--user` 的名稱在來源找不到對應時，`--json` 的 `data.unmatched` 會指出這個名稱，並列出可用的名稱。
`--creator` 和 `--any-cycle` 都須搭配 `--remote`；`--creator` 僅支援 Linear，接受 `me`、電子郵件地址或姓名。
有 `--creator` 而沒有 `--user` 時，不會按負責人篩選。
`--status Backlog` 會解除遠端的週期限制；Trello 沒有週期，`--any-cycle` 對它沒有作用。
在本機看板上，`--remote` 直接讀看板，不讀快取。

`ttt show <id> --remote --toon` 為程式印出一份 TOON 文件：`ticket`（id、標題、狀態、`state` 為 open 或 closed、優先序 `priority`、標籤、負責人、網址、描述）、`comments`（id、使用者、建立時間、內文），由舊到新，以及 `handoffs`：留言裡的[交接](#ttt-handoff)區塊，由新到舊。
進度訊息寫到 stderr，stdout 只有這份文件。

### `ttt comment`

在任務來源的票上新增留言。

```bash
ttt comment MP-123 --message 'Fixed the layout bug'  # 在指定的票留言
ttt comment -m 'Still investigating'                 # 在目前的票留言
```

`--message` 與 `--file` 必須擇一；省略 ID 時，須有一張目前在進行中的票。
`--file <路徑>` 原封不動地貼出檔案內容，`--file -` 則從標準輸入讀取，適合含換行或程式碼區塊、shell 引號難以保留的內文。

```bash
ttt comment SKALD-42 --file notes.md
printf '%s\n' "Line one" "Line two" | ttt comment SKALD-42 --file -
```

### `ttt comments`

直接從來源讀取一張票最近 10 則留言，由新到舊排列，不必先同步或認領。
每列依序顯示來源的留言 ID、作者、本機時間與 UTC 時差、全文長度（以 Unicode 碼位計）、附件數，以及首行預覽（最多 80 字）。
`[handoff]` 表示這則留言含有 `ttt pickup` 認可的作者署名交接紀錄。

```bash
ttt comments MP-123                            # 最近 10 則
ttt comments MP-123 --before "$id" -n 5        # 從這則留言往前看 5 則
ttt comments MP-123 --show "$id"               # 顯示表頭與完整原文
ttt comments MP-123 --show last                # 最新一則
ttt comments MP-123 --show 'last~1' --toon     # 倒數第二則，以 TOON 輸出
```

兩種讀法都支援 `--toon`：`ticket` 是票號，`comments` 是留言索引，讀取單則時則用 `comment` 傳回全文。
要看更早的留言，把末列 ID 傳給 `--before`，下一頁不會重複這一則。

### `ttt attachments`

```bash
ttt comments MP-123 --show last --attachments ./files --toon  # 最新留言的全文與附件
ttt attachments MP-123 --out ./files                         # 票的內文、附件清單及所有留言
ttt attachments MP-123 --comment "$id" --out ./files --toon   # 只讀指定留言的附件
```

票本身的檔案存入 `./files/ticket/`，留言的檔案則按留言 ID 分目錄存放。
留言索引只計算能辨認的附件連結，同一網址只算一次，不會下載。
下載 Linear 上傳檔、GitHub 附件、GitLab 專案上傳檔或 Trello 卡片檔案時，沿用工作區的登入身分。
外站網址只列為連結；轉址到另一台主機時不會轉送憑證。
本機看板可寫 `[計畫書](attachments/plan.pdf)` 這樣的相對連結；程式只會複製工作區 `attachments/` 目錄內的一般檔案。
每個檔案上限 50 MiB，下載逾時為 30 秒。若有檔案無法下載，`links` 會列出網址與原因，指令仍傳回留言及成功下載的檔案。
遇到 GitHub 私有圖片時，ttt 也會查看登入後讀到的原票或原留言 HTML；只有找到與該圖片相符的簽署網址時才下載，否則保留連結。
每個輸出目錄都有 `.ttt-attachments.json` 清單。重讀同一網址時，ttt 會比對檔案大小與 SHA-256，相符就沿用；使用者改過的檔案或無關的同名檔都不覆寫。
`--toon` 會傳回檔案清單；不加時，`comments --show` 維持 stdout 輸出留言原文，清單另寫到 stderr。

### `ttt declare` 與 `ttt pickup`

在 `handoff` 加上 `--risk`，說明這次改了什麼行為，出錯時誰會受影響。
只改一個模組填 `light`，跨模組或涉及共用介面填 `medium`；若變更的是相依套件、資料遷移、權限等整個專案仰賴的部分，填 `heavy`。
SHA 必須與完整的 `--head` 相同。`scope` 最多 160 字；`signals` 填 1 至 6 項，每項最多 80 字，以 `; ` 隔開。
若專案有評級指令，第一項填 `rated <tier> by <command>`；自行申報的等級若較低，下一項寫理由。

只要新增提交，就要用 `declare` 在新的 head 補申報，審查後的修正也算。若審查擴大了功能範圍，請在 `scope` 寫明。
本機有工單檔讀不出來時，`handoff --risk` 和 `declare` 會在貼出前拒絕，並指出是哪個檔案。

```bash
ttt declare SKALD-42 --risk "medium @ $HEAD40 | scope: 結帳金額 | signals: 兩條付款路由" --dry-run --toon
# 確認後，同一指令改用 --digest <digest> --at <time> 取代 --dry-run --toon。
ttt pickup SKALD-42 --toon
```

`pickup` 從來源讀取，不會認領票券。它和 `show <ticket> --remote` 都會讀出最新一份由留言作者署名的申報，不論來自 `handoff` 還是 `declare`。
有申報時，TOON 文件會包含 `risk`；不加 `--remote` 的 `show` 則讀取上次同步的留言。

### `ttt handoff`

把一張票經過驗證的狀態留在票上，交給下一個工作階段；那個階段可能在另一台機器上，沒有這台的 `.ttt`。內容是一則留言：一段簡短摘要（下一步、阻礙），加上一個 `toon ttt-handoff` 區塊。
它只貼出你預覽過的內容，而且只貼一次。

```bash
# 1. 預覽：檢查每個值，印出留言、摘要碼與時間；不貼出任何東西
ttt handoff SKALD-42 --branch feat/skald-42 --head 2b3c4d5 \
  --next 'Merge after the review' --reviewed-head 2b3c4d5 --review 'P0/P1=0' \
  --tests 'bun test tests/unit/lib @ 2b3c4d5 = pass' --pr 51 --dry-run
# 2. 貼出這則留言：同樣的參數，加上預覽給的摘要碼與時間
ttt handoff SKALD-42 ... --digest 4f1c2a9b0e7d3c58 --at 2026-11-30T10:00:00+08:00
```

預覽前每個值都會檢查，沒通過的值直接拒絕，絕不當成「回報」貼出：`--head` 必須是 `git fetch origin <branch>` 之後的 `origin/<branch>`（在該分支的 checkout 裡執行）；`--reviewed-head`（搭配 `--review`）與每個 `--tests` 的 commit 必須是這個 head 或它的祖先，測試結果須為 `pass` 或 `fail`；`--pr` 必須是這個 repo（不是 fork）裡開著、head 分支為 `--branch` 的 pull request（GitLab 為 merge request）；`--order` 必須是這台機器上持有這張票的工單。
貼出時須帶預覽給的 `--digest` 與 `--at`；由參數組出的留言和預覽不同時拒絕。`--dry-run --toon` 印出 `digest`、`at`，以及放在 `comment[1]{body}` 裡的完整留言。
票號、head、下一步與風險申報都相同時，重跑不會再貼。
`--blocker <文字>` 與 `--tests` 可重複；`--next` 與每個阻礙都只能一行。會讓區塊讀回後變樣的值會被拒絕：請改寫。

`--release` 在貼出前交回你的認領：拿掉你的指派，重讀票，只有在沒有其他人被指派時才拿掉進行中標籤，然後再讀一次。交回被拒時不貼出任何東西；交回成功但隨後貼出失敗時，指令以 3 結束：請不帶 `--release` 重新預覽。
以下情況拒絕：票沒有指派給你（在貼出任何東西之前）、來源沒有對應的進行中標籤、這台機器上有工單帶著這張票；後者請改用 `ttt order export <id> --handoff` 交出工單。工單檔讀不出來時，`--release` 也會拒絕，並指出是哪個檔案。

`ttt show <id> --remote --toon` 在 `handoffs` 下列出票上的交接區塊，由新到舊。
區塊的 `by` 是你在來源上的身分：GitHub 與 GitLab 用帳號，Linear、Trello 和本機看板用設定裡的 email，這些來源的留言作者是留言作者 id 對應的已設定使用者。只有留言作者就是區塊 `by` 的區塊才算數（不分大小寫）；使用 GitHub app installation token（`auth: token`、以 `--user` 初始化）時，app 的 bot 貼的留言也算，但只限 `source.github.app_slug`（init 的 `--app-slug <slug>`）指名了這個 app，且 GitHub 記錄這則留言是由 `<slug>[bot]` 透過該 app 貼出；沒有這項設定時，任何 app 都不算。其他人貼的區塊一律忽略：不會列出，也不會讓一次交接被當成已貼出。

### `ttt create`

在任務來源建票，並加入本機快取。

```bash
ttt create                              # 依提示互動輸入
ttt create --title 'Fix login' --description 'Redirect repeats' --assignee alice --priority 2 --label Bug --status Todo --no-interactive
ttt create --title 'Write regression test' --parent MP-123 --estimate 3  # 建立子任務並設定點數
ttt create --item L-3                   # 由工作存放區紀錄 L-3 建票，並綁定到它
```

使用 `--no-interactive` 時必須給 `--title`；`--assignee` 填設定中的使用者代碼，`--priority` 填 `0` 到 `4`，多個標籤用半形逗號分隔。
Trello 不接受 `--parent`；來源的估計點數僅適用於 Linear 和本機看板。
`--item` 以紀錄的標題與內文為預設值；紀錄已綁定、已結束、只提供給 sb 工作階段或不存在時，在建立任何東西之前就拒絕，本機看板上的 `--item` 也一樣。

### `ttt assign`

更換任務負責人。

```bash
ttt assign MP-123 --assignee alice   # 使用設定中的使用者代碼
ttt assign MP-123                    # 互動選擇使用者
ttt assign --assignee alice          # 更換目前那張票的負責人
```

找不到使用者代碼就會失敗；省略任務 ID 時，須有一張目前的任務。

### `ttt edit`

修改既有任務的欄位，或新增任務關聯。

```bash
ttt edit MP-123                        # 互動修改
ttt edit MP-123 --title 'Fix redirect' --description 'Login loops' --priority 2 --label Bug,Frontend --no-interactive
ttt edit MP-123 --estimate 3 --blocks MP-124 --blocked-by MP-120 --related MP-125  # 設定點數並新增關聯
```

省略 ID 時，會修改目前的任務。
`--label` 會取代現有標籤。設定裡沒有的名稱會略過並警告；加上 `--strict-labels` 則改到來源查詢，仍找不到就拒絕修改。
關聯參數會新增關聯，多個 ID 用半形逗號分隔。
Trello 不支援任務關聯或來源的估計點數。

### `ttt cancel`

把任務移到來源的取消狀態。

```bash
ttt cancel MP-123          # 取消前先確認
ttt cancel MP-123 --yes    # 略過確認
```

必須提供任務 ID；若來源找不到取消狀態，或來源是 Trello，指令會失敗。
在確認提示選擇不取消時，指令會正常結束，不變更資料。

### `ttt order`

列車的每一批票各有一張工單，存成一份 TOON 檔案。
工單從領票追蹤到 Done，記下各票的分支、MR、head、審查結果和測試紀錄。
多張票共用整合分支、要在合併後一起結案時，就用工單。

```bash
# 協調者：收票、記下驗證紀錄，再於列車 MR 交接
ttt claim MP-1 --order auto --project app
ttt order set app/2026-11-11-a MP-1 --branch feat/mp-1 --mr '!812' --head 1a2b3c4 \
  --review 'P0/P1=0' --tests 'bun test scripts/x = pass'
ttt order review app/2026-11-11-a MP-1
ttt order train app/2026-11-11-a --branch agent-train/2026-11-11-a --mr '!900'
ttt order seal app/2026-11-11-a --gated-head 5d6e7f8
ttt order export app/2026-11-11-a --handoff --to-pr 900   # 寫進列車 MR 的說明

# 整合者：先匯入，合併後再整批結案
ttt order import --from-pr 900
ttt order close app/2026-11-11-a --merged 9a8b7c6 --version v1.2.0 --dry-run
ttt order close app/2026-11-11-a --merged 9a8b7c6 --version v1.2.0
```

| 子指令 | 用途 |
| --- | --- |
| `open` | 開立專案工單；用 `--reviewer` 記下審查者。 |
| `list` | 列出工單；`--all` 也列出已結案的工單。 |
| `show` | 查看工單；`--toon` 印出原始資料。 |
| `set` | 記下票的資料，並附加測試紀錄。 |
| `review` | 把票移到測試；用 `--status` 指定要移到的狀態。 |
| `train` | 記下列車分支與 MR。 |
| `seal` | 停止收票，記下通過驗證的 head；每張審查中的票都須有 head 及針對它的審查結果，除非加上 `--force`。 |
| `drop` | 剔除指定的票並用 `--reason` 記下原因；`--notice` 會印出退回通知。 |
| `rework` | 在同一張工單把票送回進行中。 |
| `return` | 把票連同紀錄退回。 |
| `carry` | 把票連同紀錄帶到另一張工單（`--to`、`--from`、`--text`）。 |
| `export` | 印出可交接的區塊；`--handoff` 會將本機副本改為唯讀；`--to-pr <n>`（GitHub、GitLab）同時寫進該 pull request 或 merge request 的說明。 |
| `import` | 讀取已交接的工單或退回通知（`--id`、`--force`、`--returns`、`--order`）；`--from-pr <n>` 從 pull request 或 merge request 的說明讀取工單。 |
| `reclaim` | 對方退回工單卻未匯出時，取回寫入權。 |
| `close` | 合併後整批結案。 |

列車上的票由工單目前的寫入者在合併後結案（`ttt order close`）；協調者只確認票已結案，工單仍持有票時 `ttt done` 會拒絕。
完整規則與指令參數請見 [工單](./docs/work-orders.zh-TW.md)。

### `ttt migrate`

把 ttt 3 看板搬進工作存放區（ttt 4），或把本機看板移轉到 Linear 團隊。

```bash
ttt migrate --to-store               # 把 .ttt/local 搬進工作存放區
```

`--to-store` 把每張票變成一筆工作存放區紀錄，並保留原 ID（`GAM-1` 仍是 `GAM-1`，編號接著往下）。若 sb 的 pool 先建立了存放區，存放區保留自己的前綴，看板原 ID 則成為仍可指到該紀錄的舊 ID。留言、負責人、受阻關聯、估計點數、優先度、標籤與看板狀態都會搬過去；`.ttt/local` 改名為 `.ttt/local.migrated`。失敗後重跑只會建立還沒進存放區的票。

```bash
ttt migrate --to linear --dry-run    # 只列計畫，不寫入
ttt migrate --to linear --team ENG   # 移轉到指定團隊
ttt sync                             # 從 Linear 更新快取
```

須有 Linear 憑證；憑證若可存取多個團隊，用 `--team` 填團隊代碼、名稱或 ID。
會移轉狀態（優先選同名狀態，否則用同類型的第一個狀態）、標籤（缺少就建立）、優先度、估計點數、上層任務、留言（在內文保留原作者和日期），以及阻擋與相關任務關聯。
負責人先比對電子郵件地址，再比對不重名的姓名；找不到對應使用者，該票就不指派。
計畫會列出無法移轉的項目：不在團隊點數量尺上的估計、週期、建立者，以及開始、完成和取消日期。

每一步送出前都會寫入紀錄與目標 ID；中斷後可接著做，不會重複建票，也會把本機修改以更新送出。
移轉時會上鎖，不允許同時執行另一場移轉。
全部成功後才會切換設定，並將快取和工單改用 Linear ID。移轉紀錄是個人目錄裡的 `migration-linear.toon`；看板上仍在進行的紀錄留在工作存放區，並綁定到對應的 Linear issue。
移轉在讀取任何資料前，會先記下 `.ttt/migration.toon`；若有會寫入資料的指令正在執行（這類指令執行期間會在 `.ttt/leases/` 留下租約），移轉會拒絕開始。只要這個檔案存在，所有會寫入票、工單、看板或設定的指令（包括 `ttt init`）一律拒絕執行，避免同一張票以兩個 ID 被誤處理。從 3.21 起，該檔只記錄計畫編號；計畫放在個人目錄。中斷後重跑 `ttt migrate --to linear`，ttt 會先核對個人計畫、工作區與移轉紀錄，再接續執行。在規劃之前，切換尚未寫入任何東西：以 Ctrl+C 或 SIGTERM 中止時，移轉會自行刪除該檔；若程序被強制終止而留下該檔，可依拒絕訊息所述，安全地重跑或刪除。

**升級至 3.21 前移轉就中斷了？** 舊版將切換計畫存在工作區。Git 裡的檔案不能證明計畫由誰建立，所以 3.21 不會執行或刪除它。請還原移轉中斷後留下的可信原工作區備份，包含未納入 Git 的 `.ttt`，並核對 `.ttt/local/migration-linear.toon` 的 Linear 團隊。在還原的工作區以 `ttt --version` 確認版本與當初啟動移轉的相同，再執行 `ttt migrate --to linear`。紀錄出現 `finished_at` 且 `.ttt/migration.toon` 已消失後，再升級這個工作區。若無法確認備份來源，不要用舊版執行其中的計畫。
唯讀指令照常可用。
如果工單還在處理一張本機看板已找不到的票，程式會拒絕移轉，避免該 ID 指向錯誤的票。

### `ttt skills` / `ttt skill`

列出或印出已安裝 CLI 隨附的技能指引。

```bash
ttt skills                                          # 列出技能、分頁與 CLI 版本
ttt skill managing-linear-tasks                     # 印出主要指引
ttt skill managing-linear-tasks orders-coordinator   # 印出協調者分頁
ttt skill managing-linear-tasks orders-integrator    # 印出整合者分頁
```

CLI 從已安裝套件內的 `bundled-skills/<name>/index.md` 或 `<page>.md` 讀取指引，不從目前的工作目錄讀取。

### `ttt config`

查看或修改設定。

```bash
ttt config show      # 顯示設定；直接執行 ttt config 也一樣
ttt config status    # 設定 Todo、In Progress、Done 與測試狀態的對應
ttt config filters   # 設定要納入與排除的標籤
ttt config teams     # 選擇團隊
ttt config paths --json  # 列出 project、config、local、env、cache 與 cycle 的實際路徑
```

### `ttt capabilities`

回報這個 ttt 與工作區的任務來源能做什麼，讓程式在依賴某個指令前先確認。

```bash
ttt capabilities          # 版本、功能、支援的來源，以及目前來源的能力
ttt capabilities --toon   # 同樣內容，輸出為一份 TOON 文件
```

它只讀已安裝的版本與工作區設定，不連到任務來源，也不寫入檔案。
`--toon` 印出 `ttt`（版本）、`features`（`capabilities`、`show-toon`、`comment-file`、`comment-read`、`attachments`、`handoff`、`json`、`risk-declaration`、`work-store`、`create-item`、`list-fields`、`source-search`、`done-list`、`strict-labels`、`quick-action-guard`）、`sources`，以及 `workspace`：來源、forge 上的專案、代碼與 `auth`，還有來源的能力（`claims`、`reviews`、`cancels` 等）。不在工作區內時，`workspace` 為 `null`。

## 設定

### 專案檔案與個人檔案

```text
.ttt/
├── project.toon    # 選用：透過 Git 共用的專案設定
├── cache.toon      # 標籤 ID 與屬性（不納入 Git）
├── cycle.toon      # 週期快取與本機工時估計
├── orders/         # 工單：<project>/<code>.toon
├── output/         # 下載的附件
└── local.migrated/ # 執行 ttt migrate --to-store 後的 ttt 3 看板
```

`ttt init` 只問一次是否讓 Git 追蹤 `project.toon`。建議共用，但 init 不會替你暫存或提交。沒有互動終端時，除非指定 `--share-project`，設定只留在本機；也可用 `--no-share-project` 明確拒絕。`.ttt/` 的其他內容一律忽略，包括租約與工單；本機看板在工作存放區，不在工作目錄裡。

共用檔記錄任務來源、forge 主機、儲存庫或專案、代碼、團隊或看板 ID、狀態與標籤對應、完成模式、狀態來源及 QA 團隊。若儲存庫公開，提交這份檔案就可能公開 Linear 團隊或 Trello 看板的 ID。遠端為公開或查不到可見性時，init 會提醒你。

Linux 與 macOS 的個人設定放在 `$XDG_CONFIG_HOME/ttt`（預設 `~/.config/ttt`）；Windows 放在 `%APPDATA%\ttt`。各平台均可用 `TTT_CONFIG_HOME` 指定位置。子目錄 `projects/<hash>/` 按主工作目錄在磁碟上的實際路徑區分，只讀檔案、不執行 `git`：同一儲存庫登錄的 Git worktree 與 submodule 都共用主（上層）專案的目錄，另一份 clone 則有自己的設定；本身有 `.ttt/` 的 submodule 也有自己的目錄（它的 worktree 共用這個目錄）。其中的 `work/` 就是工作存放區。ttt 3 以舊雜湊存放的設定會搬過來一次。`config.toon` 放使用者名單與來源的私人資料；不共用專案時，專案設定也放在這裡。`local.toon` 放 `current_user`、認證方式、權杖變數名稱、共用選擇與已確認的連線目標。選用的 `.env` 在同一目錄。Unix 上個人檔案權限為 `0600`、目錄為 `0700`；Windows 繼承目錄的存取權限。

複製儲存庫後，執行 `ttt init`，為畫面上的目標設定個人身分與憑證。非互動設定若連到自架 forge，還需指定 `--host`。共用檔的目標一旦改變，ttt 就會停止連線，直到你再用 `ttt init` 確認。舊有 `.ttt/config.toon`、`local.toon` 與 `.env` 仍可使用；執行 `ttt init --share-project` 可移轉未受 Git 追蹤的個人檔案。依提示確認目標；非互動模式須明確指定儲存庫、專案、團隊或看板，自架 forge 另需指定 `--host`。移轉後舊檔仍由 Git 忽略。整合程式可用 `ttt config paths --json` 取得實際路徑，無須自行判斷新舊配置。

### 環境變數

| 變數或參數 | 用途 |
| --- | --- |
| `LINEAR_API_KEY` | Linear 個人金鑰，優先於 OAuth。 |
| `LINEAR_ACCESS_TOKEN` | Linear OAuth 存取權杖；未設定個人金鑰時使用。 |
| `LINEAR_CLIENT_ID` | Linear OAuth 應用程式 ID；前兩種憑證未設定時，搭配密鑰使用。 |
| `LINEAR_CLIENT_SECRET` | Linear OAuth 應用程式的密鑰。 |
| `LINEAR_OAUTH_SCOPE` | 應用程式權杖的權限範圍；預設為 `read,write`。使用該應用程式的每個地方都要設定相同範圍。 |
| `LINEAR_OAUTH_TOKEN_CACHE` | 權杖快取路徑；預設為 `$XDG_STATE_HOME/team-toon-tack/linear-oauth-<hash>.json`，未設定狀態目錄時使用 `~/.local/state`。 |
| `LINEAR_TTT_USER` | 未設定 `current_user` 時採用的 OAuth 身分（電子郵件地址、設定中的使用者代碼或 Linear ID）。 |
| `TRELLO_API_KEY` | Trello 必填的 API 金鑰。 |
| `TRELLO_TOKEN` | Trello 必填的授權權杖。 |
| `GH_TOKEN`、`GITLAB_TOKEN` | `auth: token` 用的 forge 權杖；其他名稱以 `--token-env` 指定。`auth: cli` 不使用。 |
| `TOON_DIR` | 指定設定目錄；未指定就用最近一層找到的 `.ttt`，找不到則使用目前目錄下的 `.ttt`。 |
| `TTT_ACTOR` | 工單寫入者的名稱；預設為 `<current_user>@<hostname>`。 |
| `--dir` / `-d` | 優先於 `TOON_DIR`；`create`、`edit` 和 `comment` 不認得全域的 `-d`，請用 `--dir`。 |

### Linear、Trello、本機看板、GitHub 與 GitLab 用語對照

| 概念 | Linear | Trello | 本機看板 | GitHub | GitLab |
| --- | --- | --- | --- | --- | --- |
| 任務集合 | 團隊 | 看板 | `board.toon` 內的團隊代碼 | 單一儲存庫 | 單一專案 |
| 任務 | Issue | 卡片 | `issues/<KEY>-<n>.toon` | Issue（`<KEY>-<編號>`；拒絕 pull request） | 一般 issue（`<KEY>-<IID>`；拒絕 merge request、incident 和 work item） |
| 狀態 | 工作流程狀態 | 清單 | 附有類型的狀態 | 開啟／關閉與對應的標籤 | 開啟／關閉與對應的標籤，含取消 |
| 標籤 | 標籤 | 標籤 | 標籤 | 標籤 | 標籤 |
| 衝刺週期 | Cycle | 不支援 | `current_cycle`（選用） | 不支援 | 不支援 |
| 上層 | 上層任務 | 不支援 | `parent` | 子 issue（`create --parent`） | 不支援 |
| 關聯 | 阻擋／相關 | 不支援 | `relations` | 不支援 | 不支援 |

## 授權

[MIT](./LICENSE)
