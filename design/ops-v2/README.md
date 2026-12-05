# Ops v2 · 項目為中心的營運設計

四個設計檔案，全部資料虛構，沒有真實帳號、電郵、訂單、賣家 ID 或金鑰：

- `index.html`：自包含 HTML、inline CSS、vanilla JS、內嵌 fixtures。無 CDN、外部字型、fetch 或任何網絡請求。
- `project-yaml.md`：`.vasco/project.yaml` 欄位表、研究／電商完整例子、驗證及安全規則。
- `sqlite-schema.md`：從 v1 延伸的項目資料模型、索引、隔離、查詢及一致的保留策略；未執行 DDL。
- `README.md`：開啟、URL、設計差異及待決事項。

## 開啟及可截圖 URL

直接用瀏覽器開啟 `index.html`，無需 server。Windows 基底：

```text
design/ops-v2/index.html
```

以下尾碼接在基底後。普通畫面同步渲染，不需等待網絡。

| 畫面 | Query 入口 | Hash 入口 |
|---|---|---|
| 首頁項目牆 | `?screen=home&theme=light` | `#/` |
| 全部審批 | `?screen=approvals&theme=dark` | `#/approvals` |
| 項目對話 | `?screen=project&project=wsl-research&tab=chat&theme=light` | `#/p/wsl-research/chat` |
| 項目自動化 | `?screen=project&project=shop&tab=automations&theme=dark` | `#/p/shop/automations` |
| 項目儀表板 | `?screen=project&project=wsl-research&tab=dashboard&theme=light` | `#/p/wsl-research/dashboard` |
| 電商儀表板 | `?screen=dashboard&project=shop&theme=dark` | `#/p/shop/dashboard` |
| 項目審批 | `?screen=project&project=shop&tab=approvals` | `#/p/shop/approvals` |
| 項目檔案 | `?screen=project&project=shop&tab=files` | `#/p/shop/files` |
| 獨立儀表板 | `?screen=dashboard&project=shop&chrome=0&theme=light` | `?theme=dark#/p/shop/dashboard?chrome=0` |
| 牆設定 | `?screen=wall-setup&wall=wsl-research,shop` | `?wall=wsl-research,shop#/wall/setup` |
| 牆模式 | `?screen=wall&wall=wsl-research,shop` | `?wall=wsl-research,shop#/wall` |

項目 ID：`vasco-os`、`wsl-research`、`radar-ai`、`ebay-cards`、`shop`。五個項目均有五個分頁；可替換表中 project ID。screen=wall/setup 亦支援。預設 home、light；project 畫面缺 project/tab 時用 wsl-research/dashboard。

有效 hash 優先於 screen/project/tab，確保按頁面連結能離開初始 query 畫面；未知 hash／項目／分頁會顯示找不到畫面。theme 與 wall 來自 `#` 前的 query；chrome=0 支援 hash query 或普通 query，只對 dashboard 生效。wall 省略時顯示全部五項，空 `wall=` 顯示空狀態；重複 ID 去重、未知 ID 忽略，排序跟首頁一致。

主題切換同步 URL（瀏覽器允許 history.replaceState 時），不使用 localStorage。新視窗清除舊路由參數、保留當前 theme，用 `window.open` 打開 dashboard?chrome=0。只有使用者按按鈕才開窗，仍受瀏覽器彈窗設定影響。獨立畫面保留項目標題、虛構資料標記及儀表板工具，不顯示全域列或分頁。

建議驗收尺寸：1440×1000、390×844；light/dark 各一次。至少檢查研究／電商 dashboard、chat、approvals、wall setup、wall 及獨立 dashboard。表格在自己的容器捲動，窄螢幕單欄；所有 grid 子項 min-width=0，SVG 自適應。未啟動瀏覽器、headless、server 或測試程序；此交付僅作靜態檢查，尚未有實際截圖驗收。

## 行為與 v1 差異

- 入口由工作隊列改成五個項目卡。每卡顯示運行／失敗／待審批、最新活動及今日 tokens／US$，細條為成本相對虛構 US$ 2.00 日預算。
- 頂列有可用的「對話 ↔ 營運」、全域待審批 5 項及 Claude / Codex / Gemini / Grok / GX10 狀態。首頁對話入口預設研究項目；workspace 切換保留項目。
- 審批按項目分組，可篩選；項目審批只顯示自己的資料。批准／拒絕、新對話只 toast「設計稿：未接駁」，不改狀態。自動化啟用開關純外觀，不冒充可操作控件。對話列表及檔案樹均為靜態。
- 對話頁參考 `SidebarSessionItem.tsx`、`SidebarProjectSessions.tsx` 及 theme.css 的 .vasco-chats/.vasco-chat-row：左側 provider 圖示、截斷標題、右方相對時間、第二行訊息數／provider／狀態、選中背景及分支縮排。圖示為本地文字符號，不下載品牌素材。
- 主題 token 值直接複製 theme.css 的 `:root:root` 及 `:root.dark`：bg/surface/sidebar/soft/text/muted/line/accent/accent-soft/claude/shadow/font/mono。dark 繼承未覆寫的 font/mono，與來源一致；其餘自訂色只用於項目 swatch。
- 研究是閱讀週圖、閱讀清單、引用表、agent log；電商是營業額／訂單 metrics、訂單柱圖、低庫存表、履約 log。共用 widget renderer，增加項目只需 config＋資料。每 widget 顯示 query 名，顯示設定面板從 config 產生 YAML。
- v1 數據流保留於 eBay 卡牌 dashboard，使用同一 table widget。差距／折讓統一為 `(參考市價 − 現價) / 參考市價 × 100%`，正數低於參考價、負數高於參考價。feed、最新活動、審批及牆都用 `+25.0%`；不使用 `↓25%`。0 顯示 `0.0%`，參考價須大於 0。
- 牆設定頁可選項目並產生完整 URL；牆本身永遠 dark，沒有任何連結、按鈕、hover 操作或 top bar。每秒 HKT 時鐘，每 5 秒 KPI 模擬跳數，20 次後重設。折讓保持 +25.0%，其餘 KPI 遞增；審批數不變。明確顯示上次更新及模擬標記。
- 所有普通頁數字及相對時間固定；牆時鐘用裝置真實時間。文件查詢示例日期為 2030-04-18，並不表示從目前裝置日期讀取業務數據。沒有 YAML 解析、SQL 執行、真正授權或外部 action。
- v1 文件保留不動；v2 加 projects、各資料 project_id、scoped views 與複合 FK。審批相關 run 不再按 90 日直接刪除，明確延長至相關審批保存完結。

## 待負責人決定

1. 角色／項目可見性來源是甚麼？全域審批哪些人可以看？是否 any / all，是否需要多人獨立決策表？
2. 審批 resolved 後 365 日、關聯 run 延長保存是否足夠？是否有更長的稽核或法律保留要求？
3. 電商營業額如何處理退款、取消、稅、運費、時區？US$ 成本是否改用整數微美元？
4. 是否允許 inline SQL，或第一版只開放受審查的 named queries？查詢 timeout／行數／更新率的合適限額？
5. dashboard sections、thresholds、wall 多 tiles 是否需首版實作？牆裝置尺寸、觀看距離及允許公開哪些數值？
6. 檔案頁是否真的要顯示 .vasco/automations，還是只開 notes/fixtures？本稿樹形示意不代表授權範圍。
7. 卡牌參考價的定義、來源及運費是否計入？本稿沒有真正 eBay、電商或研究服務整合。

本次只在 design/ops-v2/ 建立檔案；未改 production code、v1、憑證或環境設定，未 commit、merge 或啟停服務。
