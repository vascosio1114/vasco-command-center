# .vasco/project.yaml · 項目設定提案

設計文件，沒有 parser、資料庫連接或正式執行器。所有例子均屬虛構。`index.html` 的 `dashboardConfigs` 是以下 dashboard 設定的 JS 物件版本；`fixtures` 以 query 名稱提供固定結果，通用 renderer 不按 project ID 分支。顯示設定面板由同一物件產生 YAML，不維護第二份手寫 UI 設定。

## 欄位參考

以下 `—` 表示沒有預設；「條件」表示由同列條件決定是否必填。未知欄位一律拒絕。

| 欄位 | 類型 | 必填 | 預設 | 說明 |
|---|---|---|---|---|
| version | integer | 是 | — | 本提案為 2；automation 檔仍為 v1 |
| id | string | 是 | — | 唯一、不可變 slug，與資料庫 projects.id 對應 |
| name | string | 是 | — | 顯示名稱 |
| color | string | 否 | `#718c76` | 六位 hex 色，僅項目色塊，不取代介面 theme |
| description | string | 否 | `""` | 項目簡介，純文字 |
| owners | string[] | 是 | — | 至少一個已登記 role ref；不得填人名、帳號或電郵 |
| paths | object | 否 | `{workspace: .}` | 路徑設定 |
| paths.workspace | string | 否 | `.` | 相對於包含 .vasco 的項目根目錄，解析後必須仍在授權 workspace 內 |
| automations | string[] | 否 | `[]` | `automations/<name>.yaml` 參照，相對項目根目錄；不得使用 glob、絕對路徑或 `..` |
| dashboard | object | 否 | 空 widgets | 只有資料綁定及呈現，不可含 JS 或模板程式 |
| dashboard.layout.columns | integer | 否 | 4 | 桌面 grid 欄數，1–6；窄螢幕固定單欄 |
| dashboard.layout.sections | object[] | 否 | `[]` | 可選 `{id, title, rows}`；rows 為 widget ID 二維陣列，每列 span 總和不得超過 columns |
| dashboard.widgets | object[] | 否 | `[]` | 依序自動排版；最多 24 個 |
| dashboard.widgets[].id | string | 條件 | — | sections 引用時必填，其餘可省略；同 dashboard 唯一 |
| dashboard.widgets[].type | enum | 是 | — | metric / table / chart / list / log |
| dashboard.widgets[].title | string | 是 | — | 顯示標題，最多 100 字 |
| dashboard.widgets[].query | string | 條件 | — | named query ref，與 sql 二選一 |
| dashboard.widgets[].sql | string | 條件 | — | inline SQL，與 query 二選一；與 named query 同一安全政策 |
| dashboard.widgets[].params | object | 否 | `{}` | 具型別的 named parameters；不可覆寫 project_id、時鐘、權限範圍 |
| dashboard.widgets[].columns | array | 條件 | — | table: `{key,label,format?}[]`；list/log: 兩個欄位名，首行與次行；metric/chart 不需 |
| dashboard.widgets[].format | enum | 否 | integer | metric 格式：integer / HKD_minor / USD_minor / signed_percent / text；不自動換匯 |
| dashboard.widgets[].columns[].format | enum | 否 | text | 表格欄格式，同上 |
| dashboard.widgets[].chart.kind | enum | chart 必填 | — | line / bar |
| dashboard.widgets[].chart.x | string | chart 必填 | — | 結果集的類別欄位 |
| dashboard.widgets[].chart.y | string | chart 必填 | — | 非負數值欄位；本版只支援單 series |
| dashboard.refresh_seconds | integer | 否 | 60 | 正式版刷新預設，15–3600 秒 |
| dashboard.widgets[].refresh_seconds | integer | 否 | 繼承 dashboard | 可覆寫；多 widget 合併相同 query 請求 |
| dashboard.widgets[].size | enum | 否 | auto | auto / compact / tall；高度提示 |
| dashboard.widgets[].span | integer | 否 | 2 | 1 至 layout.columns；窄螢幕縮至可用欄數 |
| dashboard.widgets[].thresholds | object[] | 否 | `[]` | `{op: gte/gt/lte/lt/eq, value, color, label}`，依序第一個匹配生效 |
| dashboard.widgets[].thresholds[].color | enum | 否 | neutral | accent / warning / danger / neutral；必須同時有文字 label，不靠顏色獨立傳達 |
| dashboard.new_window | boolean | 否 | true | 允許 dashboard-only 新視窗；不是資料權限 |
| queries | map<string,string> | 否 | `{}` | query 名 → 單一 read-only SQL；使用 SQLite scoped views |
| wall.include | boolean | 否 | false | 可選入牆面的前提；URL 選取不能提升權限 |
| wall.tiles | object[] | 否 | `[]` | `{title,query,field,format,reduce?}`；reduce 為 first / last / sum，預設 first；最多 4 個 KPI |
| approvals.required | boolean | 否 | true | 項目審批預設；不得降低平台強制規則 |
| approvals.approvers | string[] | 條件 | owners | 已授權 role refs；排除申請者，無可用角色則阻擋執行 |
| approvals.mode | enum | 否 | any | any / all |
| approvals.expiry_seconds | integer | 否 | 1800 | 60–86400，逾期不執行 action |
| approvals.amount_thresholds | object[] | 否 | `[]` | `{currency, amount_minor}`；分幣別、整數最小貨幣單位 |
| files.enabled | boolean | 否 | true | 是否顯示檔案分頁 |
| files.roots | string[] | 否 | `[notes, fixtures]` | 相對 workspace 的允許目錄；不代表可任意讀檔 |
| files.exclude | string[] | 否 | `[]` | 額外排除 glob；平台機密排除清單不可取消 |

`size`、`sections`、thresholds、單 widget 刷新及一般 files 規則屬未實作的格式提案。設計稿實作 columns/span、五種 widget、表格格式、chart x/y/kind 及 new_window。普通儀表板使用固定資料，不依 refresh_seconds 計時查詢；只有牆面模擬跳數。

## 與 v1 automation 的關係

每個參照指向 [v1 automation 格式](../ops-v1/automation-yaml.md) 的完整 `version: 1` 文件。trigger、AI、steps、limits、outputs、重試及通知語意不變，執行器從所屬 project 注入 project_id，不接受 step 自訂另一個 project_id。automation id 的唯一範圍由全域改為 `(project_id, id)`；展示及排程需帶兩者。

解析順序：平台強制政策 → 項目預設 → automation 明確設定。可覆寫一般預設，但強制審批、不可自批及平台預算上限不可被放寬。v1 的 approval.conditions/amount_thresholds 與 required 採既有 OR 規則，action 前重新驗證。project.yaml 本身沒有 secrets 欄位，不內嵌或複製任何 token。v1 wall.visible 只是舊格式提示，v2 牆面以 project.wall 為準，不自動公開 feed。

## 完整虛構例子一：研究

所有下列 SQL 的 `scoped_*` view 已由執行器強制限制 project_id；詳見 [資料庫提案](sqlite-schema.md)。時間界線由宿主注入，不由 YAML 提供。資料 schema 與 HTML fixtures 相同。

```yaml
version: 2
id: wsl-research
name: Wei Shan Lee research
color: '#9b8cb4'
description: 文獻閱讀、引用與研究筆記
owners: [role_demo_research_owner]
paths:
  workspace: .
automations:
  - automations/demo-literature.yaml
  - automations/demo-citations.yaml
dashboard:
  layout:
    columns: 4
  refresh_seconds: 60
  new_window: true
  widgets:
    - type: chart
      title: 每週已讀論文
      query: papers_weekly
      chart: {kind: line, x: week, y: papers}
      span: 2
    - type: list
      title: 接住讀呢幾篇
      query: reading_queue
      columns: [title, detail]
      span: 2
    - type: table
      title: 引用整理
      query: citations
      columns:
        - {key: title, label: 虛構論文}
        - {key: citations, label: 引用數}
        - {key: state, label: 狀態}
      span: 2
    - type: log
      title: 研究助理紀錄
      query: research_log
      columns: [time, message]
      span: 2
queries:
  papers_weekly: |
    SELECT json_extract(dimensions_json,'$.week') AS week,
           value AS papers
    FROM scoped_metric_points
    WHERE metric='papers_weekly' AND occurred_at>=:range_start_ms
      AND occurred_at<:range_end_ms
    ORDER BY occurred_at LIMIT 12
  reading_queue: |
    SELECT json_extract(payload_json,'$.title') AS title,
           json_extract(payload_json,'$.detail') AS detail
    FROM scoped_current_feed
    WHERE feed_id='reading_queue' AND expires_at>:now_ms
    ORDER BY json_extract(payload_json,'$.priority') DESC, source_key LIMIT 20
  citations: |
    SELECT json_extract(payload_json,'$.title') AS title,
           json_extract(payload_json,'$.citations') AS citations,
           json_extract(payload_json,'$.state') AS state
    FROM scoped_current_feed
    WHERE feed_id='citations' AND expires_at>:now_ms
    ORDER BY citations DESC, source_key LIMIT 20
  research_log: |
    SELECT strftime('%H:%M',occurred_at/1000,'unixepoch','+8 hours') AS time,
           message
    FROM scoped_run_logs WHERE channel='research'
    ORDER BY occurred_at DESC, id DESC LIMIT 20
wall:
  include: true
  tiles:
    - title: 本週已讀
      query: papers_weekly
      field: papers
      format: integer
      reduce: last
approvals:
  required: true
  approvers: [role_demo_reviewer]
  mode: any
  expiry_seconds: 1800
  amount_thresholds: []
files:
  enabled: true
  roots: [notes, fixtures]
  exclude: [private/**]
```

`papers_weekly` 為每週截至目前的彙總點，非逐篇事件；當週更新以相同 `(project_id,metric,occurred_at,series_key)` upsert，避免重複。range 在此示例為最近六週；週標籤為第 1–5 週／本週。wall 用最後一個點 14；其後只是模擬遞增。

## 完整虛構例子二：電商

```yaml
version: 2
id: shop
name: 公司電商
color: '#829767'
description: 訂單、庫存與履約概況
owners: [role_demo_shop_owner]
paths:
  workspace: .
automations:
  - automations/demo-orders.yaml
  - automations/demo-fulfilment.yaml
  - automations/demo-stock.yaml
dashboard:
  layout:
    columns: 4
  refresh_seconds: 30
  new_window: true
  widgets:
    - type: metric
      title: 今日營業額
      query: revenue_today
      format: HKD_minor
      span: 1
    - type: metric
      title: 今日訂單
      query: orders_today
      format: integer
      span: 1
    - type: chart
      title: 近七日訂單
      query: orders_daily
      chart: {kind: bar, x: day, y: orders}
      span: 2
    - type: table
      title: 低庫存提示
      query: low_stock
      params: {threshold: 10}
      columns:
        - {key: item, label: 虛構商品}
        - {key: stock, label: 剩餘}
        - {key: state, label: 狀態}
      span: 2
    - type: log
      title: 履約紀錄
      query: fulfilment_log
      columns: [time, message]
      span: 2
queries:
  revenue_today: |
    SELECT CAST(COALESCE(SUM(value),0) AS INTEGER) AS value
    FROM scoped_metric_points WHERE metric='revenue_daily_minor'
      AND occurred_at>=:day_start_ms AND occurred_at<:day_end_ms
  orders_today: |
    SELECT CAST(COALESCE(SUM(value),0) AS INTEGER) AS value
    FROM scoped_metric_points WHERE metric='orders_daily'
      AND occurred_at>=:day_start_ms AND occurred_at<:day_end_ms
  orders_daily: |
    SELECT json_extract(dimensions_json,'$.day') AS day,
           CAST(value AS INTEGER) AS orders
    FROM scoped_metric_points WHERE metric='orders_daily'
      AND occurred_at>=:range_start_ms AND occurred_at<:range_end_ms
    ORDER BY occurred_at LIMIT 7
  low_stock: |
    SELECT json_extract(payload_json,'$.item') AS item,
           json_extract(payload_json,'$.stock') AS stock,
           json_extract(payload_json,'$.state') AS state
    FROM scoped_current_feed
    WHERE feed_id='stock' AND expires_at>:now_ms
      AND json_extract(payload_json,'$.stock')<:threshold
    ORDER BY stock, source_key LIMIT 50
  fulfilment_log: |
    SELECT strftime('%H:%M',occurred_at/1000,'unixepoch','+8 hours') AS time,
           message
    FROM scoped_run_logs WHERE channel='fulfilment'
    ORDER BY occurred_at DESC, id DESC LIMIT 20
wall:
  include: true
  tiles:
    - title: 今日營業額
      query: revenue_today
      field: value
      format: HKD_minor
      reduce: first
approvals:
  required: true
  approvers: [role_demo_reviewer]
  mode: any
  expiry_seconds: 1800
  amount_thresholds:
    - {currency: HKD, amount_minor: 20000}
files:
  enabled: true
  roots: [notes, fixtures]
  exclude: [private/**]
```

每日一個聚合點：營業額 1286400 HKD cents → HK$ 12,864.00；訂單 48。週圖為 27、38、31、42、35、44、48。低庫存為 4、7、9，與 HTML 相符。日期固定示例為 2030-04-18 HKT；正式範圍由查詢服務計算。收入、訂單聚合規則（退款、取消、稅、運費）仍需負責人定義。

## 查詢安全及驗證

1. 安全 YAML loader：拒絕 duplicate keys、tags、anchors/aliases、未知欄位；檔案上限 128 KiB，最多 50 named queries，每個 SQL 上限 16 KiB。id 符合 `[a-z][a-z0-9-]{1,63}`。名稱及 query 參照必須唯一／存在。
2. SELECT-only：只允許單一 SELECT（包括唯讀 WITH）；禁止多 statements、PRAGMA、ATTACH、DDL、DML、load_extension、任意函數與遞迴 CTE。不能只靠開頭字串或 regex 判定；需 parser、prepared statement readonly 檢查及 SQLite authorizer。
3. project_id 由已驗證的登入權限和 route project 決定；YAML、widget params、wall URL 都不能更改它。每次取得新 scoped 連線；不得跨項目復用上下文。只能讀白名單 scoped views，不能直讀 base tables、schema 或任意 view。
4. 參數以 SQLite named binding 傳入，禁止字串插值。使用保留參數 `project_id`、`now_ms`、`day_start_ms`、`day_end_ms`、`range_start_ms`、`range_end_ms`；本例只容許使用者設定整數 threshold 0–10000。漏參數、額外參數或型別不符均拒絕。
5. 外層強制結果上限 200 行、1 MiB；單查詢執行上限 250ms（progress handler＋取消），整張 dashboard 合計 2 秒。cache key 必須包含 project_id、權限版本、設定 hash 及全部參數；不共用未分項目的快取。
6. metric 返回一列 value；table 返回列宣告的鍵；chart x 存在、y 為有限非負數且有穩定排序；list/log 有兩個宣告欄位。NULL 顯示「—」，空集顯示空狀態，錯誤卡顯示可追蹤 ID，不回傳 SQL／路徑等敏感錯誤。
7. 格式只可用白名單，HKD_minor/USD_minor 必須整數且不得混幣。threshold 的 op、color、label 必須有效；跨度不得超欄、section 不可重複引用或遺漏指定 widget。query 不能同時出現 sql。wall query 也必須通過相同規則。
8. 不含 secrets、帳號、電郵、真實訂單編號或外部執行能力。文字以 textContent／escaping 呈現。URL 示例只允許 `https://example.com/…`，不自動請求。files 解析 realpath 後驗證根目錄，禁止 symlink 越界、`.env*`、憑證、私鑰及機密資料夾；exclude 不能削弱平台限制。
9. 審批設定不是授權：在 action 執行交易中重新驗證角色、金額、內容快照、到期及不可自批。新視窗仍需相同登入／項目權限；chrome=0 只控制外觀。
