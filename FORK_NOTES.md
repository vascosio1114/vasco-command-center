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
