# 工單

繁體中文 | [English](./work-orders.md) · [回到 README](../README.zh-TW.md#ttt-order)

工單把一批列車的票和驗證紀錄放在一起，從領票追蹤到 Done。
協調者負責領票並記錄工作者的回報；交接後由整合者接手，在合併後整批結案。
同一時間只有一方可以寫入工單。

## 儲存與身分

工單存在寫入者電腦的 `.ttt/orders/<project>/<code>.toon`；不要將它納入 Git。
程式先寫到暫存檔，再重新命名到正式路徑；同一專案的寫入須取得同一把鎖，依序處理。
預設專案是存放 `.ttt` 的目錄。
`owner` 與紀錄使用 `TTT_ACTOR` 指定的寫入者名稱；未設定時用 `<current_user>@<hostname>`。

## 工單階段與票的狀態

工單依序經過 `open` → `sealed` → `merged` → `closed`。
每個專案只能有一張開放工單；`ttt claim --order auto` 會使用該工單，封單後則開下一張。
未指定 ID 時，工單 ID 為 `<project>/<YYYY-MM-DD>-<next letter>`。
若明確指定的工單不能收票，指令會在領任何票前失敗。
票會先記進工單，再移動任務來源的狀態；來源拒絕的票會再從工單移除。

票的狀態有 `in-progress`、`in-review`、`dropped`、`returned` 和 `done`。
已剔除或退回的票不妨礙封單或結案；`close` 不會完成這些票，其他工單可以收下它們。
同一專案內，一張票同一時間只能上一張工單；第一張工單剔除或退回該票前，第二張不能用 `claim`、`carry` 或 `review` 收下它。

## 審查、封單與返工

`review` 將票移到測試狀態，不更換負責人，並在工單記為 `in-review`。
指定了 `--status` 就用指定的狀態，否則依序查 `status_transitions.testing`、`dev_testing_status`。
只要不違反一票一工單的規則，開放工單就能收下原本不在工單裡的票；Done 和 Canceled 的票維持原狀。

張貼帶有 `--risk` 的交接或 `declare` 補申報後，持有該票的本機可寫工單會記下申報。若工作者在 ttt 以外回報，請用 `ttt order set <order> <ticket> --risk "<line>"` 原文抄入。匯出和匯入時申報隨票轉交；結案會檢查票上是否有更新的申報，並將申報記在合併留言。

`set --review` 把審查結果綁定到該票目前的 head，存在 `review_head`。
若 `set --head` 改了 head 卻沒附新審查結果，`show` 會顯示 `stale: reviewed <old>, head now <new>`。
在票還沒有 head 時記下的審查結果，或沒有 `review_head` 的舊紀錄，不綁定任何 head：`show` 會顯示 `stale: review not recorded for a head, head now <head>`；票還沒有 head 時則顯示 `..., no head`。測試紀錄保留當時執行的 SHA。

`seal` 會停止收票，且要求每張票都在審查中、已剔除或已退回。
每張審查中的票都須有 head，且有針對該 head 的審查結果；`seal --force` 可在缺 head、審查結果缺漏或過期時仍封單。
再次封單會記下新的驗證通過 head。
已封單的工單遇到 `set --head` 或 `--review`、`drop`、`return` 時，會和 `rework` 一樣重新開放並清除通過驗證的 head；須重新驗證並封單。
已合併的工單拒絕 `set` 與 `drop`；合併沒帶上的票請用 `return` 退回。
`rework` 會把審查中的票在工單與任務來源都移回 `in-progress`，負責人不變。
已封單的工單會重新開放並清除原先通過驗證的 head；用 `set` 記下新的 head 與驗證紀錄，再執行 `review` 並重新封單。

```bash
ttt order rework app/2026-11-11-a MP-1 --reason 'gate red'
ttt order set app/2026-11-11-a MP-1 --head 2b3c4d5 --review 'P0/P1=0'
ttt order review app/2026-11-11-a MP-1
ttt order seal app/2026-11-11-a --gated-head 6e7f8a9
```

## 剔除、退回與帶票

`drop` 不更動任務來源的狀態。
`drop --notice` 把 `toon ttt-return` 退回通知區塊印到標準輸出，把給人看的訊息印到標準錯誤輸出，接手的一方就能用 `carry --text` 讀取通知。

寫入者（通常是整合者）用 `return` 把票退回給協調者。
它保留每張票的完整紀錄，加上退回人、時間和原因，並在任務來源把票移回進行中，不更換負責人。
它會印出 `toon ttt-return` 退回通知區塊，可以重複執行。
工單已結案時不會變更任何資料，也可省略 `--reason`；通知只列出指定且已剔除或退回的票，已帶到別張工單的不列入。

協調者用 `carry` 把票以 `in-progress` 帶入另一張開放工單，保留分支、MR、head、審查結果和測試紀錄，並新增 `carried_from` 紀錄。
`--to auto` 會使用或開立 `--project` 指定的工單，預設沿用原工單的專案。
歷程從 `--from` 指定的工單讀取；未指定來源時，使用該專案最新一張含有該票的本機工單；也可用 `--text` 提供通知或工單區塊。
若這台電腦能寫入原工單，就在原工單將票標為剔除，原因記為 `carried to <order>`。
若本機不能寫入原工單，票須先剔除或退回；已交接的工單中仍在進行或審查的票不能帶走。
`carry` 不更動任務來源的狀態。

```bash
ttt order return app/2026-11-11-a MP-2 --reason 'waits for MP-9' > notice.md
ttt order carry MP-2 --to auto --project app --text notice.md
```

## 交接、匯入與取回寫入權

`export` 會印出工單區塊，可貼到 MR 說明或交接單。
匯出時會先從來源讀取進行中和審查中票券的最新申報，因此也能收到工作者在另一份儲存庫副本貼的補申報。若要離線匯出工單上已記錄的值，加上 `--cached-risk`。已交接或結案的副本保留原來的紀錄。

`export --handoff` 會把本機副本改為唯讀；接收方用 `import` 取得寫入權。
只有以 `--handoff` 匯出的區塊能匯入：一般匯出後，寄出方仍能寫入。
可寫入的本機副本一律不會被覆寫；本機已交接的副本只接受接收方之後交接回來的版本，不接受自己交出的那個區塊，也不接受交接前的舊區塊。
`--force` 會略過這些檢查。
用 `--id` 可從輸入中選擇指定工單。

匯入退回通知會在本機副本記下通知，就算該副本已交接也一樣；寫入者不變。
之後匯入工單時，若匯入的副本不知道這筆退回，會保留它；若那張票在匯入的副本已完成，則拒絕匯入。
保留退回會改變這批票，所以已封單的匯入副本會和對它執行 `return` 一樣重新開放，並清除通過驗證的 head；須重新驗證並封單。
輸入同時有工單區塊和退回通知時，用 `--order` 或 `--returns` 指定要匯入哪一種。
已交接的副本會拒絕寫入指令：請匯入退回的工單；若對方退回卻沒有匯出，則用 `reclaim` 取回寫入權。

## 放在 pull request 與 merge request 的工單

GitHub 或 GitLab 工作區的工單，可以放在該工作區儲存庫裡列車 pull request 或 merge request 的說明中。
`export <id> --handoff --to-pr <n>` 會交出本機副本，把區塊寫在 `<!-- ttt-order:start -->` 與 `<!-- ttt-order:end -->` 之間，說明的其餘內容一個位元組也不改，寫完再讀回確認；說明裡沒有這兩個標記時，會接在原文之後補上。
`import --from-pr <n>` 只讀標記之間的內容，檢查與一般匯入相同。
`<n>` 可以是 `42`、`#42` 或 `!42`、`<repo>#42`，或 pull request、merge request 的網址；issue、其他儲存庫或其他主機一律拒絕。
不加 `--handoff` 的 `export --to-pr` 用來更新 PR 上的區塊，本機副本仍是寫入者。

`export --to-pr` 會拒絕從已交接的副本匯出，也拒絕覆蓋 PR 上屬於別張工單或版本較新的區塊，所以舊副本不會蓋掉接收方等著匯入的交接。
交接後若寫不進說明，指令以非零結束代碼結束：用 `reclaim` 取回副本再匯出一次。
其他任務來源會拒絕 `--to-pr` 與 `--from-pr`；請改貼印出的區塊。

```bash
ttt order export app/2026-11-11-a --handoff --to-pr 900   # 協調者
ttt order import --from-pr 900                           # 整合者
```

## 誰來結案

車上的票跟著工單走時，由工單目前的寫入者在合併後結案（`ttt order close`），協調者只在收到通知時確認票已結案。不在任何工單上的票由協調者結案。todo 面板和看板從不結案。

本機工單仍持有的票（工單未結案，票在進行中或審查中，已交接的副本也算），`ttt done` 會拒絕並指出該工單的結案指令。工單檔讀不出來時也會拒絕，並指出是哪個檔案。`--force` 會照樣完成，並印出警告。
收到整合者「已合併」的通知時，協調者用 `ttt show <ticket> --remote` 確認工單已把票結案。

## 合併後結案

列車合併後執行 `close --merged <sha>`；`--dry-run` 只預覽，不寫入。
每張審查中的票都走與 `ttt done` 相同的完成流程，因此會套用 `completion_mode` 和上層任務更新規則。
每張完成的票會收到一則留言，記下該票的 MR、合併 commit、版本（若有提供）與工單 ID。
已剔除或退回的票不會異動。
`status_source: local` 時，`close` 一樣會在任務來源完成這些票。來源仍是 Todo 或 In Progress 的票，若與 `cycle.toon` 上次看到的狀態相同，表示審查從未推送，照常結案；若來源在那之後把它退回（例如 `sync --update` 已推送審查之後），則和 remote 模式一樣拒絕。`sync --update` 推送審查時會在 `cycle.toon` 記下時間，所以即使之後單純的 `sync` 把退回的狀態抄進 `cycle.toon`，仍會拒絕；之後在本機再跑 `order review` 或 `rework` 會清掉這筆紀錄，因為新的審查還沒推送。
同一張工單一次只跑一個 `close`：第二次執行會等第一次結束，最多五分鐘，再略過已完成的票。

若任務來源的票已取消，或封單後已移出審查狀態，須先剔除該票或把它送回審查，才能結案。
結案要求票進入 Done；若完成模式把票留在測試狀態，該票處理失敗，工單維持 `merged` 而不會進入 `closed`。
這會發生在 `strict_review`，或在 `upstream_strict` 下沒有上層任務、因此改把票本身移到測試時。
排除失敗原因後可重跑；已完成的票會略過，不會重複留言。

## 指令參數

| 子指令 | 參數 |
| --- | --- |
| `open` | `[<project>/<code>] [--project <p>] [--reviewer <name>]` |
| `list` | `[--project <p>] [--all]` |
| `show` | `<id> [--toon]` |
| `set` | `<id> <ticket> [--branch <b>] [--mr <mr>] [--head <sha>] [--review <verdict>] [--risk <line>] [--tests "<cmd> [@ <sha>] [= <result>]"]...` |
| `review` | `<id> <ticket>... [--status <name>]` |
| `train` | `<id> [--branch <b>] [--mr <mr>]` |
| `seal` | `<id> --gated-head <sha> [--force]` |
| `drop` | `<id> <ticket> --reason <text> [--notice]` |
| `rework` | `<id> <ticket> --reason <text>` |
| `return` | `<id> <ticket>... --reason <text>`（工單已結案時可省略原因） |
| `carry` | `<ticket>... --to <id\|auto> [--project <p>] [--from <id> \| --text <file\|->]` |
| `export` | `<id> [--handoff] [--to-pr <n>] [--cached-risk]` |
| `import` | `<file\|-> \| --from-pr <n> [--id <id>] [--force] [--returns \| --order]` |
| `reclaim` | `<id>` |
| `close` | `<id> --merged <sha> [--version <v>] [--dry-run]` |

`list --all` 會列出已結案工單；`show --toon` 會印出儲存的 TOON。
`set` 記錄各票的資料；`train` 記錄整合分支及其 MR。
每個 `set --tests` 會附加一筆測試紀錄；SHA 預設用該票的 head，結果預設為 `pass`。
協調者到整合者的交接範例請見 [`ttt order`](../README.zh-TW.md#ttt-order)。
