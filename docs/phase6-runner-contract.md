# Phase 6 contract: ops runner + approvals

Approved by Vasco 2026-12-14. This file is the single contract shared by the
command-center code (`server/`, `src/`) and the vasco-os files. Do not change it without Vasco.

## 0. Processes and paths
- Runner = separate Node process. Entry `server/runner/index.ts` -> `dist-server/server/runner/index.js`.
  Started by `start-ops-runner.ps1` (repo root) from a Windows scheduled task "Vasco Ops Runner"
  (logon trigger, Interactive, Limited, same as "Vasco Command Center"). Vasco registers it himself.
- Runner and UI share ops.db (`openOpsStore`): WAL + `busy_timeout = 5000`.
- `VASCO_OS_ROOT` (default `~/vasco-os`), `VASCO_PYTHON` (absolute python.exe; required, runner refuses to start without it),
  `VASCO_OS_HOME` (dispatch.py state dir, default `~/.vasco-os`).
- Runner state dir: `<VASCO_OS_HOME>/runner/` (ticket temp files, runner log).
- The runner never opens, reads, lists or decrypts any `*.dpapi` file and never passes key env vars.
  Children get only this env allowlist: PATH, SYSTEMROOT, WINDIR, COMSPEC, USERPROFILE, HOME, LOCALAPPDATA,
  APPDATA, TEMP, TMP, PYTHONIOENCODING=utf-8, PYTHONUTF8=1, VASCO_OS_HOME, VASCO_OS_ROOT, VASCO_OPS_DATABASE_PATH.
- Projects come from ops.db `projects` (root_path). A project whose root_path contains `weishanlee` (any case)
  is ignored entirely by the runner (never read, never run).

## 1. Automation YAML v2 (`<project>/automations/<id>.yaml`, listed in `.vasco/project.yaml`)
v1 files stay valid for display only; the runner executes only `version: 2`.

```yaml
version: 2
id: weekly-health-check          # slug, must equal file basename
name: 每週工作區健康檢查
description: ...                 # optional
enabled: true
owner: role_operator
timezone: America/Toronto        # optional IANA zone; DEFAULT America/Toronto. Never the system zone.
trigger:
  type: cron                     # cron | manual
  cron: '0 9 * * 1'              # 5 fields, evaluated in `timezone`
  day_match: any                 # optional any|all. any = classic cron OR of day-of-month/day-of-week;
                                 # all = both must match (first Monday: '0 10 1-7 * 1' + all)
catch_up:                        # required for cron
  policy: run_once               # run_once | skip
  max_age_hours: 72              # 1..720
limits:
  timeout_seconds: 3600          # whole run, 1..86400
steps:                           # 1..20
  - id: collect                  # slug, unique
    type: script                 # (a) whitelisted script
    script: health_check         # id in vasco-os automations/allowed-scripts.yaml; never a command or path
    args: {days: 7}              # only args declared in the whitelist; values string|integer|boolean or a
                                 # template '{{steps.<id>.<field>}}' / '{{run.scheduled_date}}'
    timeout_seconds: 300         # <= whitelist max_timeout_seconds
    retries: 1                   # 0..5
    backoff_seconds: 60          # optional, fixed, default 60
  - id: research
    type: dispatch               # (b) via vasco-os/workers/dispatch.py
    worker: agy_neon             # never agy_claude
    category: web_research       # must exist in routing.yaml
    effort: medium               # optional
    exam: false                  # optional -> --exam
    ticket: |                    # five-part ticket; may use the same templates
      GOAL: ...
    timeout_seconds: 1200
    retries: 1
    requires_approval:           # optional on ANY step
      action: 派偵察工單          # <=200 chars
      reason: ...
      amount_minor: 0            # integer >=0
      currency: USD              # HKD|USD
      expiry_seconds: 86400      # 60..86400, default 86400 (24 h)
outputs:                         # optional, same shape as v1 outputs.feeds
  feeds: [{id: workspace_health, schema: {...}, retention_days: 30}]
```

### DST and time zone rules
- Cron is evaluated with `Intl` in `timezone` only; `process.env.TZ` / system zone never matters.
- Fall back (repeated local hour): a matching local minute fires once (the first occurrence).
- Spring forward (missing local hour): a job whose local time falls in the gap fires once at the first
  existing local minute after the gap (e.g. `30 2 * * *` on 2026-03-08 Toronto -> 03:00 EDT).

## 2. Whitelist (`<VASCO_OS_ROOT>/automations/allowed-scripts.yaml`, Vasco approves every entry)
```yaml
version: 1
scripts:
  health_check:
    interpreter: python                       # only 'python' (= VASCO_PYTHON)
    path: scripts/automation/health_check.py  # relative to VASCO_OS_ROOT, no '..', must stay inside after realpath
    sha256: <64 hex>                          # runner refuses if the file hash differs
    max_timeout_seconds: 600
    args:                                     # passed as --<name> <value>, in declaration order
      days: {type: integer, min: 1, max: 31, required: false}
      date: {type: date}                      # YYYY-MM-DD
      dispatch_output: {type: dispatch_output}  # must realpath inside <VASCO_OS_HOME>/dispatch-out/
```
Arg types: integer{min,max}, boolean (passes `--name` only when true), date, enum{values}, dispatch_output.
No free-text string type. argv is built as an array; `shell: false` always.

### Refusals (step fails with error_code, no retry)
`script_not_whitelisted`, `script_hash_mismatch`, `script_path_rejected`, `arg_rejected`,
`banned_flag` (any argv element matching dispatch.py BANNED or `--yolo`, `bypassPermissions`,
`--dangerously*`, `--always-approve`, `dontAsk`, `danger-full-access`, `--vasco-approved`),
`worker_rejected` (agy_claude or not active in workers.yaml), `category_rejected`.

## 3. Script / dispatch protocol
- Script stdout: free text, plus optionally ONE final line `RESULT <json object>`. Parsed object -> step outputs.
  `RESULT.feeds: [{feed_id, source_key, payload, ttl_hours}]` -> feed_items rows, only for feeds declared in
  `outputs.feeds`. Exit code 0 = success, anything else = failure (retryable).
- Dispatch: `VASCO_PYTHON <root>/workers/dispatch.py run <worker> --category <c> --ticket-file <tmp> [--effort e]
  [--exam]`. Runner parses the first stdout line `DISPATCH {json}`; step outputs = {dispatch_id, output_path,
  exit_status, error_code}. exit_status ok -> success; timeout|error -> retryable; error_code in
  {private_data_rejected, exam_data_rejected, cwd_rejected, needs_vasco_approval, unsafe_worker_flag,
  bad_effort, git_guard_failed} -> failed without retry.
- Timeout: kill the whole child tree (Windows `taskkill /PID <pid> /T /F` via spawn argv; elsewhere process group).
  Step status `timed_out`; run status `timed_out` if the run limit hits.

## 4. Scheduling
- Single runner: row in `runner_lease` renewed every 15 s; another runner exits if the lease is younger than 60 s.
- Tick every 15 s. Global serial: at most ONE run in status `running` across all projects. `waiting_approval`
  runs do not hold the slot; when approved they go back to `queued` and resume at the approved step.
- One automation never has more than one run in queued/running/waiting_approval.
- `automation_state(project_id, automation_id, last_slot_at)`. First sight -> last_slot_at = now (no history replay).
  Each tick: slots in (last_slot_at, now]. Latest slot within 120 s of now -> enqueue it. Otherwise it was missed:
  run_once and now-latest <= max_age_hours -> enqueue ONE run (log 'catch_up'); else write ONE run with status
  `skipped`, error_code `missed_skipped`, output_json {missed_slots: n}. Then last_slot_at = latest slot.
- Runner start: runs left `running` -> `failed`, error_code `runner_interrupted` (never re-executed automatically).
- Runs keep `config_snapshot_json`; resume uses the snapshot, but whitelist hash is re-checked at execution time.

## 5. Approvals
- Step with requires_approval: before executing it, step + run -> `waiting_approval`, insert approvals row
  (kind `step`, action/reason/amount/currency, action_snapshot_json = resolved ticket or argv, expires_at =
  now + expiry_seconds).
- `POST /api/ops/approvals/:id/decision` body `{decision: 'approve'|'reject', note?: string<=500}` behind
  authenticateToken. Single atomic UPDATE ... WHERE status='pending' AND expires_at>now; sets decided_by =
  authenticated username, resolved_at, decisions_json. 200 with the row; 404 unknown; 409 already decided or
  expired; 400 bad body.
- Runner tick: pending rows with expires_at<=now -> `expired`. rejected/expired step approval -> step `skipped`,
  run `cancelled` with error_code `approval_rejected` / `approval_expired`. approved -> run `queued`.
- Routing proposals: runner scans `<root>/routing-proposals/*.yaml` with `status: pending`. For each file with no
  approvals row of kind `routing_proposal` and the same ref+sha256, insert one (project vasco-os, run_id NULL,
  ref = relative path, action `改路由：<category>`, reason = one-line summary of `change`, amount 0 USD,
  expires 7 days = 604800 s). If a pending row's file sha changes -> old row `cancelled`, new row inserted.
  Decision only records; nothing edits routing.yaml or the proposal file (Claude applies it).
- "已批准、未套用" = approvals kind routing_proposal status approved whose ref file still says `status: pending`.
  Shown on the Today page and in the weekly health check.
- Expiry caps: step 86400 s; routing proposals 604800 s; project config `approvals.expiry_seconds` max raised to 604800.

## 6. Schema v3 (transactional migration from v2; tables rebuilt where CHECKs change)
- runs.status += `skipped`.
- run_steps.type += `script`, `dispatch`; run_steps.status += `timed_out`, `cancelled`; new columns
  exit_code INTEGER, error_code TEXT, dispatch_id TEXT.
- approvals: run_id NULLABLE (FK still enforced when set); new columns kind TEXT NOT NULL DEFAULT 'step'
  CHECK(kind IN ('step','routing_proposal')), ref TEXT, ref_sha256 TEXT, decided_by TEXT, note TEXT;
  CHECK(kind='step' AND run_id IS NOT NULL OR kind='routing_proposal' AND ref IS NOT NULL).
- New tables automation_state, runner_lease.
- Existing data preserved. An old UI build refuses v3 (expected): order is build -> restart UI -> start runner.
