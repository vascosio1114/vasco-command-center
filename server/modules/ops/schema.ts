/** Used by the ops store for its transactional v1-to-v2 migration. */
export const OPS_DISPATCH_SCHEMA = `
CREATE TABLE dispatches (
  id TEXT PRIMARY KEY CHECK(length(id) BETWEEN 8 AND 64),
  worker TEXT NOT NULL, agent TEXT NOT NULL, category TEXT NOT NULL, host TEXT NOT NULL, repo TEXT,
  started_at INTEGER NOT NULL, ended_at INTEGER NOT NULL CHECK(ended_at>=started_at),
  duration_ms INTEGER NOT NULL CHECK(duration_ms>=0),
  exit_status TEXT NOT NULL CHECK(exit_status IN ('ok','error','quota','timeout')), error_code TEXT,
  cost_usd_micro INTEGER CHECK(cost_usd_micro IS NULL OR cost_usd_micro>=0),
  cost_source TEXT NOT NULL CHECK(cost_source IN ('reported','estimated','quota','own_hardware','unknown')),
  escalated_from TEXT, ticket_sha256 TEXT NOT NULL, is_exam INTEGER NOT NULL CHECK(is_exam IN (0,1)),
  accepted INTEGER CHECK(accepted IS NULL OR accepted IN (0,1)),
  review_score INTEGER CHECK(review_score IS NULL OR review_score BETWEEN 1 AND 5),
  review_note TEXT, reviewed_at INTEGER, ingested_at INTEGER NOT NULL
);
CREATE INDEX dispatches_worker_time ON dispatches(worker,started_at DESC);
CREATE INDEX dispatches_category_time ON dispatches(category,started_at DESC);
CREATE INDEX dispatches_exam_time ON dispatches(is_exam,started_at DESC);
`;

/** Used by the ops store for its transactional initial migration. */
export const OPS_SCHEMA = `
PRAGMA foreign_keys=ON;

CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  root_path TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1)),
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
`;

// Preserve the frozen legacy definitions while rebuilding only the changed tables.
const runnerTables = ['runs', 'run_steps', 'approvals'].map(name => {
    let ddl = OPS_SCHEMA.slice(OPS_SCHEMA.indexOf(`CREATE TABLE ${name} (`));
    ddl = ddl.slice(0, ddl.indexOf('\n);') + 4);
    if (name === 'runs')
        ddl = ddl.replace("'cancelled','timed_out'", "'cancelled','timed_out','skipped'")
            .replace('CHECK(ended_at IS NULL OR (started_at IS NOT NULL AND ended_at>=started_at))',
                "CHECK(ended_at IS NULL OR (started_at IS NOT NULL AND ended_at>=started_at) OR (status='skipped' AND started_at IS NULL AND ended_at>=created_at))")
            .replace("(status IN ('queued','running','waiting_approval') AND ended_at IS NULL)",
                "(status IN ('queued','running','waiting_approval') AND ended_at IS NULL) OR status='skipped'");
    if (name === 'run_steps')
        ddl = ddl.replace("'approval','action'", "'approval','action','script','dispatch'")
            .replace("'failed','skipped'", "'failed','skipped','timed_out','cancelled'")
            .replace('  agent_id TEXT', '  exit_code INTEGER, error_code TEXT, dispatch_id TEXT,\n  agent_id TEXT');
    if (name === 'approvals')
        ddl = ddl.replace('run_id TEXT NOT NULL', 'run_id TEXT')
            .replace('  action TEXT', `  kind TEXT NOT NULL DEFAULT 'step' CHECK(kind IN ('step','routing_proposal')),
  ref TEXT, ref_sha256 TEXT, decided_by TEXT, note TEXT,
  action TEXT`)
            .replace('  FOREIGN KEY(project_id,run_id)', `  CHECK(kind='step' AND run_id IS NOT NULL OR kind='routing_proposal' AND ref IS NOT NULL),
  FOREIGN KEY(project_id,run_id)`);
    return ddl.replace(`CREATE TABLE ${name} (`, `CREATE TABLE ${name}_v3 (`);
}).join('\n');

/** Used by the ops store to rebuild changed tables inside the v3 transaction. */
export const OPS_RUNNER_SCHEMA = runnerTables;

/** Used by the ops store to create runner state before committing schema v3. */
export const OPS_RUNNER_STATE_SCHEMA = `
CREATE TABLE automation_state (
  project_id TEXT NOT NULL,
  automation_id TEXT NOT NULL,
  last_slot_at INTEGER NOT NULL,
  PRIMARY KEY(project_id,automation_id),
  FOREIGN KEY(project_id,automation_id) REFERENCES automations(project_id,id) ON DELETE RESTRICT
);
CREATE TABLE runner_lease (
  id INTEGER PRIMARY KEY CHECK(id=1),
  owner TEXT NOT NULL,
  renewed_at INTEGER NOT NULL
);
`;

const alertApprovals = OPS_RUNNER_SCHEMA.slice(OPS_RUNNER_SCHEMA.indexOf('CREATE TABLE approvals_v3 ('));

/** Used by the ops store to rebuild approvals inside the v4 transaction. */
export const OPS_ALERT_SCHEMA = alertApprovals
    .slice(0, alertApprovals.indexOf('\n);') + 4)
    .replace('CREATE TABLE approvals_v3 (', 'CREATE TABLE approvals_v4 (')
    .replace("CHECK(kind IN ('step','routing_proposal'))", "CHECK(kind IN ('step','routing_proposal','alert'))")
    .replace(
        "CHECK(kind='step' AND run_id IS NOT NULL OR kind='routing_proposal' AND ref IS NOT NULL)",
        "CHECK(kind='step' AND run_id IS NOT NULL OR kind='routing_proposal' AND ref IS NOT NULL OR kind='alert' AND ref IS NOT NULL AND run_id IS NULL)",
    );
