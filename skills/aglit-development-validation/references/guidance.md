Repository policy: automated test files, runners and formatting tooling are removed. Do not recreate them. Older test references in runbooks are historical; use focused syntax/compilation and authenticated product checks instead. Commit hooks do not run formatters, tests or automatic typechecks.

## Development Commands

### Browser availability and evidence

Browser diagnostics report the authenticated native connection and failure cause without launching Chrome, reinstalling a host, or retrying a failed status request. A running process, historical crash dialog, or extension version is not current browser-operation proof. A native disconnect after tab cleanup can leave Chrome running with no usable extension-bearing window.

When background actions report `no_safe_background_window`, preserve profiles, user tabs and focus. Inspect the scoped desktop target and recover through supported setup only with authorization for the required foreground action. Retry the original operation and inspect `get_state` plus a fresh screenshot. Attach that original result image or recording to the matching todo; label diagnostic captures as blocker evidence and leave visual acceptance unfinished. Do not claim every agent or device is repaired based on one successful attachment or local code tests.

If opening Chrome returns a Problem Reporter or crash dialog instead of a browser window, inspect its latest screenshot and accessibility controls (using the desktop tools). Handle the observed reopen or dismiss control through the canonical desktop tool on that exact dialog when authorized; do not repeatedly open Chrome or infer recovery from an app-open receipt. Verify a real Chrome window and extension response afterward. Record any user intervention explicitly: in AGLI-2666, the user dismissed the error dialog before browser calls resumed, so the successful call was not an autonomous recovery.

### Test Scope and Resource Safety

- Chrome bootstrap must stop before spawning a process whenever Chrome is already running, including when a destination URL is supplied. Reuse the verified extension connection or report unavailable; a URL is not permission to create a replacement process/window. Test the real bootstrap method with a spawn spy, rather than only its argument builder. In AGLI-2666, retired October 3 reports showed Node-parented Chrome startup aborts inside macOS application registration; no October 4/5 report tied those incidents to the user's dismissed dialog. Preserve that distinction when diagnosing crash evidence.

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
- Local `/chats` and `/chats/:id` HTML navigation goes through the Public API worker's authenticated `/remote-access` shell, which injects remote runtime configuration and serves desktop Vite. JSON requests, writes and event streams stay on the desktop API. Forwarding chat documents through web Vite can return a built remote-access bundle; a healthy listener or current checkout alone does not prove the browser loaded that source. Inspect the owned page's script URLs when diagnosing stale local UI. The local host proxy loads its routing at process start; after a routing change, gracefully reload its verified owner through the existing supervisor. Preserve production and model-proxy services.
- Start dev:
  - `pnpm run dev`
  - `pnpm run dev:all`
  - `pnpm run dev:desktop-only`
- Before starting dev, check if a dev session already exists; reuse when possible.
- Local Wrangler configs must isolate local KV and omit only the production publication-freshness build command. Otherwise an unrelated merge to master can make Wrangler's watched rebuild exit and leave the proxy returning connection refused. Use the generated local config resolver; preserve canonical production configs and the publication guard for remote-KV modes. Check the actual Worker response after supervisor recovery, then retry the original product operation once. A healthy proxy alone does not prove its Worker is listening.
- Vite worktrees: run the config from the intended checkout. Desktop, app and web configs explicitly select their own package root/environment directory and keep writable optimizer caches in that package's `.cache/vite/<surface>` outside `node_modules`. Set `AGLIT_LOCAL_DESKTOP_VITE_PORT`, `AGLIT_LOCAL_APP_VITE_PORT` and `AGLIT_LOCAL_WEB_VITE_PORT` for separate renderer ports; their existing `VITE_*_PORT` aliases remain supported. Canonical `AGLIT_LOCAL_*` values take precedence and invalid ports fail before startup. Keep the proxy's matching ports and API origins aligned with the same checkout. Strict ports reject collisions instead of silently moving another worktree's renderer. The canonical local host has one serving owner; coordinate its source switch rather than launching competing stacks or taking over another owner's listeners.
- Route `.cache/vite/<surface>/deps/` to its matching Vite server and namespace desktop imports under `/remote-access`; moving cache directories without updating the proxy produces React-module 404s. React and React DOM must resolve to one canonical installed dependency identity per surface; symlinked worktree dependencies can otherwise cause invalid-hook failures. Verify actual config loading with the serving checkout's installed dependencies and inspect real browser module responses. Isolated optimizer caches add disk usage per active worktree; measure the exact cache directories and retire them with their worktree instead of copying dependency trees.
- tmux:
  - `tmux attach -t aglit-dev`
  - `Ctrl+B` + arrows: move panes
  - `Ctrl+B z`: zoom pane
  - `Ctrl+B d`: detach

### Lean VM Dev

- Prefer performance diagnosis and remediation inside the VM. When an authorized task needs physical-host access, use the device's verified registered host for guest address discovery, connectivity recovery or performance diagnosis without requiring a separate host-specific request or emergency. Preserve active host/guest work, identity and original assignment. Changes to VM allocations, host processes or launch settings must be necessary for the authorized task; host access alone does not authorize destructive cleanup, new access grants or an unrequested deployment.

- Include the repository's `.watchmanconfig` in sparse task checkouts. Watches with no commands for one hour become eligible for Watchman's idle reaping; subscriptions and triggers preserve their watches. Existing watched roots keep their loaded configuration until their watch is recreated, so a merged configuration change alone does not update a live watcher. If an unused Watchman server is consuming memory, inspect its subscriptions, triggers and client connections before supported shutdown; preserve active consumers and do not use blanket `watch-del-all` cleanup.

- Continuous iPhone syslog collection is off by default. Start `idevicesyslog` only for a specific active debugging need, with a bounded duration and cleanup of the exact owned process on timeout, interruption, and completion. Do not detach collectors or leave them behind after QA.
- Lean dev preflight stops current-user orphaned `idevicesyslog` processes; it preserves collectors whose parent is still alive. When physical-host cleanup is needed for the authorized task, run `node scripts/dev/stop-orphaned-iphone-logs.js` on the verified registered host (`--dry-run` previews the targets). VM cleanup cannot reclaim host processes, and the full VM preflight should not be run on the physical host just to stop collectors.

- Create task checkouts with `python3 scripts/dev/create-task-worktree.py <path> --branch <branch> --base <reviewed-ref> --include <needed-path>`. The versioned profile applies sparse rules before checkout and verifies that excluded proof/media and generated files are absent. Avoid broad `docs`/`packages` selections when a source/test leaf is enough. Archived media requires explicit `--with-proof-media`.
- Put durable task worktrees outside OS temporary directories, for example `~/Projects/aglit-task-worktrees/<task>`. The macOS temporary-file cleaner was observed scanning old checkout files under `/private/tmp`; Git registration does not exclude them from that cleaner. Preserve existing active worktrees rather than moving or deleting them during performance cleanup.
- Start dependency-free and install only the required package closure when a focused check needs it. Never copy or share writable `node_modules` across checkouts. Sparse checkout does not limit untracked dependency installs; inspect their scope and headroom separately.

- In the managed macOS VM, use `pnpm run dev:lean-vm` before long local dev, mobile QA, or deploy loops to stop stale simulator/log-stream probes and booted simulators while keeping the packaged managed supervisor/tunnel running.
- The expected VM steady state is Chrome plus local Aglit dev. Keep iOS Simulator shut down; mobile QA uses the attached physical phone through its registered host bridge.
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

## Validation

Use the smallest relevant syntax or compilation check, and targeted authenticated product or physical-device checks for native input, capture, tunnel routing, signing/TCC or runtime continuity. Report exactly what was verified. Do not add test files or test runners. For visual changes, inspect the affected rendered surface when available; record unavailable product access without launching unrelated journeys.

## Explicit build and deployment requests

Do not run builds, packaging, signing or deployment operations unless Allen explicitly asks for them in the current conversation. Implementation or feature verification requests do not imply build/deploy permission. The resource queue, a previous release, or an available build machine does not authorize the next job.

As a location hint only, Allen generally performs requested builds and deployment orchestration on his MacBook Air (`/Users/allen/Projects/monorepo`). This is not a standing assignment to agents or permission to start a job. Confirm the requested target from the conversation, preserve original employee physical-host assignments, and retain their implementation and feature-verification responsibilities. Preserve existing live jobs and dirty work; do not migrate or terminate them based on this hint.

## Build resource limits

Finite build/check work uses the shared low-resource queue with CPU-based concurrency. Available memory and kernel pressure do not reject new jobs or impose a pre-start memory wait. Deploys retain their shared heavy-work lease, startup cleanup, lower scheduling priority and build worker caps. The low-resource runner lowers priority without suspending process groups.

Swap occupancy alone is historical and does not establish active thrashing: compare swap-in/out counters over a bounded interval and inspect current memory pressure. Do not purge swap, restart Chrome or kill serving processes to lower a number.

Prebuilds default to serial on hosts with at most 16 GiB RAM; `AGLIT_SERIAL_PREBUILD=0` is an explicit opt-out. Prebuild generates interfaces but the main build compiles the API once afterward. Dependency/build caches are preserved; use `AGLIT_CLEAN_BUILD_CACHE=1` only for an identified cache problem. Prefer the smallest component build, including the supervisor-only build when appropriate.

Desktop prebuild, shared-dependency builds and standard API/UI/Electron build commands enter the shared queue automatically. Nested commands inherit the existing lease. Raw targets are implementation details for an already-governed release owner; running raw targets directly bypasses the queue.

Prebuild does not automatically rerun the entire dependency/helper matrix after SIGKILL/137. Record the failed component, inspect pressure and rerun that component deliberately rather than repeating successful compilation.
## Supervisor builds

For runtime-supervisor or runtime-generation-supervisor changes, use `pnpm --dir packages/desktop-app run build:control-plane` after the normal dependency/shared-contract bootstrap. This compiles only the two supervisor entrypoints and preserves main, preload, UI, publisher assets and API outputs. It does not run the full Electron typecheck, native helper rebuild, UI build or packaging pipeline. Use an isolated `AGLIT_ELECTRON_DIST_DIR` when comparing artifacts.

This is a compilation boundary, not a fully independent remote-access service: the supervisor still uses Electron capture and shared API code. Changes to those broader dependencies require the corresponding build. Signed releases and rollout verification still use the authorized release path. Do not substitute these two files into a running signed application.

Nx API and Electron outputs are scoped separately so restoring API build artifacts cannot restore an old desktop main bundle. The supervisor-only target is uncached until its transitive inputs have a complete independent dependency manifest.
