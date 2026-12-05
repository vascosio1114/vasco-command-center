# Automation YAML 欄位設計

提案版本 v1；只作設計，未建立排程器或讀取任何設定。預期路徑為 `automations/<id>.yaml`。以下名稱、金額及識別碼全部虛構。點號代表巢狀欄位；`[]` 代表陣列元素。預設「—」代表必須提供或沒有隱含值。

| 欄位 | 型別 | 必填 | 預設 | 說明 |
|---|---|---|---|---|
| version | integer | 是 | — | 結構版本，目前 1 |
| id | string | 是 | — | 穩定 slug；與檔名相同 |
| name | string | 是 | — | 顯示名稱，可用繁體中文 |
| description | string | 否 | 空字串 | 工作目的 |
| enabled | boolean | 否 | false | 明確開啟後才接受觸發 |
| owner | string | 是 | — | 內部角色參照，非帳號憑證 |
| trigger.type | enum | 是 | — | cron / interval / manual / event |
| trigger.cron | string | 條件 | — | cron 類型使用五欄 cron，其他類型不可填 |
| trigger.interval_seconds | integer | 條件 | — | interval 類型，最少 60 秒 |
| trigger.event | string | 條件 | — | event 類型，登記過的事件名稱 |
| timezone | IANA string | 是 | — | 排程及顯示時區；儲存時間仍為 UTC |
| ai.agent | string | 是 | — | ai_agents 的主代理參照 |
| ai.model | string | 是 | — | 已核准模型別名；範例不是實際模型 ID |
| ai.fallback | array of objects | 否 | [] | 有序的 `{agent, model}`；僅未產生副作用的失敗可切換 |
| steps | array | 是 | — | 有序步驟，最少一項 |
| steps[].id | string | 是 | — | automation 內唯一 |
| steps[].type | enum | 是 | — | fetch_fixture / transform / ai / feed_write / approval / action |
| steps[].inputs | object | 否 | {} | 常值或受限參照；不執行任意程式 |
| steps[].outputs | object | 否 | {} | 輸出名稱 → 型別，如 `{items: array}` |
| params | object | 否 | {} | 非機密參數；由步驟輸入明確引用 |
| secrets | array of strings | 否 | [] | 秘密名稱參照，永不放值；執行時由秘密儲存庫解析 |
| approval.required | boolean | 否 | true | 預設所有 action 均需批准 |
| approval.conditions | array of objects | 否 | [] | `{field, op, value}`，op 為 eq / gt / gte / lt / lte；條件 OR |
| approval.amount_thresholds | array of objects | 否 | [] | `{currency, amount_minor}`，達到門檻即須批准；與 conditions OR |
| approval.approvers | array of strings | 條件 | — | 允許批准的內部角色，啟用審批時不可空 |
| approval.mode | enum | 否 | any | any 一人 / all 全員批准 |
| approval.expiry_seconds | integer | 否 | 1800 | 到期自動 expired，禁止繼續 action |
| limits.currency | enum | 否 | USD | 執行成本幣別，目前僅 USD；不自動換匯 |
| limits.max_cost_per_run_minor | integer | 是 | — | 每次預算，以美仙計 |
| limits.max_cost_per_day_minor | integer | 是 | — | 本地日界線內預算，以美仙計 |
| limits.max_runs_per_day | integer | 是 | — | 包括失敗及重試運行 |
| limits.timeout_seconds | integer | 否 | 300 | 有效執行時間上限，等待批准時間獨立計 |
| limits.retries | integer | 否 | 0 | 可重試錯誤的額外嘗試次數 |
| limits.backoff | object | 否 | 見右 | `{strategy: exponential, initial_seconds: 5, max_seconds: 60}`；支援 fixed / exponential |
| limits.concurrency | integer | 否 | 1 | 同一 automation 同時有效運行數 |
| outputs.feeds | array | 否 | [] | 要發布的數據流 |
| outputs.feeds[].id | string | 是 | — | 唯一 feed slug |
| outputs.feeds[].schema | object | 是 | — | JSON Schema 子集：type / properties / required / enum / minimum |
| outputs.feeds[].retention_days | integer | 否 | 30 | feed 快照保留期 |
| notifications | array of objects | 否 | [] | `{on: [事件], channel, destination_ref}`；on 為 failed / approval_pending / completed；channel 為 in_app / webhook；目的地僅參照名 |
| wall.visible | boolean | 否 | false | 是否納入牆模式 |
| wall.label | string | 否 | name | 公開顯示短標題，不含敏感資料 |
| wall.show_feed | boolean | 否 | false | 是否顯示該 automation 的 feed 摘要 |

## 完整虛構例子

本例只讀內置 fixture，不會連接 eBay 或出價。`action` 是未來可選步驟，本例沒有 action。`{{…}}` 是設計中的參照語法。

```yaml
version: 1
id: ebay-cards
name: 虛構卡牌價格巡查
description: 從示例快照篩選折讓卡牌，建立人手覆核建議。
enabled: false
owner: role_demo_operator
trigger:
  type: interval
  interval_seconds: 900
timezone: Asia/Hong_Kong
ai:
  agent: Gemini
  model: demo-analysis-model
  fallback:
    - agent: Claude
      model: demo-review-model
steps:
  - id: load
    type: fetch_fixture
    inputs:
      fixture: demo_cards_v1
      currency: '{{params.currency}}'
    outputs:
      items: array
  - id: normalize
    type: transform
    inputs:
      items: '{{steps.load.items}}'
      operation: validate_card_prices
    outputs:
      items: array
  - id: compare
    type: ai
    inputs:
      items: '{{steps.normalize.items}}'
      min_gap_pct: '{{params.min_gap_pct}}'
    outputs:
      items: array
      summary: string
  - id: publish
    type: feed_write
    inputs:
      feed_id: ebay-cards
      items: '{{steps.compare.items}}'
    outputs:
      item_ids: array
  - id: review
    type: approval
    inputs:
      action: demo_bid_proposal
      amount_minor: 24000
      currency: HKD
      reason: 虛構月光龍低於參考市價 25%
    outputs:
      approval_id: string
params:
  currency: HKD
  min_gap_pct: 20
  max_time_left_minutes: 120
secrets: [] # 正式整合才填名稱，例如 DEMO_MARKET_TOKEN；不可填值
approval:
  required: true
  conditions:
    - field: action
      op: eq
      value: demo_bid_proposal
  amount_thresholds:
    - currency: HKD
      amount_minor: 20000
    - currency: USD
      amount_minor: 200
  approvers: [role_demo_reviewer]
  mode: any
  expiry_seconds: 1800
limits:
  currency: USD
  max_cost_per_run_minor: 50
  max_cost_per_day_minor: 500
  max_runs_per_day: 96
  timeout_seconds: 300
  retries: 2
  backoff:
    strategy: exponential
    initial_seconds: 5
    max_seconds: 60
  concurrency: 1
outputs:
  feeds:
    - id: ebay-cards
      retention_days: 30
      schema:
        type: object
        required: [card_name, current_minor, market_minor, currency, ends_at, url]
        properties:
          card_name: {type: string}
          current_minor: {type: integer, minimum: 0}
          market_minor: {type: integer, minimum: 1}
          currency: {type: string, enum: [HKD]}
          ends_at: {type: integer, minimum: 0}
          url: {type: string}
notifications:
  - on: [failed, approval_pending]
    channel: in_app
    destination_ref: role_demo_operator
wall:
  visible: true
  label: 虛構卡牌巡查
  show_feed: true
```

## 驗證及執行語義

- 嚴格拒絕未知欄位、重複 YAML keys、自訂 tags、循環 aliases。id 符合 `[a-z][a-z0-9-]{1,63}`；name 不可空。只接受 YAML 安全資料型別。
- trigger 為互斥 union；manual 不接受 cron / interval_seconds / event。驗證 IANA 時區；cron 夏令時間跳過不存在時刻、重複時刻只執行一次。interval 按固定經過秒數運作，忙碌時合併成一項待執行工作。
- 代理與模型別名必須存在於允許清單；fallback 不可重複或指回主代理。範例別名需由正式部署映射，不能直接交給模型 API。
- 步驟參照只可指向已完成的前序步驟或 params；輸入輸出須符合型別。機密名稱獨立授權、不得插入日誌、feed、審批原因或 wall。
- 所有金額為整數最小貨幣單位，非負且不得超過 SQLite 有號 64-bit 範圍。HKD/USD 為分；不得比較不同幣別或加總不同幣別。未知幣別的支付一律交人手覆核。
- required=true 表示所有 action 都要審批；false 仍須匹配 conditions / thresholds。explicit approval 步驟永遠建立審批。申請者不可批准自己的請求；批准必須綁定 action、輸入快照及金額，內容變更則重新申請。拒絕、逾期不能繼續該 action。
- limits 必須是正整數（retries 可為 0，最多 5）；max_cost_per_run ≤ max_cost_per_day；backoff 初始值 ≤ 最大值。執行前預留成本，執行後結算；超額停止，不視為可重試錯誤。批准支付不會自動提高模型預算。
- 單次重試保留 run_id，新增 step attempt；有副作用的 action 必須使用唯一冪等 key。等審批時釋放執行槽，批准後重新排隊並重新驗證預算及到期時間。
- 日界線按 timezone 換算成 UTC 範圍；不以 UTC 日期代替使用者本地日期。
- feed schema 在寫入前驗證；ebay-cards 的 ends_at 為 UTC epoch 毫秒，market_minor > 0，差距由價格計算。此設計稿的 URL 只允許 `https://example.com/item/…`。
- retention_days 為 1–3650；wall 預設關閉。通知 destination_ref 必須已登記，沒有任意 URL 或收件人字串。
