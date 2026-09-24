# Local development resource use

Keep physical-device mobile tooling enabled. The normal development preset runs
the public API, web UI, desktop bridge, and Metro; simulator auto-boot stays off.
Metro uses one worker through `AGLIT_METRO_MAX_WORKERS=1`. Do not use `dev:lean`
as a substitute when developing against physical devices: it disables services
that workflow needs.

## Avoid redundant work

- Interface generators compare bytes before writing. Unchanged generated files
  retain their modification times, avoiding downstream compiler and HMR work.
- `dev:interfaces` uses one recursive, debounced watcher. It runs the three
  generators serially and queues edits that arrive while generation is running.
- The legacy development launcher honors `AGLIT_DEV_WATCH_INTERFACES` and
  `AGLIT_DEV_WATCH_WORKSPACES`, matching the controls used by the tmux launcher.
- Continuous API/UI TypeScript checks require `AGLIT_DEV_WATCH_TYPECHECKS=1`;
  Vite and the Electron esbuild watcher still update runtime code. Run the
  relevant modular type check before committing.
- Public-chat bundle watching requires `AGLIT_DEV_WATCH_PUBLIC_CHAT=1` when
  actively editing that surface.
- All Vite surfaces reuse optimized dependencies. Set
  `AGLIT_VITE_FORCE_OPTIMIZE_DEPS=1` only for explicit cache recovery.

## Bundler upgrade

Desktop and web use Vite 8.1.5 with React SWC plugin 4.3.3. Their configuration
uses Rolldown/Oxc options, including production minification. Experimental
bundled development mode is not enabled. Node must satisfy Vite's supported
range (20.19+ or 22.12+); this checkout was tested with Node 26.9.0.

On September 18, 2026, a serial production build of the desktop main entry on
the development Mac produced these measurements using `/usr/bin/time -l`:

| Measurement | Vite 5.4.21 | Vite 8.1.5 compatibility configuration |
| --- | ---: | ---: |
| Elapsed seconds | 115.36 | 63.54 |
| User + system CPU seconds | 130.56 | 44.90 |
| Maximum resident bytes | 2,213,249,024 | 1,275,854,848 |

These are single runs on a shared, busy host, not steady-state CPU measurements
or a controlled statistical benchmark. The comparison used the same main entry,
4 GB Node heap limit, production mode, and isolated output directories. The
Vite 8 comparison preceded removal of deprecated compatibility options and the
switch to Oxc minification; validate the final configuration separately.
Raw logs are local to `/tmp/aglit-dev-performance/`.

The final full desktop build (all overlay entries, Oxc minification) passed in
149.18 seconds, with 55.99 CPU seconds and 1,212,284,928 maximum resident bytes.
Its scope differs from the main-entry comparison above. Both web production
builds and the three Vite configuration type checks also passed. The live Vite
servers serve their real entry modules; desktop source changes emit HMR updates
and web entry changes emit reload events on the configured HMR socket.
Metro was restored in physical-device mode and returned `packager-status:running`.
No native mobile dependency or simulator setting was changed.

The authenticated Chrome UI gate remains open: extension `executeScript` and
debugger `Runtime.enable` timed out during this run. The owned validation tab
was closed. These build/runtime checks do not establish that the production
desktop-stream regression is fixed, and no production deployment was performed.

Generator validation observed 16 output files: a second generation pass changed
none of their modification times. A real nested schema watch event also ran
generation without rewriting unchanged output.

## Runtime cleanup boundaries

Use the authenticated supervisor's `/__aglit/deploy/status` view as the source
of truth, not a stale registry file or process age. Keep active generations,
supervisors, tunnels, publishers, and generations draining live sessions.
Unmanaged harness runtimes require evidence that their work has ended before
termination. The initial audit retained the older production generation because
it reported three WebRTC sessions and required a replacement peer; it also
retained the separate harness runtimes. No generation was proven safe to remove.

Overall saturation can also come from Chrome capture/decode, WindowServer,
remote screen sharing, and concurrent builds. Keep same-device stream QA in one
owned background tab, renew its automation activity lease, then close it. Never
kill Chrome or the packaged supervisor to reduce development CPU use.

## Sustained request and viewer load

The September 18 follow-up adds load controls without disabling Metro:

- Chat history and device inventories coalesce identical in-flight reads. Failed
  reads back off from 5 seconds to a maximum of 60 seconds, resetting after a
  successful response. Successful data is not cached by the request gate, and
  scope/auth context stays part of request identity.
- Device inventory and chat-attention reads pause in hidden documents. Minimized
  dock chats already suspend their runtime; their notification snapshot remains.
- Browser viewers retain a 30-second grace for short tab/layout transitions, then
  release their own peer and ownership claim. Visible surfaces resume normally.
  Hidden persistent layout slots use the same policy. Native mobile backgrounding
  still suspends immediately; explicit automation activity leases remain supported.
  Active stream quality and shared source publishers are unchanged.
- Package `type-check` scripts use `scripts/dev/run-typecheck.js`, incremental
  TypeScript caches, and the existing low-priority finite-work queue. For desktop
  API or Electron checks use `type-check:api` or `type-check:electron`. Direct raw
  `tsc` invocations bypass this queue; use the package scripts for concurrent work.
- Local Wrangler defaults to warning-level output. Informational proxy diagnostics
  are disabled and identical upstream warnings are summarized at 30-second
  intervals when they recur. Set `AGLIT_DEV_VERBOSE_LOGS=1` before launching the
  local public API when detailed tracing is needed. Production warning behavior
  is unchanged.

A listening public API port is not proof the shared stack is usable. `listener-health.js`
probes `/health`. Several agents may attach to one owner. The owner recycles a worker
that accepts connections and never answers, after that worker is old enough to have
finished starting. The local subdomain proxy closes an upstream that goes quiet and
returns 504, so one stuck worker cannot pin the browser. Other agents must not start
a second stack or kill a listener they do not own.

Focused behavioral checks cover backoff/recovery, scoped in-flight reads, hidden
viewer suspension/resume, automation leases, and persistent-layout transitions.
The queue was observed waiting behind an existing check. UI, public API, and web
incremental type checks passed. These controls reduce avoidable work; they do not
cap Chrome, WindowServer, screen sharing, or unrelated raw compiler processes.
