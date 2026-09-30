## Development Commands

### Test Scope and Resource Safety

- Do not run a repository-wide, workspace-wide, package-wide, or otherwise full test suite by
  default. Agents must run only the smallest relevant test file(s) for the code they changed and
  expand scope only when a focused failure or an explicit user request requires it.
- On interactive managed machines, run relevant tests serially (`--runInBand` or the equivalent)
  unless the user explicitly requests parallel or load testing. Never leave watch mode, test
  workers, coverage workers, temporary servers, validation agents, or detached test applications
  running after the focused check finishes.
- Before starting a test, inspect for an existing equivalent test/dev process and reuse or wait for
  it instead of starting a competing run. After the test, verify that every process created by the
  test has exited; terminate the exact owned process tree if graceful cleanup fails.
- Builds, type checks, linting, and generated-client validation follow the same narrow-scope rule:
  select the smallest command that covers the changed surface. Full validation is reserved for an
  explicit release gate or explicit user request.
- Same-device remote-desktop validation must keep the exact viewer tab in the background and target
  it by its owned `windowId`/`tabId`; never foreground a viewer onto the same display it is
  capturing. Foreground self-view creates a recursive capture/decode loop that can saturate
  WindowServer, the browser GPU process, and the desktop publisher. Renew the viewer's explicit
  automation activity lease, allow only one self-test viewer, and close that exact tab immediately
  after the check. If a long visual soak must remain foregrounded, run the viewer from another
  physical device/runtime or a second display excluded from the capture target.

- Canonical local hosted UI: `https://console.aglit.app/`. Always use this authenticated product surface for local chat, task, and stream validation. `aglit.dev` is not an Aglit name. Local app and device endpoints come from `AGLIT_APP_ORIGIN` and `AGLIT_DEVICE_API_ORIGIN` in the env file.
- Never navigate directly to renderer or proxy implementation origins for product validation. `agile.dev` is not an Aglit hostname.
- Start dev:
  - `pnpm run dev`
  - `pnpm run dev:all`
  - `pnpm run dev:desktop-only`
- Before starting dev, check if a dev session already exists; reuse when possible.
- tmux:
  - `tmux attach -t aglit-dev`
  - `Ctrl+B` + arrows: move panes
  - `Ctrl+B z`: zoom pane
  - `Ctrl+B d`: detach


### Lean VM Dev

- In the managed macOS VM, use `pnpm run dev:lean-vm` before long local dev, mobile QA, or deploy loops to stop stale simulator/log-stream probes and booted simulators while keeping the packaged managed supervisor/tunnel running.
- The expected VM steady state is Chrome plus local Aglit dev; keep the iOS Simulator shut down except while actively validating mobile.
- Never stop, kill, or restart Chrome from lean-VM/dev tooling. Preserve the existing Chrome process, authenticated profiles, tabs, and extension state. Use `pnpm run dev:lean-vm -- --stop-screen-sharing` when CUA/screenshots are enough and VNC is not needed.
- Do not stop packaged `/Applications/Aglit AI.app` on managed remote devices unless you are deliberately debugging packaged startup; the managed supervisor keeps the remote tunnel alive while local dev runs.

## HMR Notes

- HMR supported:
  - Desktop API (`packages/desktop-app/api/src/*`)
  - Action tools (`packages/*-tools/src/tools/*`)
  - Desktop UI (`packages/desktop-app/src/*`)
- Restart required:
  - Electron main (`packages/desktop-app/electron/*`)
  - Electron preload (`packages/desktop-app/electron/preload*.ts`)


## Modular Type Checks

Run the smallest check covering your changes:

- Desktop API:
  - `pnpm --filter @aglit-ai/desktop-app exec tsc -p api/tsconfig.json --noEmit --incremental`
- Desktop UI:
  - `pnpm --filter @aglit-ai/desktop-app exec tsc -p tsconfig.json --noEmit --incremental`
- Electron main/preload:
  - `pnpm --filter @aglit-ai/desktop-app exec tsc -p tsconfig.electron.json --noEmit --incremental`
- Shared types:
  - `pnpm --filter @aglit-ai/types run build`
- Web app:
  - `pnpm --filter @aglit-ai/web-app run type-check`


## Testing

- For user-facing fixes, prioritize real end-to-end validation over unit tests. Do not spend time writing or expanding unit tests unless the user explicitly requests them or a narrowly targeted regression test is essential to prevent a high-risk recurrence. Never delay real local/prod UI and physical-device validation to add unit coverage.
- Do not add unit tests that merely assert that source code, prompts, configuration, documentation, or other static text contains specific strings, restates the implementation, or matches a snapshot without exercising behavior. A test must validate an observable contract, transformation, state transition, failure mode, or previously reproduced regression. For text-only prompt/configuration edits without a meaningful behavioral harness, use targeted inspection, syntax/type checks, or real runtime validation instead of manufacturing a content-presence test.
- Use deterministic assertions on tool metadata fields (`displayName`, `actionLabel`, `appIcon`, `toolReason`) when testing presentation behavior.
- For web tools in production-mode validation, always verify action support with `get_schema` first.
