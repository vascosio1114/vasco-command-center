# Vasco Command Center fork notes

Upstream base commit: `64d2c973ebef9f7061b2d9ff6ab96f04e6f02ac6`
Upstream: https://github.com/siteboon/claudecodeui
Fork: https://github.com/vascosio1114/vasco-command-center

## Phase 1: personal skin

Reference: `~/vasco-os/design/command-center-v1.html` (read-only).
Scope: visual theme, typography, Vasco OS branding, and Projects / Chats hierarchy.
The reference's agent controls, quotas, weekly overview and quick commands are outside this phase.
Existing project/session state, routes, providers, APIs and actions are retained.

All upstream licenses, copyright notices and AGPL attribution are retained, including
the sidebar's original repository/community links, GitHub badge, and Settings > About.
Authentication, authorization, permissions and security code are outside the change.

## Added fork-owned files

- `src/modules/command-center/index.ts`: public entry and stylesheet registration.
- `src/modules/command-center/CommandCenterBrand.tsx`: presentational Vasco OS wordmark.
- `src/modules/command-center/theme.css`: mockup palette, font stacks, semantic theme
  mapping, and workspace/sidebar styling. Uses the existing `.dark` theme switch.
- `FORK_NOTES.md`: upstream base, integration points and verification record.

## Modified upstream files

| File | Reason / merge guidance |
| --- | --- |
| `src/main.tsx` | Load the fork theme after upstream CSS. Keep this import after `index.css`. |
| `src/modules/project-workspace/ProjectWorkspaceShell.tsx` | Add `vasco-workspace` style scope. |
| `src/modules/project-workspace/WorkspaceHeader.tsx` | Add `vasco-workspace-header` style hook. |
| `src/modules/sidebar/SidebarHeader.tsx` | Render fork wordmark in both existing header layouts; retain all actions and links. |
| `src/modules/sidebar/SidebarContent.tsx` | Add sidebar scope and Projects / Chats heading around the existing project tree. |
| `src/modules/sidebar/SidebarProjectItem.tsx` | Add row style hook, selected-state attribute and expose existing expanded state with `aria-expanded`. |
| `src/modules/sidebar/SidebarProjectSessions.tsx` | Add chat-list style hook; retain all session actions and pagination. |
| `src/modules/sidebar/SidebarSessionItem.tsx` | Add chat-row style hook and selected-state attributes, retaining original navigation. |

No changes to `server/`, auth modules, permission controls, dependencies, licenses,
copyright notices, Settings > About, or the original sidebar footer.
The terminal retains its upstream ANSI palette and runtime behavior.

## Verification

Validated locally on 2026-12-03:

- `npm ci --no-audit --no-fund`: installed the existing lockfile; dependencies unchanged.
- `npm run build`: passed for frontend and backend. Final CSS was rebuilt with
  `npm run build:client` after visual corrections. Existing chunk-size / Browserslist
  notices remain; no dependency upgrades were included.
- `npm run test:client`: 174 files, 1,307 tests passed.
- Final sidebar regression run: 15 files, 131 tests passed.
- `npm run typecheck`: passed, including a final run after JSX integration changes.
- `npm run lint`: exit 0; upstream warnings remain, including a pre-existing
  class-order warning on the unchanged wrapper in `SidebarProjectItem.tsx`.
- Playwright against the built frontend: light/dark palette and font computed styles,
  saved theme after reload, desktop project/chat hierarchy, 390px mobile layout
  without document overflow, mobile drawer, and Codex history after session switching.
- Codex: exactly one message, `Reply only OK.`, received `OK`; verified again after
  reload and switching sessions. Cursor: exactly one identical message attempted;
  runtime refused with authentication required, despite the setup card reporting
  connected. No retries or login changes. Claude reported not authenticated;
  OpenCode not configured, so neither received a paid chat message.
- Files: opened, edited and saved `skin-smoke.txt` through the UI; checked saved
  contents on disk. Only the disposable `/tmp/vasco-skin-*` workspace was edited.
- Shell: UI WebSocket/PTY rendered the CLI trust prompt; selected its existing
  default “No, exit”, without trusting the folder or changing permission settings.
  Separately used the existing authenticated plain-shell WebSocket protocol to run
  `pwd` and a short output marker in the same temporary workspace; output matched
  and the process exited with code 0. No shell implementation changes.
- Confirmed the desktop upstream Open Source link points to the original repository;
  mobile retains upstream's footer visibility and original Settings/About links.
  License, About, footer, auth and backend source files are unchanged.

The original create-project flow rejects `/tmp` as a system directory. To meet the
requested file-test boundary without changing that protection, a project fixture
was inserted only in the disposable test database. The normal create-project
workflow is therefore not claimed as passing for `/tmp`.

Test services used `HOST=127.0.0.1`, an isolated `DATABASE_PATH` under `/tmp`, and
ports 3107 (backend) / 5187 (Vite). Socket listeners were checked explicitly.
Vite needed an interactive terminal to stay running; its upstream localhost proxy
was avoided by testing the backend's served production build directly.
The existing provider discovery reads local session metadata; no other project
was selected for editing or command execution.

Cleanup completed: both test server listeners stopped, the dedicated browser session
closed, and the disposable `/tmp` workspace/database directory removed. Browser
scratch artifacts were removed from the repository. Three sanitized review
screenshots were retained outside the repository in `/tmp/vasco-command-center-review/`.

Publication target: `origin/feat/vasco-command-center-skin` only. No merge into
`main`, upstream push, deployment, or release is part of this phase.


## Phase 2: reference layout and real service status

Phase 2 starts from fork commit `610366d35326f9523282823c0956366134d44410`;
the upstream base at the beginning of this file remains unchanged.
The user accepted phase 1 and reported a successful real Claude chat test.

### Layout and attribution

The personal sidebar now has a new-chat action, Projects / Chats navigation,
folder/chevron project rows and indented chats. Existing session operations,
project favorites, search modes and pagination remain available. GitHub Star,
Report Issue and Join Community entries were removed as requested, including
from the collapsed rail. The original repository Open Source link remains
available in desktop/mobile layouts, and Settings > About is unchanged.
All upstream licenses and copyright notices remain untouched.

The four workspace tabs retain their navigation and keyboard behavior, with
quieter borders and no raised pill bar. The chat column is capped at 700px,
with reference spacing, serif assistant prose, a single user bubble and a
rounded composer. Attachments, code blocks, model/permission menus and sending
behavior remain upstream-owned.

A collapsible status panel docks at 350px on wide layouts and uses a native
modal drawer on narrower screens. It shows only the existing Claude/Codex
provider auth-status API results plus an optional health check. API failures
are labelled unknown, never assumed to be logged in. Login status does not
promise that a model request will succeed. Closing the panel or hiding the
page stops polling. It does not log in, change credentials or send chats.

### Optional GX10 configuration

Set `VASCO_GX10_HEALTH_URL` in the server environment or an untracked local
`.env` file, then restart the server. No default/private hostname is shipped
in source, browser bundles or this document. Unset/empty configuration hides
GX10 entirely. The value must be an HTTP(S) URL with a `/health` path and no
username, password, query string or fragment. Invalid configuration makes
no outbound request and reports an unknown state without echoing the URL.

`GET /api/system/command-center/gx10-health` is mounted under the existing
protected system router. No auth/security middleware, login flow or provider
permission code was modified. The health request sends only an Accept header,
omits credentials, rejects redirects and times out after five seconds. It does
not read any GX10 API-key setting, forward the caller's bearer token, parse the
upstream body, or relay upstream headers, URLs or error messages.

A single shared cache/in-flight request serves all clients of this server
process. A new outbound check is allowed only after 30 seconds; failures use
the same cooldown, starting after completion. Repeated API calls therefore
return a cached result rather than repeatedly calling the health service.
This is an in-memory single-server-instance limit, not a distributed quota.

### Fork-owned additions

- `server/modules/command-center/`: health service, thin router, public barrel
  and focused timeout/credential/rate-limit tests.
- `src/modules/command-center/CommandCenterStatusPanel.tsx`: dock/drawer and
  real status display.
- `src/modules/command-center/hooks/useCommandCenterStatus.ts`: read-only API
  polling and visibility/unmount cleanup.
- `src/modules/command-center/CommandCenterSidebarActions.tsx` and
  `CommandCenterProjectIcon.tsx`: personal sidebar presentation.
- `src/modules/command-center/tests/`: status semantics, hidden/closed polling,
  and panel keyboard-focus regression coverage.
- Existing `command-center/index.ts` and `theme.css` extend the phase 1 skin.

### Additional upstream integration points

| File | Phase 2 reason / merge guidance |
| --- | --- |
| `.env.example` | Document the optional environment variable without any actual address or key. |
| `server/modules/system/system.module.ts` | Attach the fork router beneath the existing protected system router; preserve the update route and middleware unchanged. |
| `src/shared/api.ts` | Centralize the new same-origin health endpoint. |
| `src/shared/types.ts` | Document the sanitized health transport type shared by the status UI. |
| `src/modules/project-workspace/ProjectWorkspaceShell.tsx` | Mount the status panel alongside the existing main region and quick settings. |
| `src/modules/project-workspace/WorkspaceTabs.tsx` | Add a style hook; preserve tab definitions, plugin tabs and keyboard handling. |
| `src/modules/sidebar/SidebarHeader.tsx` | Remove the Star badge and mount the personal new-chat action in both header layouts. |
| `src/modules/sidebar/SidebarContent.tsx` | Bind new chat to the existing selected-project session action, falling back to project creation when none is selected. |
| `src/modules/sidebar/SidebarModeTabs.tsx` | Accept an optional Chats label; preserve default translations for existing consumers/tests and all search modes. |
| `src/modules/sidebar/SidebarProjectItem.tsx` | Display folder/chevron icons and move the existing favorite action to the row actions. |
| `src/modules/sidebar/SidebarFooter.tsx` | Remove community/issue entries; retain Settings/update banners and make upstream attribution visible on mobile. |
| `src/modules/sidebar/SidebarCollapsed.tsx` | Remove community/issue icons and retain Settings/update controls plus an Open Source link. |

No changes to `server/index.ts`, auth/provider-auth source, permission controls,
Settings > About, dependency manifests/lockfile, or licenses.

### Phase 2 verification

Verified on 2026-12-03:

- Full frontend suite: 176 files, 1,312 tests passed. Final focused status/panel
  tests also passed after the focus-return adjustment.
- Health plus original system regression tests: 10 passed, including the real
  abort-signal deadline behavior, concurrent deduplication, success/failure
  cooldown, absence of credentials, invalid URL rejection and response sanitization.
- Full build passed in the isolated copy; final frontend rebuilt after visual
  fixes. Typecheck and lint passed; existing unrelated warnings remain.
- Real app endpoint without authentication returned 401; the authenticated endpoint
  returned `configured: false` without a URL or key when the variable was unset.
- Browser checked 700px reading width, serif prose, light/dark themes, one-bubble
  user messages, retained attribution, and no community/issue links.
- Desktop panel close/reopen passed. The visible reopen button receives focus
  after closing. Health resource count stayed at 5 before/after more than one
  closed-panel polling interval, showing no additional requests while closed.
- 390px layout had no document overflow. Native status drawer measured 350px,
  hid unconfigured GX10, and closed with Escape. Files, Source Control and Chat
  tabs switched correctly; Shell behavior is unchanged and covered by the
  existing passing suite. No provider-backed shell or chat was launched.
- The actual status API in the isolated run reported Codex signed in and an
  error checking Claude; the UI displayed those results without substituting
  successful chat connectivity for the API's login status.

Tests used a separate application copy and throwaway database/workspace under
`/tmp`, bound to `127.0.0.1:3117`.
The user's existing phase 1 process on port 3001 and its build are not replaced.
Only labelled local transcript fixtures are used to inspect chat typography;
no Claude, Codex or other provider message is sent during phase 2 verification.

Cleanup completed: the isolated browser and port 3117 service stopped, and the
entire disposable application/database/workspace directory was removed. Four
sanitized screenshots are retained outside the repository under
`/tmp/vasco-command-center-layout-review/`. The existing phase 1 process on
`127.0.0.1:3001` was confirmed still running and left intact.

Publication target: `origin/feat/vasco-command-center-layout` only; no main merge,
upstream push, deployment or release.


## Claude native login-status correction

The original provider checker inspects environment/settings credentials and
`~/.claude/.credentials.json`; it does not query macOS Keychain. The local
credentials file is absent on this Mac. A direct native metadata check reported
`loggedIn: true`, method `claude.ai`, with the expected configuration directory.
The same check inside the restricted execution sandbox reported differently;
validation therefore uses the normal local server execution context.

No auth/provider implementation or credential store was modified. The new
`server/modules/command-center/claude-status.service.ts` invokes the trusted
server-configured `CLAUDE_CLI_PATH` (or `claude` from PATH) using fixed arguments
`auth status --json`, `shell: false`, ignored stdin/stderr, and a temporary working
directory. The CLI itself manages credential access; our code does not open or
export Keychain contents or credential files. No AI message is sent.

Only a consistent exit code plus boolean `loggedIn` result is accepted. The response
contains a state, a whitelisted method, a generic failure category and check time.
Raw stdout/stderr, email, account identifiers, paths and unknown fields are never
logged or returned. Output is capped at 16 KiB. Malformed/failed checks show unknown.

A shared single-flight promise allows only one process at a time across all clients.
The lock remains held until process close, including after cancellation. A monotonic
30-second cooldown starts after completion and includes failures. At five seconds,
the process group is killed on macOS/Linux (direct process on Windows); this covers
native helpers too. No subsequent check starts while the old process is closing.

Fork-owned additions:
- `server/modules/command-center/claude-status.service.ts`
- `server/modules/command-center/tests/claude-status.service.test.ts`

Fork-owned updates: command-center router, status hook, status panel caption and
associated frontend tests. Additional upstream integration: `src/shared/api.ts`
registers `/api/system/command-center/claude-status`. It inherits existing system
route authentication. The original provider auth-status endpoint remains unchanged.

Verification: 1,312 frontend tests passed; 10 command-center backend tests passed,
including fixed argv/no-shell execution, output sanitization, concurrent callers,
30-second caching, malformed output, oversized output, and timeout/real-child
termination. Typecheck and lint passed. Native Mac service smoke check returned
`signed-in`, method `claude.ai`, and two concurrent callers shared the result.
Full build passed. In an isolated application account on this Mac (same built
app and real native Claude configuration), the panel visibly showed Claude
“已登入” / `signed-in`. Eight concurrent HTTP calls shared one check timestamp
and returned only the four permitted fields. Screenshot retained outside the
repository: `/tmp/vasco-claude-native-signed-in.png`.

The existing browser-access host was unavailable, so no real application password
was read. The throwaway app account/database and browser session were removed
after verification; real sessions, settings and credentials were preserved.
Port 3119 was stopped, and the regular port 3001 service uses the new build with
the same loopback binding, configuration directory and operator-provided GX10
environment setting. Refresh an already-open page to load the new frontend.
## Phase 3: usage and scheduled tasks

Follow-up: synthetic Codex fixtures cover repeated totals, increasing totals,
mid-session resets and per-file dedupe isolation. The floating status toggle is
hidden while the wide docked panel is open; desktop focus return and mobile
close-button/Escape reopening are covered by regression tests. Typecheck and lint
passed (existing unrelated lint warnings); command-center tests passed: 22 backend
tests via the compiled Node runner and 11 client tests with the native config
loader. The exact requested tsx/Vitest commands still hit the environment
limitations documented below.
Full client verification also passed: 177 files / 1,318 tests using the documented
Node option and native config loader. Client and server build stages passed with
the existing build warnings; `git diff --check` passed.

Added accessible service/usage/schedules tabs with fetches limited to the visible
tab. Usage returns local Claude/Codex aggregates only, with a one-minute cache;
GX10 counters are cumulative since startup and use a separate shared 30-second
cache. Gemini/Grok show no data. Subscription limits are not inferred.
Schedules read `~/vasco-os/schedules.md` (or `VASCO_OS_DIR`) and report metadata
only, with traversal/junction checks and the existing safe YAML parser.

Added files:
- `server/modules/command-center/{usage,metrics,schedules}.service.ts`
- `server/modules/command-center/tests/{usage.service,metrics.service,schedules.service,command-center.routes}.test.ts`
- `src/modules/command-center/{UsageTab,SchedulesTab}.tsx`
- `src/modules/command-center/hooks/useCommandCenterData.ts`
- `src/modules/command-center/tests/data-tabs.test.tsx`

Modified files:
- `server/modules/command-center/command-center.routes.ts`: GET-only endpoints in the existing authenticated router.
- `server/modules/command-center/health.service.ts` and `server/shared/{utils,index}.ts`: reuse unchanged endpoint validation and expose the existing safe front-matter reader.
- `src/modules/command-center/{CommandCenterStatusPanel.tsx,theme.css}`: keyboard tabs and narrow-panel lists.
- `src/shared/{api,types}.ts`: endpoints and sanitized transport types.
- `FORK_NOTES.md`: this verification record.

Verification on 2026-12-04:
- Typecheck passed; lint passed with existing unrelated warnings and none in the command-center files.
- Backend command-center suite: 18 tests passed using the compiled Node tests.
- Focused client suite: 9 tests passed; full client suite: 177 files / 1,316 tests passed.
- Client and server builds passed; existing CSS, Browserslist and large-chunk warnings remain.
- `git diff --check` passed. Fixtures are synthetic; local logs were inspected read-only for field structure only.

Environment deviations: the default Vite config bundler cannot scan a parent
directory in the Windows sandbox, so tests/client build used `--configLoader native`.
The full client suite also needed process-local `NODE_OPTIONS=--no-experimental-webstorage`
for Node 26/jsdom compatibility. The `tsx` runner hit `uv_os_get_passwd` ENOMEM;
backend tests therefore ran with `node --test` against the normal server build.
The combined build command was verified as its client and server stages separately.
No dependencies, auth/security/permission implementation, AGPL notices or Open
Source links changed. No commit, push or merge; the backup folder was untouched.
