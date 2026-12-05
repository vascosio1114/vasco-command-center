# SQLite v2 · 項目範圍與儀表板

此為未執行的設計 DDL，從 [v1 schema](../ops-v1/sqlite-schema.md) 延伸，並非可直接套入現有資料庫的 migration。沿用 automations、ai_agents、runs、run_steps、run_logs、approvals、feed_items、usage_events；新增 projects 與 metric_points。時間一律 UTC Unix epoch **毫秒 INTEGER**；UI 以 Asia/Hong_Kong 顯示。成本／審批金額是整數最小貨幣單位，不混幣加總。JSON 僅保存已驗證、已去機密的資料。

project_id 明確存在所有項目資料上，包括 runs/steps/logs：這是為了範圍索引、清理及避免 dashboard 每次繞經 automation JOIN。複合 FK 保證冗餘 project_id 與父項目一致。ai_agents 是共享服務狀態表，不屬於單一項目，也不直接暴露給 dashboard SQL。

## 建議 DDL

下列完整核心表保留 v1 的主要欄位及狀態約束；logs 加 channel 供不同 dashboard 分流。automation 改用項目內 ID；其他 opaque ID 保持全域唯一，並提供複合 UNIQUE 作 FK target。projects 及 automations 採封存／停用，不級聯刪除稽核資料。

```sql
PRAGMA foreign_keys=ON;

CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT '#718c76',
  description TEXT NOT NULL DEFAULT '',
  owners_json TEXT NOT NULL CHECK(json_valid(owners_json) AND json_type(owners_json)='array'),
  workspace_ref TEXT NOT NULL,
  config_json TEXT NOT NULL CHECK(json_valid(config_json)),
  wall_include INTEGER NOT NULL DEFAULT 0 CHECK(wall_include IN (0,1)),
  archived_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL CHECK(updated_at>=created_at)
);
CREATE TABLE automations (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
  owner_ref TEXT NOT NULL,
  trigger_type TEXT NOT NULL CHECK(trigger_type IN ('cron','interval','manual','event')),
  timezone TEXT NOT NULL,
  config_json TEXT NOT NULL CHECK(json_valid(config_json)),
  next_run_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL CHECK(updated_at>=created_at),
  PRIMARY KEY(project_id,id)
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
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  automation_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('queued','running','waiting_approval','succeeded','failed','cancelled','timed_out')),
  trigger_type TEXT NOT NULL CHECK(trigger_type IN ('cron','interval','manual','event')),
  config_snapshot_json TEXT NOT NULL CHECK(json_valid(config_snapshot_json)),
  scheduled_at INTEGER,
  started_at INTEGER,
  ended_at INTEGER,
  created_at INTEGER NOT NULL,
  output_json TEXT CHECK(output_json IS NULL OR json_valid(output_json)),
  error_code TEXT,
  UNIQUE(project_id,id),
  FOREIGN KEY(project_id,automation_id) REFERENCES automations(project_id,id) ON DELETE RESTRICT,
  CHECK(ended_at IS NULL OR (started_at IS NOT NULL AND ended_at>=started_at)),
  CHECK(status NOT IN ('running','waiting_approval') OR started_at IS NOT NULL),
  CHECK((status IN ('succeeded','failed','cancelled','timed_out') AND ended_at IS NOT NULL)
    OR (status IN ('queued','running','waiting_approval') AND ended_at IS NULL))
);
CREATE TABLE run_steps (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  run_id TEXT NOT NULL,
  step_key TEXT NOT NULL,
  position INTEGER NOT NULL CHECK(position>=0),
  attempt INTEGER NOT NULL DEFAULT 1 CHECK(attempt>=1),
  type TEXT NOT NULL CHECK(type IN ('fetch_fixture','transform','ai','feed_write','approval','action')),
  status TEXT NOT NULL CHECK(status IN ('pending','running','waiting_approval','succeeded','failed','skipped')),
  agent_id TEXT REFERENCES ai_agents(id) ON DELETE RESTRICT,
  model_alias TEXT,
  inputs_json TEXT CHECK(inputs_json IS NULL OR json_valid(inputs_json)),
  outputs_json TEXT CHECK(outputs_json IS NULL OR json_valid(outputs_json)),
  started_at INTEGER,
  ended_at INTEGER,
  UNIQUE(project_id,run_id,step_key,attempt),
  FOREIGN KEY(project_id,run_id) REFERENCES runs(project_id,id) ON DELETE CASCADE,
  CHECK(ended_at IS NULL OR (started_at IS NOT NULL AND ended_at>=started_at))
);
CREATE TABLE run_logs (
  id INTEGER PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  run_id TEXT NOT NULL,
  sequence INTEGER NOT NULL CHECK(sequence>=0),
  step_key TEXT,
  channel TEXT NOT NULL DEFAULT 'general',
  level TEXT NOT NULL CHECK(level IN ('debug','info','warn','error')),
  message TEXT NOT NULL,
  occurred_at INTEGER NOT NULL,
  UNIQUE(project_id,run_id,sequence),
  FOREIGN KEY(project_id,run_id) REFERENCES runs(project_id,id) ON DELETE CASCADE
);
CREATE TABLE approvals (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  run_id TEXT NOT NULL,
  action TEXT NOT NULL,
  action_snapshot_json TEXT NOT NULL CHECK(json_valid(action_snapshot_json)),
  reason TEXT NOT NULL,
  amount_minor INTEGER NOT NULL DEFAULT 0 CHECK(amount_minor>=0),
  currency TEXT NOT NULL CHECK(currency IN ('HKD','USD')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','expired','cancelled')),
  requested_by_ref TEXT NOT NULL,
  approver_refs_json TEXT NOT NULL CHECK(json_valid(approver_refs_json) AND json_type(approver_refs_json)='array'),
  mode TEXT NOT NULL DEFAULT 'any' CHECK(mode IN ('any','all')),
  decisions_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(decisions_json) AND json_type(decisions_json)='array'),
  requested_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK(expires_at>requested_at),
  resolved_at INTEGER,
  FOREIGN KEY(project_id,run_id) REFERENCES runs(project_id,id) ON DELETE RESTRICT,
  CHECK((status='pending' AND resolved_at IS NULL)
    OR (status<>'pending' AND resolved_at IS NOT NULL AND resolved_at>=requested_at))
);
CREATE TABLE feed_items (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  feed_id TEXT NOT NULL,
  run_id TEXT,
  source_key TEXT NOT NULL,
  payload_json TEXT NOT NULL CHECK(json_valid(payload_json) AND json_type(payload_json)='object'),
  observed_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK(expires_at>observed_at),
  UNIQUE(project_id,feed_id,source_key,observed_at),
  FOREIGN KEY(project_id,run_id) REFERENCES runs(project_id,id) ON DELETE RESTRICT
);
CREATE TABLE usage_events (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  dedupe_key TEXT NOT NULL,
  run_id TEXT,
  agent_id TEXT REFERENCES ai_agents(id) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK(kind IN ('model','tool')),
  model_alias TEXT,
  input_tokens INTEGER NOT NULL DEFAULT 0 CHECK(input_tokens>=0),
  output_tokens INTEGER NOT NULL DEFAULT 0 CHECK(output_tokens>=0),
  cost_minor INTEGER NOT NULL CHECK(cost_minor>=0),
  currency TEXT NOT NULL DEFAULT 'USD' CHECK(currency='USD'),
  occurred_at INTEGER NOT NULL,
  UNIQUE(project_id,dedupe_key),
  FOREIGN KEY(project_id,run_id) REFERENCES runs(project_id,id) ON DELETE RESTRICT
);
CREATE TABLE metric_points (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  metric TEXT NOT NULL,
  occurred_at INTEGER NOT NULL,
  series_key TEXT NOT NULL DEFAULT '',
  value NUMERIC NOT NULL CHECK(typeof(value) IN ('integer','real')),
  dimensions_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(dimensions_json) AND json_type(dimensions_json)='object'),
  PRIMARY KEY(project_id,metric,occurred_at,series_key)
);

CREATE INDEX automations_due ON automations(project_id,enabled,next_run_at);
CREATE INDEX runs_automation_time ON runs(project_id,automation_id,created_at DESC);
CREATE INDEX runs_status_time ON runs(project_id,status,created_at DESC);
CREATE INDEX runs_retention ON runs(project_id,ended_at);
CREATE INDEX steps_run_order ON run_steps(project_id,run_id,position,attempt);
CREATE INDEX steps_agent_status ON run_steps(project_id,agent_id,status);
CREATE INDEX logs_channel_time ON run_logs(project_id,channel,occurred_at DESC,id DESC);
CREATE INDEX logs_time ON run_logs(project_id,occurred_at);
CREATE INDEX approvals_queue ON approvals(project_id,status,requested_at);
CREATE INDEX approvals_run ON approvals(project_id,run_id);
CREATE INDEX approvals_retention ON approvals(project_id,status,resolved_at);
CREATE INDEX feed_recent ON feed_items(project_id,feed_id,source_key,observed_at DESC);
CREATE INDEX feed_retention ON feed_items(project_id,expires_at);
CREATE INDEX feed_run ON feed_items(project_id,run_id);
CREATE INDEX usage_time ON usage_events(project_id,occurred_at);
CREATE INDEX usage_run ON usage_events(project_id,run_id);
CREATE INDEX usage_agent_time ON usage_events(project_id,agent_id,occurred_at);
CREATE INDEX metrics_retention ON metric_points(project_id,occurred_at);
```

feed/usage 的 run FK 不用複合 `ON DELETE SET NULL`：SQLite 會同時把 project_id 設成 NULL，與 NOT NULL 衝突。改用 RESTRICT，清理交易先明確把 **run_id 單欄**設成 NULL，保留不可變 project_id，再刪 run。FK 任何欄為 NULL 時可省略父列匹配，但 project FK 仍獨立有效。使用者不能任意重綁 run：寫入服務在交易中驗證所有父子範圍，FK 是第二道保護。

metric_points 為通用時間序列／小型 KV：一個 metric＋series_key 在同一 bucket 只有一列。每日訂單及收入用當地午夜對應 UTC ms 作 bucket；週閱讀用當週一。stock 等 current 狀態放 feed，避免混淆歷史事件與最新快照。metric 的數值型別、currency、非負值、precision 由登記 schema 檢查；貨幣必須 integer，禁止用 REAL 儲存 cents。

## Dashboard 查詢隔離

單靠 UI project selector、外層 `WHERE project_id=...` 或簡單 SQL 包裝均不足以保障隔離，子查詢仍可能讀其他項目。建議由查詢服務使用每次請求專用的 SQLite 唯讀連線及固定 scoped TEMP views：

1. 先驗證登入角色可讀指定項目，再建立 read-only 連線；extension loading 關閉、deny ATTACH/PRAGMA/寫入／不在白名單的函數。宿主建立一個無參數、不可變的 `current_project_id()` scalar function，返回授權後 project id；呼叫方不可註冊／覆寫函數。每個連線只服務一個項目，用完即關閉。
2. 由可信 bootstrap 在啟用嚴格 authorizer **之前**建立以下 TEMP views；不插入 YAML SQL，也不把未驗證 id 拼入 DDL。scope function 若與 trusted_schema=OFF 一起使用，需宿主支援安全的 innocuous 標記；無此支援時採解析後綁定參數的 scoped CTE 與表名白名單，不能靜默放寬保護。
3. authorizer 只允許 SELECT／READ 已知 views；底層讀取只接受 `source/trigger_or_view` 是本服務建立的白名單 view 且 table/column 符合 view 依賴的情況。直接讀 main.*、sqlite_schema、其他 TEMP 物件、任意 table-valued function 一律拒絕。scope function 只准在 trusted view 內使用。不可讓 YAML 建立同名 view。**authorizer 的 callback 行為需在選定 driver 用子查詢、UNION、CTE 遮蔽、main. 前綴等案例實測**。
4. 單 statement parser 驗證，加 `sqlite3_stmt_readonly`，外層 `SELECT * FROM (<validated SELECT>) LIMIT 200`，named bind；prepare／step 都受 authorizer 及 progress handler 控制。LIMIT 不代替 timeout。每條最多 250ms、輸出 1 MiB，dashboard 合計 2 秒。若採 CTE 替代方案，必須由 AST 拒絕全部 base-table 引用／重名遮蔽；只加 CTE 並不足夠。

```sql
-- Trusted bootstrap only. current_project_id() is host-defined, not user SQL.
CREATE TEMP VIEW scoped_metric_points AS
SELECT metric,occurred_at,series_key,value,dimensions_json
FROM main.metric_points WHERE project_id=current_project_id();

CREATE TEMP VIEW scoped_feed_items AS
SELECT id,feed_id,source_key,payload_json,observed_at,expires_at
FROM main.feed_items WHERE project_id=current_project_id();

CREATE TEMP VIEW scoped_current_feed AS
SELECT id,feed_id,source_key,payload_json,observed_at,expires_at FROM (
  SELECT *,ROW_NUMBER() OVER (
    PARTITION BY feed_id,source_key ORDER BY observed_at DESC,id DESC
  ) AS rn FROM scoped_feed_items
) WHERE rn=1;

CREATE TEMP VIEW scoped_run_logs AS
SELECT id,channel,level,message,occurred_at
FROM main.run_logs WHERE project_id=current_project_id();

CREATE TEMP VIEW scoped_runs AS
SELECT id,status,created_at,ended_at
FROM main.runs WHERE project_id=current_project_id();
```

views 故意不公開 config_snapshot、inputs、actions、角色或 workspace_ref。日誌與 feed 在寫入前經允許 schema 及遮罩。不要以 SELECT-only 為理由開放任何資料欄位。cache key 包括 project_id、角色權限版本、設定 hash 和參數。HTML 沒有實作此安全邊界，也不執行 SQL。

## 首頁項目牆及全域審批

這兩類為可信應用查詢，不是 YAML widget 可執行的跨項目權限。應用先建立 `allowed_projects(id)` TEMP table，僅放已授權 project IDs；其內容及建立權限不給 dashboard 連線。所有跨項目結果須 JOIN 此表。`:day_start_ms/:day_end_ms` 由 HKT 當日界線換算；`:now_ms` 為 UTC。

```sql
-- Project cards: count automations rather than concurrent run attempts.
SELECT p.id,p.name,p.color,
  (SELECT COUNT(*) FROM automations a WHERE a.project_id=p.id
    AND EXISTS(SELECT 1 FROM runs r WHERE r.project_id=a.project_id
      AND r.automation_id=a.id AND r.status='running')) AS running,
  (SELECT COUNT(*) FROM automations a WHERE a.project_id=p.id
    AND (SELECT r.status FROM runs r WHERE r.project_id=a.project_id
      AND r.automation_id=a.id ORDER BY r.created_at DESC,r.id DESC LIMIT 1)='failed') AS failed,
  (SELECT COUNT(*) FROM approvals a WHERE a.project_id=p.id
    AND a.status='pending' AND a.expires_at>:now_ms) AS pending,
  (SELECT l.message FROM run_logs l WHERE l.project_id=p.id
    ORDER BY l.occurred_at DESC,l.id DESC LIMIT 1) AS activity,
  (SELECT l.occurred_at FROM run_logs l WHERE l.project_id=p.id
    ORDER BY l.occurred_at DESC,l.id DESC LIMIT 1) AS activity_at,
  (SELECT COALESCE(SUM(input_tokens+output_tokens),0) FROM usage_events u
    WHERE u.project_id=p.id AND u.occurred_at>=:day_start_ms
      AND u.occurred_at<:day_end_ms) AS tokens_today,
  (SELECT COALESCE(SUM(cost_minor),0) FROM usage_events u
    WHERE u.project_id=p.id AND u.occurred_at>=:day_start_ms
      AND u.occurred_at<:day_end_ms) AS usd_cost_minor
FROM projects p JOIN allowed_projects ap ON ap.id=p.id
WHERE p.archived_at IS NULL ORDER BY p.name LIMIT 200;

-- Global approvals, grouped by project in UI. NULL means all authorised projects.
SELECT a.id,a.project_id,p.name AS project,a.action,a.reason,
       a.amount_minor,a.currency,a.requested_at,a.expires_at
FROM approvals a JOIN projects p ON p.id=a.project_id
JOIN allowed_projects ap ON ap.id=a.project_id
WHERE a.status='pending' AND a.expires_at>:now_ms
  AND (:filter_project_id IS NULL OR a.project_id=:filter_project_id)
ORDER BY p.name,a.project_id,a.requested_at,a.id LIMIT 200;
```

全域計數用同一 predicate 的 COUNT，不能只數目前分頁。filter_project_id 是 bound value，選中未授權 project 得零列；不改變 allowed_projects。超過 200 條時用 `(project name,project_id,requested_at,id)` cursor 分頁，避免漏審批。牆 URL 選取先與 allowed_projects、projects.wall_include=1 求交集，再逐項目執行 wall.tiles 指定的 scoped queries；不把多個 project 合併到一條不受限的自訂 SQL。

## 每個示例 widget 的查詢

研究與電商的 SQL 同 [兩份完整 YAML](project-yaml.md)，以下集中列出，結果欄名一一對應 HTML `fixtures`。range_start/range_end：研究六週、電商七日；now/day 界線由宿主注入，threshold=10 是經型別驗證的 widget 參數。

```sql
-- papers_weekly → chart; wall uses last row's papers.
SELECT json_extract(dimensions_json,'$.week') AS week,value AS papers
FROM scoped_metric_points WHERE metric='papers_weekly'
  AND occurred_at>=:range_start_ms AND occurred_at<:range_end_ms
ORDER BY occurred_at LIMIT 12;

-- reading_queue → list
SELECT json_extract(payload_json,'$.title') AS title,
       json_extract(payload_json,'$.detail') AS detail
FROM scoped_current_feed WHERE feed_id='reading_queue' AND expires_at>:now_ms
ORDER BY json_extract(payload_json,'$.priority') DESC,source_key LIMIT 20;

-- citations → table
SELECT json_extract(payload_json,'$.title') AS title,
       json_extract(payload_json,'$.citations') AS citations,
       json_extract(payload_json,'$.state') AS state
FROM scoped_current_feed WHERE feed_id='citations' AND expires_at>:now_ms
ORDER BY citations DESC,source_key LIMIT 20;

-- research_log → log
SELECT strftime('%H:%M',occurred_at/1000,'unixepoch','+8 hours') AS time,message
FROM scoped_run_logs WHERE channel='research'
ORDER BY occurred_at DESC,id DESC LIMIT 20;

-- revenue_today → metric and wall; integer HKD cents.
SELECT CAST(COALESCE(SUM(value),0) AS INTEGER) AS value
FROM scoped_metric_points WHERE metric='revenue_daily_minor'
  AND occurred_at>=:day_start_ms AND occurred_at<:day_end_ms;

-- orders_today → metric
SELECT CAST(COALESCE(SUM(value),0) AS INTEGER) AS value
FROM scoped_metric_points WHERE metric='orders_daily'
  AND occurred_at>=:day_start_ms AND occurred_at<:day_end_ms;

-- orders_daily → bar chart
SELECT json_extract(dimensions_json,'$.day') AS day,CAST(value AS INTEGER) AS orders
FROM scoped_metric_points WHERE metric='orders_daily'
  AND occurred_at>=:range_start_ms AND occurred_at<:range_end_ms
ORDER BY occurred_at LIMIT 7;

-- low_stock → table
SELECT json_extract(payload_json,'$.item') AS item,
       json_extract(payload_json,'$.stock') AS stock,
       json_extract(payload_json,'$.state') AS state
FROM scoped_current_feed WHERE feed_id='stock' AND expires_at>:now_ms
  AND json_extract(payload_json,'$.stock')<:threshold
ORDER BY stock,source_key LIMIT 50;

-- fulfilment_log → log
SELECT strftime('%H:%M',occurred_at/1000,'unixepoch','+8 hours') AS time,message
FROM scoped_run_logs WHERE channel='fulfilment'
ORDER BY occurred_at DESC,id DESC LIMIT 20;

-- completed_today → Vasco OS metric and wall
SELECT COUNT(*) AS value FROM scoped_runs WHERE status='succeeded'
  AND ended_at>=:day_start_ms AND ended_at<:day_end_ms;

-- recent_activity → Vasco OS list
SELECT message AS title,
       strftime('%H:%M',occurred_at/1000,'unixepoch','+8 hours') AS detail
FROM scoped_run_logs ORDER BY occurred_at DESC,id DESC LIMIT 10;

-- signals_today → Radar AI metric and wall; daily aggregate bucket.
SELECT CAST(COALESCE(SUM(value),0) AS INTEGER) AS value
FROM scoped_metric_points WHERE metric='signals_daily'
  AND occurred_at>=:day_start_ms AND occurred_at<:day_end_ms;

-- radar_log → Radar AI log
SELECT strftime('%H:%M',occurred_at/1000,'unixepoch','+8 hours') AS time,message
FROM scoped_run_logs WHERE channel='radar'
ORDER BY occurred_at DESC,id DESC LIMIT 20;

-- card_feed → eBay table, same sign convention as wall.
SELECT json_extract(payload_json,'$.card_name') AS title,
       printf('%.2f',json_extract(payload_json,'$.current_minor')/100.0) AS current,
       printf('%.2f',json_extract(payload_json,'$.market_minor')/100.0) AS reference,
       100.0*(json_extract(payload_json,'$.market_minor')-
              json_extract(payload_json,'$.current_minor'))/
              json_extract(payload_json,'$.market_minor') AS discount
FROM scoped_current_feed WHERE feed_id='ebay-cards' AND expires_at>:now_ms
  AND json_extract(payload_json,'$.ends_at')>:now_ms
  AND json_type(payload_json,'$.market_minor')='integer'
  AND json_extract(payload_json,'$.market_minor')>0
  AND json_type(payload_json,'$.current_minor')='integer'
  AND json_extract(payload_json,'$.current_minor')>=0
  AND json_extract(payload_json,'$.currency')='HKD'
ORDER BY discount DESC,source_key LIMIT 50;

-- best_discount → eBay metric and wall. NULL if no valid current cards.
SELECT MAX(100.0*(json_extract(payload_json,'$.market_minor')-
                 json_extract(payload_json,'$.current_minor'))/
                 json_extract(payload_json,'$.market_minor')) AS value
FROM scoped_current_feed WHERE feed_id='ebay-cards' AND expires_at>:now_ms
  AND json_extract(payload_json,'$.ends_at')>:now_ms
  AND json_type(payload_json,'$.market_minor')='integer'
  AND json_extract(payload_json,'$.market_minor')>0
  AND json_type(payload_json,'$.current_minor')='integer'
  AND json_extract(payload_json,'$.current_minor')>=0
  AND json_extract(payload_json,'$.currency')='HKD';
```

差距 `%` 在 SQL 保持數值，UI 使用 signed_percent：`+25.0%`／`-5.3%`／`0.0%`，feed、metric、wall 一致；不是價格走勢箭頭。來源 JSON 仍需 v1 feed schema 驗證，SQL 篩選不是完整 schema validator。card_name 是虛構名稱，示例 URL 若需要僅限 example.com。最近快照先取 rn=1，再判斷 expires_at，避免最新資料失效後悄悄回退到較舊快照。

## 保留策略：修正 v1 的 365d／90d 衝突

**90 日是無審批依賴 run 的一般保留期，不是所有 run 的硬上限。** approval 保留至 resolved_at 後 365 日，pending 不按年齡刪。若 run 有任何尚存 approval，run 與 steps 一起延長，至少保留到最後一筆審批清除；所以 365 日審批與 90 日普通 run 不再互相矛盾。稽核 action_snapshot_json 保存在 approval，14 日 debug log 不是審批憑證。

| 資料 | 清理條件 |
|---|---|
| approvals | 非 pending，resolved_at < now − 365d，沒有 legal hold |
| runs / steps | 終態，ended_at < now − 90d，且沒有任何 approval；steps 隨 run cascade |
| run_logs | occurred_at < now − 14d；需長期稽核資料必須轉到 approval snapshot |
| feed_items | expires_at <= now；預設 30d，可由 validated automation feed retention 設定 |
| usage_events | occurred_at < now − 365d；未刪時可脫離 run，但保留 project_id |
| metric_points | 預設 365d；更長分析需要另設已去識別的日彙總策略 |
| projects / automations | 預設封存／停用；不硬刪仍有關聯資料的父列 |

legal hold 為正式版待加的策略／表，不在以上 DDL；若需要，清理服務必須從外部受控政策取得 hold 清單並排除，不可自行假設沒有 hold。過期 pending 應先由到期工作以 compare-and-set 轉 expired 並設 resolved_at，再開始計 365 日。

以下清理流程由可信寫入服務執行，**不是允許 dashboard 執行的 SQL**。每 project 一個交易、小批次；cutoff_90_ms/cutoff_365_ms 已由服務計算。候選 run 只生成一次，避免 detach 與 delete 選出不同批次。

```sql
BEGIN IMMEDIATE;
-- Caller has already excluded projects/rows under legal hold.
DELETE FROM approvals WHERE id IN (
  SELECT id FROM approvals WHERE project_id=:project_id
    AND status<>'pending' AND resolved_at<:cutoff_365_ms
  ORDER BY resolved_at,id LIMIT 200
);
CREATE TEMP TABLE prune_runs(id TEXT PRIMARY KEY);
INSERT INTO prune_runs
SELECT r.id FROM runs r WHERE r.project_id=:project_id
  AND r.status IN ('succeeded','failed','cancelled','timed_out')
  AND r.ended_at<:cutoff_90_ms
  AND NOT EXISTS(SELECT 1 FROM approvals a
                 WHERE a.project_id=r.project_id AND a.run_id=r.id)
ORDER BY r.ended_at,r.id LIMIT 200;
UPDATE feed_items SET run_id=NULL
WHERE project_id=:project_id AND run_id IN (SELECT id FROM prune_runs);
UPDATE usage_events SET run_id=NULL
WHERE project_id=:project_id AND run_id IN (SELECT id FROM prune_runs);
DELETE FROM runs WHERE project_id=:project_id AND id IN (SELECT id FROM prune_runs);
DROP TABLE prune_runs;
COMMIT;
```

其他到期清理也按 project_id 索引分批。FK RESTRICT 保留作最後防線，不依賴捕捉 FK 錯誤來正常控制清理。90d run 尚有 approval 時直接跳過；沒有任意刪除批准歷史來迎合 90d 限額。

## 遷移與完整性待驗證

- 先明確映射 v1 每個 automation 至 project；不能按名稱猜。runs 經 automation 回填，其餘沿 run 回填；既有 run_id=NULL 的 feed/usage 必須另有可信映射，否則隔離到待人工處理集合。不得把未知資料預設歸到所有人可讀的項目。
- 需建新表、回填、驗證 composite FKs、對帳 counts／成本／審批，通過 foreign_key_check/integrity_check 後才交換表；此稿沒有執行 migration。
- 取消／排隊即失敗的 run 可沿用 v1 做法，started_at 與 ended_at 同設決策時間，duration 0。更精細的執行時間語意可另改 schema。
- approval 決策在交易中驗證狀態、到期、角色、不可自批、內容快照；all 模式不得重複投票。正式多角色稽核宜另建 approval_decisions `(project_id,approval_id,role_ref)` unique，而非允許直接覆寫 JSON。
- usage 去重按 project_id/dedupe_key；小於一美仙成本先按原始精度累積後結算，不能每次向上取整。若需要逐事件精確值，統一升級成整數微美元並改欄名及 UI。
- schema、query authorizer、migration、清理及 timeout 仍待正式實作測試；本次只交付設計文件，不啟動資料庫、server 或任何測試 process。
