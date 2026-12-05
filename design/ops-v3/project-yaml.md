# project.yaml · v3 今日頁補充

本文件補充 [v2 project.yaml 契約](../ops-v2/project-yaml.md)，沿用其 dashboard、queries、權限及資料格式；不是新的 parser 或執行器。設定檔 version 仍為 2。HTML 的 `projectConfigs[id]` 包含 dashboard 與可選 today，並用同一 `widget()` renderer。所有數據均為虛構，沒有網絡請求。

## today 欄位

| 欄位 | 型別／預設 | 規則 |
|---|---|---|
| today | object，可省略 | 省略等同 widgets: [] |
| today.widgets | array，[] | 每項目 0–2 個，依設定次序顯示 |
| today.widgets[].type | enum，必填 | mini-table / mini-list / metric |
| title | string，必填 | 1–100 字，純文字 |
| query 或 sql | string，必填其一 | query 指向同項目 queries；sql 為單一唯讀 SELECT。不能同時提供 |
| params | object，{} | bound named params；不得覆寫系統時間、project_id 或權限 |
| columns | array，表／清單必填 | mini-table: {key,label,format?}[]，1–4 欄；mini-list: [titleKey,detailKey]，恰好兩個結果鍵 |
| format | enum，metric 預設 integer | integer / HKD_minor / USD_minor / signed_percent / text；表格使用 columns[].format，預設 text |
| limit | integer，清單／表預設 5 | mini-table / mini-list 1–5 行；metric 不接受 limit，結果恰好一列 value |
| link | object，可省略 | {view: dashboard}；連到目前項目的儀表板，不能指定其他 project 或任意 URL |
| today.show_when_idle | 未提供 | 不接受此欄位；無活動時整組收起，展開後可見全部 automations 及設定 widgets |

迷你表格中的正折讓使用 `+25.0%`，負數使用 `-5.3%`；數值 25 代表 25%，不是 0.25。貨幣以最小單位儲存，24000 HKD cents 顯示 HK$ 240.00。metric 與 dashboard 共用格式化器。空結果顯示空狀態，不生成虛假零值。

## 查詢安全與驗證

沿用 v2 的全部安全限制：安全 YAML loader 拒絕重複 key、未知欄位、tags、anchors；限制檔案和 SQL 大小。query 必須存在，名稱唯一，query/sql 必須互斥。僅允許單一 SELECT（含唯讀 WITH），禁止 DDL、DML、PRAGMA、ATTACH、擴充載入、多 statements 和非白名單函數；正式實作須 SQL parser、prepared-statement readonly 檢查及 authorizer，不能只靠正則。

只能讀 project scoped views；project_id 由已授權 route 注入，設定與 params 不能變更。時間參數由服務注入，所有參數必須綁定，禁止字串插值。漏參數、多餘參數及型別不符均拒絕。使用者參數需預先宣告白名單與範圍（沿用 v2 threshold 整數 0–10000）；以下例子沒有使用者參數。

驗證 widgets 數量、欄位、格式、行數及 link enum；mini-table / mini-list 服務端和 renderer 都限制最多 5 行，metric 必須返回有限 value（text 格式例外）。沿用每查詢 250ms、結果 1 MiB 及整頁 2 秒預算；快取包含 project、權限版本、設定 hash 和參數。文字 escape；不執行 HTML/JS。錯誤顯示追蹤 ID，不洩漏 SQL、路徑或憑證。連結不授予權限，仍需驗證項目存取。外部示例 URL 如有需要只使用 https://example.com/。

HTML 只以 named queries 選取 fixtures，不執行 SQL，也不是完整的契約驗證器。inline sql 是正式契約的替代方案，這份 demo 不示範執行它。

## 完整今日設定例子

以下每個 YAML 都是獨立的最小有效 project 設定（owners、automations 也是假資料）；省略的 dashboard 沿用預設空 widgets。併入現有檔案時保留原 dashboard 和 queries，加入這些 today 與 query entries。shop 的 orders_today 與儀表板使用同一 query／48 訂單 fixture。

### ebay-cards

```yaml
version: 2
id: ebay-cards
name: eBay 卡牌
color: '#bd9970'
owners: [role_demo_cards_owner]
automations:
  - automations/demo-prices.yaml
  - automations/demo-price-alerts.yaml
today:
  widgets:
    - type: mini-table
      title: 平價卡牌
      query: cheap_cards
      columns:
        - {key: title, label: 卡名}
        - {key: current, label: 現價, format: HKD_minor}
        - {key: discount, label: 差距%, format: signed_percent}
        - {key: remaining, label: 剩餘時間}
      limit: 4
      link: {view: dashboard}
queries:
  cheap_cards: |
    SELECT json_extract(payload_json,'$.title') AS title,
           json_extract(payload_json,'$.current') AS current,
           json_extract(payload_json,'$.discount') AS discount,
           json_extract(payload_json,'$.remaining') AS remaining
    FROM scoped_current_feed
    WHERE feed_id='cheap_cards' AND expires_at>:now_ms
    ORDER BY discount DESC, source_key LIMIT 4
```

Fixture 三列：虛構 月光龍／24000／25／1 小時 20 分；虛構 紙星狐／18000／25／2 小時 10 分；虛構 霧海鯨／12000／20／3 小時 05 分。正差距分別顯示 +25.0%、+25.0%、+20.0%。

### wsl-research

```yaml
version: 2
id: wsl-research
name: Wei Shan Lee research
color: '#9b8cb4'
owners: [role_demo_research_owner]
automations:
  - automations/demo-literature.yaml
  - automations/demo-citations.yaml
today:
  widgets:
    - type: mini-list
      title: 新論文
      query: new_papers
      columns: [title, detail]
      limit: 3
      link: {view: dashboard}
queries:
  new_papers: |
    SELECT json_extract(payload_json,'$.title') AS title,
           json_extract(payload_json,'$.detail') AS detail
    FROM scoped_current_feed
    WHERE feed_id='new_papers' AND expires_at>:now_ms
    ORDER BY source_key LIMIT 3
```

Fixture：虛構：城市記憶的微光、虛構：地方敘事與小型網絡、虛構：檔案之間的空白；每列 detail 為「14:30 · 新增摘要」。

### shop

```yaml
version: 2
id: shop
name: 公司電商
color: '#829767'
owners: [role_demo_shop_owner]
automations:
  - automations/demo-orders.yaml
  - automations/demo-fulfilment.yaml
  - automations/demo-stock.yaml
today:
  widgets:
    - type: metric
      title: 今日訂單數
      query: orders_today
      format: integer
      link: {view: dashboard}
queries:
  orders_today: |
    SELECT value FROM scoped_metric_points
    WHERE metric='orders_today'
      AND occurred_at>=:day_start_ms AND occurred_at<:day_end_ms
    ORDER BY occurred_at DESC LIMIT 1
```

Fixture value: 48；低庫存提醒已啟用，事件／手動觸發，上次 14:40 失敗，原因 source_label 缺失。下一次是事件／手動，沒有虛構排程時間。

### vasco-os

```yaml
version: 2
id: vasco-os
name: Vasco OS
color: '#718c76'
owners: [role_demo_os_owner]
automations:
  - automations/demo-index.yaml
  - automations/demo-check.yaml
today:
  widgets: []
```

Radar AI 省略 today，亦不顯示 widgets。

## 由 runs 推導排序與收合

當日以 workspace 時區 Asia/Hong_Kong 的本地午夜為起點，下一個本地午夜為終點，採半開區間 [day_start_ms, day_end_ms)。正式系統應從 IANA 時區算兩個午夜，不能假定每一日都是 24 小時。demo 固定在 2026-12-05 14:50 HKT。

「今日活動」包括：run 今日開始或結束、仍在執行（包括跨午夜）、或今日有 scheduled occurrence。審批及 widgets 本身不構成 run 活動。各 automation 顯示最新 run；尚未執行則顯示下一個 scheduled occurrence；當日曾活動但最新 run 已結束，仍是有活動。歷史失敗不計入今日失敗。正式系統應掃描當日 runs／跨日未完 runs 及 scheduled occurrences，不能只檢查最後一筆。demo 每項只有一筆最新相關 fixture，因此其 at 時間和跑緊狀態足以判定。

排序分三層：有今日失敗的項目、其餘有跑緊的項目、其餘項目。層內保持使用者樹狀排序；有失敗又跑緊只進第一層。徽章與組內小計按 automation 最新狀態統計，非 run 次數。全域審批由同一 approvals 清單計算。

無活動項目預設收成「<project> · 今日冇活動」一行，原生 details 可鍵盤／滑鼠展開，仍列出全部 automations 和歷史時間。URL `today_expand=vasco-os`（可逗號分隔）可重現展開畫面；不改動 sidebar 的 expand 設定。不另存收合偏好。

demo 總計：4 跑緊、2 失敗、5 等審批、270k tokens、US$ 2.70。Vasco OS 今日 0 完成、0 用量、0 待審批、沒有樹徽章；其兩項自動化昨日已完成。Radar AI 承接示例模型預算審批及 42k tokens，使用量共 105k／US$ 1.05。
