# Ops v3 · Finder 式營運工作區

只供設計討論。所有項目、人物脈絡、對話、數字、執行紀錄及審批均為虛構。沒有真實帳號、電郵、訂單號、賣家 ID、金鑰或外部連線。交付檔案：`index.html`、本文件及 [project-yaml.md](project-yaml.md)。

## 相對 v2 的改動

- 左側改成 CloudCLI / Finder 式垂直樹，五個項目資料夾，固定四個子節點：對話、自動化、儀表板、審批。審批節點保留；數量為零只隱藏 badge，確保每個資料夾結構一致。
- 參考 `SidebarProjectItem.tsx`、`SidebarProjectSessions.tsx`、`SidebarSessionItem.tsx` 與 `CommandCenterProjectIcon.tsx`：44px 項目列、38px 對話列（手機 44px）、12px chevron、16px outline folder、20px 縮排與 7px 內距、左側連接線、provider 符號、相對時間、訊息數、hover 與淡綠選取背景。符號是離線近似圖示。
- 首頁改成「今日」：按項目列出自動化與可配置迷你 widgets，頂部只有審批／用量連結列。普通導航不再出現項目牆卡片；只在明確進入牆模式時顯示只讀監察面板。
- 資料夾支援拖拉及鍵盤排序；次序與展開狀態儲存在瀏覽器本機。
- 對話有獨立訊息畫面及停用 composer；自動化有列表、歷次執行選擇、步驟時間線及 monospace 日誌。
- 全部 JavaScript 包在 IIFE，避免 v2 曾出現的 `top` / `window.top` 衝突；沒有全域函數或狀態宣告。
- inline CSS 直接複製 `src/modules/command-center/theme.css` 的 light `:root:root` / dark `:root.dark` token 值。沒有讀取或依賴外部 CSS。

## 今日 · 以自動化為中心

每組標題連到項目儀表板；組內列出全部自動化，整行連到對應執行詳情。每行包含有圖示及文字的四種狀態（跑緊／完成／失敗／排咗期）、開始或結束／排期時間、一句結果與下次時間。有今日失敗的項目優先，其次跑緊，層內沿用使用者樹次序；拖拉或鍵盤重排即時反映到今日。

頂部只留「✋ 5 項等審批 · 今日 270k tokens · US$ 2.70」連結列。審批開啟全部審批；tokens／US$ 展開小型用量明細。沒有大型審批、失敗或用量欄。

每項目 `today.widgets` 可選 0–2 個 widget，共用 dashboard renderer：eBay 卡牌 mini-table（正折讓 +25.0%）、研究 mini-list、電商 metric（48 訂單，與 dashboard 相同）。Radar AI 沒有 widget；Vasco OS 今日無活動，預設收成一行，點擊或鍵盤可展開兩個自動化的昨日紀錄。迷你表格會在手機寬度換行，不產生橫向頁面捲動。

固定快照為 2026-12-05 14:50 HKT。Vasco OS 用量及徽章為零；預算審批改屬 Radar AI，該項目用量 105k／US$ 1.05。全部共 4 跑緊、2 失敗、5 等審批。低庫存提醒一致為已啟用、事件／手動觸發、14:40 失敗（source_label 缺失）。樹、今日、列表、詳情及牆共用 automation fixtures 和推導小計。

新增設定規格、驗證、安全規則及四個 YAML 例子見 [v3 project-yaml.md](project-yaml.md)。這是 [v2 契約](../ops-v2/project-yaml.md) 的補充，並非後端實作。

## 開啟

直接用 Edge 開啟檔案，毋須安裝套件或啟動 server：

```text
design/ops-v3/index.html
```

HTML 自包含，inline CSS + vanilla JS + fixtures，沒有 CDN、fetch、外部字型或圖片。首次預設 light / today；本機儲存可能影響樹次序與展開狀態。

## URL 參數

所有畫面支援 query 入口，也支援 `#/view?project=...&id=...`。Hash 的 view 及參數優先於 query；其他 query 參數保留。

| 參數 | 值與行為 |
|---|---|
| `view` | `today`（預設）、`session`、`chats`、`automations`、`automation`、`dashboard`、`approvals`、`all-approvals`、`wall-setup`、`wall` |
| `theme` | `light`（預設）或 `dark`；使用 query。切換按鈕更新 query。牆模式永遠 dark。 |
| `project` | `vasco-os`、`wsl-research`（預設）、`radar-ai`、`ebay-cards`、`shop` |
| `id` | 對話：`s1`–`s3`，研究額外有 `s4`；自動化：`a1`–`a2`，電商額外有 `a3`。省略時用第一項。ID 在各項目內有效。 |
| `expand` | Query，逗號分隔項目 ID，指定初次展開的資料夾，覆蓋儲存狀態；`expand=` 全部收起。指定時子分類預設收起，可再點開。省略時用本機狀態，直接連到對話／自動化會展開其祖先。 |
| `today_expand` | 今日頁逗號分隔項目 ID，如 `vasco-os`，展開無活動項目；與 sidebar 的 expand 獨立。 |
| `usage` | 今日頁設為 `1` 展開用量明細。 |
| `chrome` | `0` 隱藏頂欄及樹，適合獨立儀表板；省略時顯示工作區。 |
| `wall` | Query 或 hash query，逗號分隔項目 ID；省略時顯示全部，空值則無項目。忽略未知 ID。 |
| `filter` | 全部審批頁的項目 ID，或 `all`；篩選器同步更新 hash，可直接截圖。 |

範例尾碼（加在上述檔案 URL 後）：

```text
?view=today&theme=light
?view=today&theme=dark
?view=today&theme=dark&today_expand=vasco-os
?view=today&usage=1
?view=automation&project=shop&id=a3
?theme=dark&view=session&project=wsl-research&id=s1
?view=chats&project=vasco-os
?view=automations&project=shop
?view=automation&project=radar-ai&id=a2
?view=dashboard&project=wsl-research&theme=light
?view=dashboard&project=shop&theme=dark
?view=dashboard&project=shop&chrome=0&theme=light
?view=approvals&project=shop
?view=all-approvals&filter=shop
?view=wall-setup&wall=wsl-research,shop
?view=wall&wall=wsl-research,shop
?theme=dark#/dashboard?project=shop
?theme=light#/automation?project=radar-ai&id=a2
#/all-approvals?filter=shop
```

無效 view / project 顯示找不到畫面；無效 session / automation ID 顯示空狀態。瀏覽器上一頁／下一頁可還原 hash 導航。相對時間是固定示例，牆時鐘採 Asia/Hong_Kong。

## 操作

- 點資料夾或 chevron 展開／收起；點「對話」「自動化」文字同時選取並展開；儀表板與審批為 leaf。底部「全部審批 N」「牆模式」不隨樹捲動。
- `Tab` 進入樹的單一 roving tab stop；`↑/↓` 移到上一／下一可見節點，`→` 展開或進入第一個子節點，`←` 收起或移到父節點，`Home/End` 移到首／尾，`Enter/Space` 選取或切換資料夾。焦點與選取分開，方向鍵不會換右側畫面。
- 拖拉資料夾到另一資料夾上／下半部，綠線表示插入位置。資料夾有焦點時 `Alt+↑/↓` 移動次序，觸控可配合硬件鍵盤；未提供觸控拖拉。
- `localStorage` key：`vasco.ops.v3.ui`。讀寫及 JSON 解析都有 try/catch，儲存不可用時只保留當次記憶體狀態。新項目會補到已存次序末尾；不含真實資料。清除此 key 即重設。
- 760px 以下樹變成 overlay drawer，按 ☰ 開啟、遮罩／關閉／Escape 關閉，有焦點循環。表格只在自己的容器內橫向捲動，頁面本身不橫向捲動。
- 「⧉ 新視窗」以 `window.open` 開啟 `view=dashboard&chrome=0`，帶上項目及主題；可能受瀏覽器彈窗設定影響。
- 批准／拒絕及自動化開關均只顯示「設計稿：未接駁」，不改審批數或執行狀態。Composer 停用。
- 「顯示設定」展開 YAML 視圖，僅顯示內嵌 config，不解析或寫入磁碟 YAML。
- 牆設定勾選項目會即時建立 URL；牆本身沒有按鈕或操作，每 5 秒模擬刷新數值與「上次更新 HH:MM:SS」，每 20 次循環，並每秒更新時鐘。普通儀表板保留固定 fixtures；`refresh_seconds` 是配置展示。

## 沿用 v2

today 設定見 [v3 補充](project-yaml.md)；其餘資料模型及設定請參考 [project-yaml.md](../ops-v2/project-yaml.md) 與 [sqlite-schema.md](../ops-v2/sqlite-schema.md)，不複製文件或執行 DDL。

保留 v2 的 dashboardConfigs、named-query fixtures、metric/table/chart/list/log 共用 renderer、YAML 顯示、審批分組與篩選、AI 狀態、wall setup / wall 的語義及模擬數值。研究與電商以完全不同的 config 展示，不用 project ID 分支選擇 renderer。外層 routing、shell 與事件綁定為 v3 調整；移除 v2 的個別項目 dashboard 說明分支。

## 建議後續資料增補（未實作）

本次新增 project.yaml 的 today 區段，毋須更動資料庫 schema。樹排序及展開屬個人 UI 偏好，建議未來獨立 `user_ui_preferences(user_id, workspace_id, project_order_json, expanded_nodes_json, theme, updated_at)`，以 `(user_id, workspace_id)` 為唯一鍵，並驗證可存取項目 ID。若團隊確實需要共同次序，才考慮 `projects.sort_order`，避免個人拖拉改變其他人的排列。本稿只用 localStorage，不連資料庫。

## 驗證與待決事項

本次在 repo 外的 scratch HTML 注入 IIFE 內的 window.onerror／unhandledrejection overlay，使用指定 Edge 的 `--headless=new --screenshot` 檢查今日 light／dark、shop automation a3、shop automations、shop dashboard。全部畫面非空，零 JavaScript 錯誤。探針不在交付 HTML。

另以同一 headless Edge 的 DevTools viewport override 驗證真正 390×844：今日 light／dark、shop 詳情／列表／dashboard、Vasco OS 展開、全部審批、牆；各頁 main.scrollWidth 與 main.clientWidth 相同、body 寬度 390。檢查今日淺深色桌面、手機卡牌表格截圖；驗證原生收合展開及用量連結。JS 語法檢查通過。未啟動或重啟開發 server，未 commit 或 merge。

仍待人工驗收：觸控排序、螢幕閱讀器、各瀏覽器 file:// localStorage 差異。查詢安全／YAML validation 是設計契約，mockup 只讀 fixtures，未實作 SQL 執行器或後端權限。
