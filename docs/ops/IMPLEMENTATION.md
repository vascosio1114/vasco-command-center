# Phase 4b implementation handoff

Implemented on `feat/phase4-ops` in the designated worktree. No commit, push, merge, application-server start/restart, or application build was performed. Auth implementation and behavior were not changed. Example configs were not installed into real projects.

## Delivered

- Separate versioned SQLite ops store, project-scoped foreign keys, external-path checks (including canonical paths), and ignored database sidecars.
- Protected dashboard query processes with deny-by-default authorizers, readonly checks, scoped TEMP views, bound parameters, row/byte limits, deadlines and fail-closed runtime detection.
- Strict structural YAML validation, external overrides, read-only automation metadata, numeric five-field cron/interval next-run display, and timezone-aware day boundaries.
- Authenticated project synchronization, persistent project order, widget results, approvals, runs, steps and logs.
- Ops mode, Today, project tree with session/automation leaves, keyboard navigation and reordering, mobile drawer, dashboard-only windows, read-only approvals and run details. Existing project/session state and chat selection are reused.
- Data-free example configurations for the two requested projects and architecture/install documentation.

## Verification

| Check | Result |
|---|---|
| Exact `npm test` | Exit 1 before discovery: `uv_os_get_passwd` / `ENOMEM` in tsx. **0 tests run**; this is runner startup failure, not an assertion failure. |
| Exact `npm run test:client` | Exit 1 before discovery: esbuild cannot read the parent directory while loading Vite config. **0 tests run**. |
| Adapted full client suite | **1,331 passed, 0 failed; 178 files passed.** Used `--configLoader runner` and process-local `NODE_OPTIONS=--no-experimental-webstorage`. No test configuration file was changed. |
| Final focused ops backend checks | **28 passed, 0 failed**, including 19 hostile-query subtests. The name-filtered Node runner reports **166 pass / 0 fail**, because it additionally counts 138 unmatched test-file processes; that is not 166 ops assertions. |
| Adapted full backend suite | Did not finish: stalled after the existing OpenCode model tests. Before interruption it emitted **610 passing and 22 failing result lines**. These are partial observations, not a completed suite summary. All ops tests appearing in this run passed. |
| `npm run typecheck` | **Passed**, exit 0, no diagnostics. |
| `npm run lint` | **Passed**, exit 0: **0 errors, 163 warnings**. No warnings in changed/new files. |
| `git diff --check` | Passed. |

The backend runner adaptation was an ignored, test-process-only preload that supplied a synthetic effective-user id for tsx's temporary-directory naming, avoiding the restricted Windows username lookup. It did not change application auth or filesystem permissions. A later attempt to bound the full run with a test timeout still did not produce a complete summary; the stalled run was stopped. Runtime/application code does not use this preload.

Initial new-test failures exposed and led to fixes for a mock setup, a tree-chevron assertion, and query-child serialization. The final focused checks pass. The expensive-query test also demonstrated that terminating a worker thread did not promptly interrupt native SQLite work; query execution now uses killable OS child processes and waits for process exit.

The 22 full-backend failures were in **unchanged, existing tests**, grouped below. A clean-baseline full-suite run was not completed, so these are not claimed as independently proven baseline failures. No failure was observed in the new ops tests.

| Existing test area | Observed failures |
|---|---:|
| Agent API continuation/project/provider checks | 3 |
| Database project creation | 1 |
| File-tree path/symlink handling | 2 |
| Git untracked-file diff | 1 |
| Webhook retry/slow-delivery behavior | 2 |
| Project clone/conflict handling | 2 |
| Claude provider credential-fixture/status checks | 11 |

Examples of observed causes include Windows path normalization mismatches and environment-sensitive fixtures/timing. Those unrelated modules were not modified to make this suite green. Browser screenshots, a real 390px browser check, and screen-reader acceptance were not performed because no application server/build was started.

## Decisions, deviations and open questions

1. **Child processes replace worker threads** for enforceable native-query cancellation. Each query still uses node:sqlite with the required authorizer; the better-sqlite3 connection only prepares a readonly-check statement and never returns dashboard rows.
2. **All WITH clauses are rejected**, including nonrecursive CTEs. This is stricter than the proposed v2 query language and prevents trusted-view source-name impersonation. Nested SELECTs are supported. No security fallback is provided on older Node runtimes.
3. Project `timezone` is a documented optional extension. It defaults to `Asia/Hong_Kong`; automation timezone remains required. Numeric cron fields are supported, with a bounded one-year search. Exotic historical/non-hour DST overlap behavior remains a limitation.
4. Role/agent/model references validate structurally but are not resolved against a new ops authorization registry. There is no executor or action endpoint. Deployment role/model mappings and any future multi-user project ACL model remain open design work.
5. Widget refresh currently uses 60 seconds. Sections, thresholds and size hints are validated metadata but not separately rendered; per-widget refresh scheduling is deferred. The default range is the prior 30 elapsed days through the end of the current local day.
6. No automation executor, approval action, chart/list/log renderer, or real wall mode is implemented. Unsupported widgets and wall/approval actions show the requested placeholders. No runtime data is fabricated.
7. A project id is immutable once registered. Valid root-folder slugs are used for unconfigured projects; other roots receive a deterministic hash id. Template ids must match the registered id when installing after first registration. Duplicate configured ids are reported as configuration errors.
8. The reviewer still needs to build, run visual acceptance, and rerun backend tests in an environment without the runner restrictions/hang above. No build or live-server operation was attempted here.

## Files changed

Existing files modified:

- `.gitignore`
- `package.json`
- `package-lock.json`
- `server/index.ts`
- `src/App.tsx`
- `src/modules/project-workspace/ProjectWorkspaceShell.tsx`
- `src/shared/api.ts`
- `src/shared/types.ts`
- `src/shared/ui/LLMProviderLogo.tsx` (consumer documentation only)

Backend files created:

- `server/modules/ops/index.ts`
- `server/modules/ops/store.ts`
- `server/modules/ops/schema.ts`
- `server/modules/ops/query.service.ts`
- `server/modules/ops/config.service.ts`
- `server/modules/ops/schedule.service.ts`
- `server/modules/ops/ops.service.ts`
- `server/modules/ops/ops.routes.ts`
- `server/modules/ops/tests/isolation.test.ts`
- `server/modules/ops/tests/config.test.ts`
- `server/modules/ops/tests/routes.test.ts`
- `server/modules/ops/tests/service.test.ts`

Frontend files created:

- `src/modules/ops/index.ts`
- `src/modules/ops/OpsWorkspace.tsx`
- `src/modules/ops/ProjectTree.tsx`
- `src/modules/ops/Today.tsx`
- `src/modules/ops/Widgets.tsx`
- `src/modules/ops/ReadOnlyDetails.tsx`
- `src/modules/ops/ops.css`
- `src/modules/ops/tests/ops.test.tsx`

Documentation/config files created:

- `docs/ops/README.md`
- `docs/ops/IMPLEMENTATION.md`
- `docs/ops/examples/vasco-os/.vasco/project.yaml`
- `docs/ops/examples/vasco-os/automations/weekly-health-check.yaml`
- `docs/ops/examples/weishanlee-research/.vasco/project.yaml`

Ignored test logs and the temporary runner preload remain under `.tmp/`; they are not application files or proposed commit content.
