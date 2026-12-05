# SQLite 儲存設計（未執行）

DDL 為提案，未建立資料庫。需要支援 JSON 函數的 SQLite。所有 ID 為不含個人資料的 opaque TEXT；例子全部虛構。外鍵須在每個連線啟用。時間統一為 UTC Unix epoch **毫秒 INTEGER**，前端依 Asia/Hong_Kong 顯示；避免混用日期字串或秒。金額為整數最小貨幣單位，tokens 為整數。`config_json` 是經驗證 YAML 的正規化快照，不可含秘密值。

```sql
PRAGMA foreign_keys = ON;

CREATE TABLE automations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
  owner_ref TEXT NOT NULL,
  trigger_type TEXT NOT NULL CHECK(trigger_type IN ('cron','interval','manual','event')),
  timezone TEXT NOT NULL,
  config_json TEXT NOT NULL CHECK(json_valid(config_json)),
  wall_visible INTEGER NOT NULL DEFAULT 0 CHECK(wall_visible IN (0,1)),
  next_run_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK(updated_at >= created_at)
);

CREATE TABLE ai_agents (
  id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('online','busy','offline')),
  model_alias TEXT,
  last_seen_at INTEGER,
  updated_at INTEGER NOT NULL
);

CREATE TABLE runs (
  id TEXT PRIMARY KEY,
  automation_id TEXT NOT NULL REFERENCES automations(id) ON DELETE RESTRICT,
  status TEXT NOT NULL CHECK(status IN ('queued','running','waiting_approval','succeeded','failed','cancelled','timed_out')),
  trigger_type TEXT NOT NULL CHECK(trigger_type IN ('cron','interval','manual','event')),
  config_snapshot_json TEXT NOT NULL CHECK(json_valid(config_snapshot_json)),
  scheduled_at INTEGER,
  started_at INTEGER,
  ended_at INTEGER,
  created_at INTEGER NOT NULL,
  output_json TEXT CHECK(output_json IS NULL OR json_valid(output_json)),
  error_code TEXT,
  CHECK(ended_at IS NULL OR (started_at IS NOT NULL AND ended_at >= started_at)),
  CHECK(status NOT IN ('running','waiting_approval') OR started_at IS NOT NULL),
  CHECK((status IN ('succeeded','failed','cancelled','timed_out') AND ended_at IS NOT NULL)
     OR (status IN ('queued','running','waiting_approval') AND ended_at IS NULL))
);

CREATE TABLE run_steps (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  step_key TEXT NOT NULL,
  position INTEGER NOT NULL CHECK(position >= 0),
  attempt INTEGER NOT NULL DEFAULT 1 CHECK(attempt >= 1),
  type TEXT NOT NULL CHECK(type IN ('fetch_fixture','transform','ai','feed_write','approval','action')),
  status TEXT NOT NULL CHECK(status IN ('pending','running','waiting_approval','succeeded','failed','skipped')),
  agent_id TEXT REFERENCES ai_agents(id) ON DELETE RESTRICT,
  model_alias TEXT,
  inputs_json TEXT CHECK(inputs_json IS NULL OR json_valid(inputs_json)),
  outputs_json TEXT CHECK(outputs_json IS NULL OR json_valid(outputs_json)),
  started_at INTEGER,
  ended_at INTEGER,
  UNIQUE(run_id, step_key, attempt),
  CHECK(ended_at IS NULL OR (started_at IS NOT NULL AND ended_at >= started_at))
);

CREATE TABLE run_logs (
  id INTEGER PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  sequence INTEGER NOT NULL CHECK(sequence >= 0),
  step_key TEXT,
  level TEXT NOT NULL CHECK(level IN ('debug','info','warn','error')),
  message TEXT NOT NULL,
  occurred_at INTEGER NOT NULL,
  UNIQUE(run_id, sequence)
);

CREATE TABLE approvals (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE RESTRICT,
  action TEXT NOT NULL,
  action_snapshot_json TEXT NOT NULL CHECK(json_valid(action_snapshot_json)),
  reason TEXT NOT NULL,
  amount_minor INTEGER NOT NULL DEFAULT 0 CHECK(amount_minor >= 0),
  currency TEXT NOT NULL CHECK(currency IN ('HKD','USD')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','expired','cancelled')),
  requested_by_ref TEXT NOT NULL,
  approver_refs_json TEXT NOT NULL CHECK(json_valid(approver_refs_json) AND json_type(approver_refs_json)='array'),
  mode TEXT NOT NULL DEFAULT 'any' CHECK(mode IN ('any','all')),
  decisions_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(decisions_json) AND json_type(decisions_json)='array'),
  requested_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  resolved_at INTEGER,
  CHECK(expires_at > requested_at),
  CHECK((status='pending' AND resolved_at IS NULL) OR (status<>'pending' AND resolved_at IS NOT NULL AND resolved_at >= requested_at))
);

CREATE TABLE feed_items (
  id TEXT PRIMARY KEY,
  feed_id TEXT NOT NULL,
  run_id TEXT REFERENCES runs(id) ON DELETE SET NULL,
  source_key TEXT NOT NULL,
  payload_json TEXT NOT NULL CHECK(json_valid(payload_json) AND json_type(payload_json)='object'),
  observed_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  UNIQUE(feed_id, source_key, observed_at),
  CHECK(expires_at > observed_at)
);

-- 僅呈現符合卡牌 schema 的 payload；寫入層仍須完整驗證。
CREATE VIEW ebay_cards AS
SELECT id, run_id, source_key, observed_at, expires_at,
  json_extract(payload_json,'$.card_name') AS card_name,
  json_extract(payload_json,'$.current_minor') AS current_minor,
  json_extract(payload_json,'$.market_minor') AS market_minor,
  json_extract(payload_json,'$.currency') AS currency,
  json_extract(payload_json,'$.ends_at') AS ends_at,
  json_extract(payload_json,'$.url') AS url,
  100.0 * (json_extract(payload_json,'$.market_minor') - json_extract(payload_json,'$.current_minor'))
    / json_extract(payload_json,'$.market_minor') AS gap_pct
FROM feed_items
WHERE feed_id='ebay-cards'
  AND json_type(payload_json,'$.card_name')='text'
  AND json_type(payload_json,'$.current_minor')='integer'
  AND json_extract(payload_json,'$.current_minor') >= 0
  AND json_type(payload_json,'$.market_minor')='integer'
  AND json_extract(payload_json,'$.market_minor') > 0
  AND json_extract(payload_json,'$.currency')='HKD'
  AND json_type(payload_json,'$.ends_at')='integer'
  AND json_type(payload_json,'$.url')='text';

CREATE TABLE usage_events (
  id TEXT PRIMARY KEY,
  dedupe_key TEXT NOT NULL UNIQUE,
  run_id TEXT REFERENCES runs(id) ON DELETE SET NULL,
  agent_id TEXT REFERENCES ai_agents(id) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK(kind IN ('model','tool')),
  model_alias TEXT,
  input_tokens INTEGER NOT NULL DEFAULT 0 CHECK(input_tokens >= 0),
  output_tokens INTEGER NOT NULL DEFAULT 0 CHECK(output_tokens >= 0),
  cost_minor INTEGER NOT NULL CHECK(cost_minor >= 0),
  currency TEXT NOT NULL DEFAULT 'USD' CHECK(currency='USD'),
  occurred_at INTEGER NOT NULL
);

CREATE INDEX automations_due ON automations(enabled, next_run_at);
CREATE INDEX runs_automation_time ON runs(automation_id, created_at DESC);
CREATE INDEX runs_status_time ON runs(status, created_at DESC);
CREATE INDEX steps_run_order ON run_steps(run_id, position, attempt);
CREATE INDEX steps_agent_status ON run_steps(agent_id, status);
CREATE INDEX logs_time ON run_logs(occurred_at);
CREATE INDEX approvals_queue ON approvals(status, requested_at);
CREATE INDEX approvals_run ON approvals(run_id);
CREATE INDEX feed_recent ON feed_items(feed_id, source_key, observed_at DESC);
CREATE INDEX feed_retention ON feed_items(expires_at);
CREATE INDEX usage_time ON usage_events(occurred_at);
CREATE INDEX usage_run ON usage_events(run_id);
CREATE INDEX usage_agent_time ON usage_events(agent_id, occurred_at);
```

取消尚未開始的 run 時，started_at / ended_at 同設為取消時刻，耗時為 0；這是本 DDL 的明確約定。代理目前工作由 running 的 run_steps JOIN runs 取得，避免另存 current_job 造成資料不一致。代理心跳過期由服務將狀態設 offline，UI 不把過期狀態當在線。

## 每個畫面的一個示例查詢

以下 named parameters 由應用綁定；不可把使用者輸入拼成 SQL。`:now_ms` 為當前 UTC 毫秒，`:day_start_ms` / `:day_end_ms` 為所選時區本地當日的 UTC 邊界。每個查詢只示範該畫面的主要資料，完整畫面可組合其他資料表。

### 1. 總覽：工作隊列及狀態篩選

包含下一次排程和已建立 run；真正建立 queued run 時須清除 / 推進 next_run_at，避免重複顯示。

```sql
WITH tasks AS (
  SELECT r.id, a.name, r.status, r.created_at AS sort_at
  FROM runs r JOIN automations a ON a.id=r.automation_id
  WHERE r.status IN ('queued','running','failed','waiting_approval')
    AND r.created_at >= :day_start_ms
  UNION ALL
  SELECT 'schedule:' || id, name, 'queued', next_run_at
  FROM automations WHERE enabled=1 AND next_run_at IS NOT NULL
)
SELECT * FROM tasks
WHERE :status IS NULL OR status=:status
ORDER BY sort_at DESC;
```

### 2. 審批隊列

```sql
SELECT p.*, a.name AS automation_name
FROM approvals p JOIN runs r ON r.id=p.run_id
JOIN automations a ON a.id=r.automation_id
WHERE p.status='pending' AND p.expires_at > :now_ms
ORDER BY p.requested_at ASC;
```

### 3. 卡牌 feed：每項最新快照、搜尋、門檻、時間

```sql
WITH latest AS (
  SELECT *, ROW_NUMBER() OVER (
    PARTITION BY source_key ORDER BY observed_at DESC, id DESC
  ) AS rn FROM ebay_cards
)
SELECT *, (ends_at-:now_ms)/60000.0 AS minutes_left
FROM latest
WHERE rn=1 AND expires_at > :now_ms AND ends_at > :now_ms
  AND instr(card_name, :search_text) > 0
  AND (:min_gap IS NULL OR gap_pct >= :min_gap)
  AND (:max_minutes IS NULL OR ends_at <= :now_ms + :max_minutes*60000)
ORDER BY gap_pct DESC, id ASC;
```

正式排序欄位只可從固定白名單映射，方向只可 ASC / DESC；不可將任意 header 字串直接插入 SQL。折讓正數用綠色，負數用紅色，0 用中性色，同時顯示正負號。

### 4. 運行紀錄：步驟時間線

```sql
SELECT r.id, a.name, r.status AS run_status, r.trigger_type,
       r.started_at, r.ended_at,
       COALESCE(r.ended_at,:now_ms)-r.started_at AS duration_ms,
       s.step_key, s.position, s.attempt, s.status AS step_status,
       s.agent_id, s.model_alias, s.outputs_json
FROM runs r JOIN automations a ON a.id=r.automation_id
LEFT JOIN run_steps s ON s.run_id=r.id
WHERE r.id=:run_id
ORDER BY s.position, s.attempt;
```

日誌用 `(run_id, sequence)` 游標分頁；相關審批可依同一 automation 找出，UI 必須清楚標示其真正 run_id，避免誤認為本次產生。

### 5. 牆模式：可展示工作 KPI

```sql
WITH visible_runs AS (
  SELECT r.* FROM runs r JOIN automations a ON a.id=r.automation_id
  WHERE a.wall_visible=1
)
SELECT
  (SELECT COUNT(*) FROM visible_runs WHERE status='succeeded'
   AND ended_at >= :day_start_ms AND ended_at < :day_end_ms) AS completed_today,
  (SELECT COUNT(*) FROM visible_runs WHERE status='running') AS running_now,
  (SELECT COUNT(*) FROM approvals p JOIN visible_runs r ON r.id=p.run_id
   WHERE p.status='pending' AND p.expires_at > :now_ms) AS pending_approvals,
  (SELECT COALESCE(SUM(u.input_tokens+u.output_tokens),0)
   FROM usage_events u JOIN visible_runs r ON r.id=u.run_id
   WHERE u.occurred_at >= :day_start_ms AND u.occurred_at < :day_end_ms) AS tokens_today;
```

## 完整性與保留策略

- 審批決策必須在交易內，以 `status='pending' AND expires_at > :now_ms` 做 compare-and-set。decisions_json 保存角色、決策、時間；驗證角色授權、不可自批、不可重複投票，all 模式須全員批准。正式多人審批建議增設 approval_decisions 表以支援獨立唯一約束和稽核。
- CHECK 只保護局部欄位；狀態轉移、JSON schema、時區、通知參照、機密遮罩及成本預留由服務驗證。日誌的 step_key 是標籤，並非 FK；需要 attempt 級稽核時增設 step_id。
- 同一交易記錄 usage event 及更新預算預留，dedupe_key 防止重試重複計費。小於一美仙的費用應先按供應商原始精度累積後結算，不能逐事件向上取整；若正式需要細粒度成本，將 cost_minor 改為整數微美元並同步改名、UI 換算。
- 建議 logs 保留 14 日，runs / steps 90 日，feed 按 YAML（預設 30 日），approvals 及 usage 365 日。先刪到期審批、再刪可清除 run；RESTRICT 防止刪走仍需稽核的 run。feed / usage 保留時 run_id 可設 NULL。未完結 run、pending approval 不按一般年齡刪除。
- 統計保留期比 runs 長時，先建立不含敏感資料的每日彙總；上例牆模式只查當日，不作長期歷史報表。刪除分批進行，索引支持保留期查找；自動化採停用而非硬刪除。
- HTML 是固定示例，不讀取此資料庫。時鐘是真實 HKT 時間，其餘數值是虛構；DDL 沒有被執行。
