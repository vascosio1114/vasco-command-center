# Ops mode · Phase 4b

Ops is a read-only operations workspace alongside the existing chat workspace. `/ops` opens Today. Sessions use the existing project state, pagination and chat selection callbacks. There is no automation executor, approval action, external integration, generated activity or seeded data. Empty results show 「未有數據」; missing project configuration shows 「未設定」.

## Storage and configuration

`server/modules/ops` owns a separate better-sqlite3 writer. `VASCO_OPS_DATABASE_PATH` selects its file; otherwise it uses `ops.db` beside `DATABASE_PATH`, or the external `.cloudcli` directory under the runtime user's home. Application-directory paths and the auth database itself are rejected. Migrations are transactional and versioned with `user_version=2`. The v2 schema is retained, with `root_path`, `sort_order` and `archived` added to projects. All timestamps are epoch milliseconds; child relationships retain composite project foreign keys. `*.db` is ignored. Never put runtime data in the checkout.

Projects are discovered through the existing projects module. Ops joins on CloudCLI's opaque project id (`workspace_ref`); client code cannot register arbitrary paths. A configured project takes its YAML id at first registration. An unconfigured project uses its root folder slug when valid, otherwise a deterministic `project-<hash>` id, visible in the projects response. Its id is immutable: use this id when adding its configuration later. Project order is shared server state, persisted transactionally. Expansion alone is stored locally with guarded storage access.

Lookup order:

1. `<project-root>/.vasco/project.yaml`
2. `<ops-data-directory>/projects/<registered-project-id>.yaml`

Referenced automation files are relative to the project root, with an override fallback under `<ops-data-directory>/projects/<project-id>/automations/`. Only bounded YAML files are read; realpath containment prevents symlink escape. Invalid existing files do not silently fall back to another configuration. Errors use field names, without absolute paths or parser snippets.

The v2 format and v3 Today addendum are supported. `timezone` is an optional project-level extension, defaulting to `Asia/Hong_Kong`; automation files retain their required timezone. The YAML parser rejects duplicate keys, explicit tags, anchors, aliases and unknown structural fields. Limits include 128 KiB per file, 50 named queries, 16 KiB per SQL, 24 dashboard widgets and two Today widgets. Only `threshold` (integer 0–10000) is a configurable query parameter. Role, agent and model references are display metadata in this phase; deployment allow-list resolution belongs to the future executor and is not treated as authorization.

## Query isolation

Thread termination does not reliably interrupt a synchronous native SQLite step, so this implementation uses OS process termination. Each widget query runs in a fresh child process with a separate `node:sqlite` read-only connection. It enables defensive mode, forbids extension loading, creates trusted TEMP views, then installs a deny-by-default authorizer. A host closure fixes the project id. Only SELECT, whitelisted functions, scoped view reads and the exact underlying columns accessed from their trusted views are allowed. Direct base-table reads, schema access, PRAGMA functions, ATTACH, DDL/DML and recursive queries are denied. Scope ids are never interpolated into SQL or accepted as YAML parameters.

Node must expose `DatabaseSync.setAuthorizer` and `enableDefensive`. Unsupported runtimes fail closed with an explicit query error; there is no unprotected fallback. The repository's Node 22 recommendation is insufficient on releases without those APIs. See [Node SQLite documentation](https://nodejs.org/api/sqlite.html#databasesetauthorizercallback).

SQLite parses the complete outer `SELECT * FROM (<query>) LIMIT 200`. A separate read-only better-sqlite3 connection checks `statement.readonly` without executing it, because node:sqlite has no corresponding statement property. Only the authorized node connection returns rows. A lexer rejects statement separators, positional parameters and all `WITH` clauses: **nonrecursive CTEs are deliberately not supported** to prevent CTE names from impersonating trusted view sources. Use nested SELECTs instead. Qualified scoped views are safe; qualified base tables are denied.

Query processes are killed after 250 ms including startup; a dashboard has a two-second query budget. Results are capped at 200 rows and 1 MiB; mini widgets at five rows. Missing/extra bind parameters are rejected, and errors return a trace id without SQLite messages. Identical queries are deduplicated within one dashboard request; no cross-project cache exists. Date parameters use the project's timezone, including DST boundaries. The default range is 30 elapsed-day offsets before today's start through today's end. Interval next-run estimates anchor to the last run when available; without history they mean one interval from observation. No background scheduler is created.

## Routes

Every API route is mounted in `server/index.ts` behind the unchanged `authenticateToken` middleware and existing authenticated body parser. All responses are `no-store`.

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/ops/projects` | Synchronize registered projects; config, automation metadata, badges and today's usage |
| PUT | `/api/ops/projects/order` | Persist an exact permutation of current project ids |
| GET | `/api/ops/projects/:id/widgets/:view` | Dashboard or Today widgets, protected SQL execution |
| GET | `/api/ops/approvals?project=:id` | Read-only approvals; optional project filter |
| GET | `/api/ops/projects/:id/automations/:automation/runs` | Run history |
| GET | `/api/ops/projects/:id/runs/:run` | Steps and bounded logs |

Browser routes `/ops`, `/ops/:view/:project/:automation?` stay inside the existing protected application router. `/ops/dashboard/:project?chrome=0` hides workspace chrome but grants no extra access. Access follows CloudCLI's existing authenticated local-workspace model; this phase does not add a multi-user project ACL model.

## Installing the config templates

The files under `examples/vasco-os` and `examples/weishanlee-research` contain config and SQL only. Register each project through CloudCLI first. Before its first ops registration, copy that example's `.vasco/project.yaml` into the intended project's `.vasco` directory. For the workspace-health example, also copy `automations/weekly-health-check.yaml` into the project-root `automations` directory. If ops already assigned a generated id, update the template's `id` to the registered id. Alternatively install the YAML using the external override lookup above. Do not copy runtime database files into this repository.

The health check declares a Monday 09:00 Hong Kong schedule and review steps but will not run. Queries return empty results until an external producer supplies validated data. The examples do not INSERT any rows and do not use aggregate defaults that invent zeros.

## Deliberate limits and review notes

- Executor, approval actions, provider calls, budget reservation and notifications are deferred. Approval controls are disabled with 「下一階段」.
- Chart/list/log widgets display 「此組件類型未支援」; metric/table/mini-table/mini-list render results. Wall displays 「下一階段」.
- The initial UI refreshes at 60 seconds. Per-widget refresh intervals, sections, thresholds and size hints validate but are not rendered/scheduled individually.
- Cron supports numeric five-field lists/ranges/steps, standard day-of-month/day-of-week OR semantics, and a bounded 366-day search. Repeated local minutes in a one-hour DST overlap are skipped; uncommon non-hour historical timezone transitions need further coverage.
- The tree has fixed child views, nested session/automation leaves and roving keyboard focus. Conversations use the existing session cache and pagination.
- Mobile CSS uses a drawer and single-column widgets. Visual browser acceptance at 390px and screen-reader acceptance still require review; no server was started for this work.

Tests live in each ops module's `tests` directory. The route test drives Express in process without opening a listening port. Isolation tests cover two projects, forbidden access forms, parameter replacement, row limits, timeout and database-file integrity.

## Dispatch log (Phase 5)

The transactional `user_version=2` migration adds the global `dispatches` table; fresh stores migrate through v1 and existing v1 rows are preserved. Dispatches have no project foreign key. Unknown costs remain SQL NULL, and machine-local `output_path` values are neither stored nor opened.

Ingestion reads `~/.vasco-os/dispatch-ledger.jsonl` and every `*.jsonl` directly in `~/.vasco-os/ledgers/` (including nightly Mac copies). `VASCO_OS_HOME` overrides the `.vasco-os` base directory. Symlinks are rejected. Files over 50 MiB and lines over 64 KiB are skipped, as are invalid schema-1 events, missing fields, bad types and unknown keys.

Each ingest uses one transaction: runs deduplicate by dispatch id across all files, then reviews apply only when their timestamp is newer. Reviews without a matching run are reconsidered on the next scan. The result reports files encountered, runs inserted, reviews applied and invalid lines/files skipped; duplicates and stale/unmatched reviews are no-ops. Ingest runs at server startup after opening the store, and at the start of project listing, throttled to one attempt per 60 seconds. Failures are logged without ledger contents and do not break requests.
