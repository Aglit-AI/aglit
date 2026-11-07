# Local desktop SDK execution

Select an available, currently registered local Dev device using
[development environment identity](../../../docs/agent-guidance/development-environment.md#selecting-a-development-path).
Lucas is retired; old Lucas URLs, IDs and QA records are not test assignments.
Reuse the existing suitable Dev profile and verify its actual identity and source
before tool execution. Do not create additional profiles to match historical names.

- For local desktop tool execution, seeding, and smoke checks, use the typed SDK over localhost HTTP. The stable supervisor endpoint is preferred; use the token from `<userData>/ipc/sdk-ipc.json` only as the localhost HTTP authorization credential, not as a reason to select IPC transport.
- In desktop dev, `/agents/:employeeId/tools/execute` is localhost-HTTP-first. IPC is a compatibility fallback only when explicitly requested with `AGLIT_SDK_TRANSPORT=ipc`; do not silently fall back to IPC after an HTTP failure.
- An ended provider stream does not prove the native job is terminal. A bounded inspection can cancel its stream, and an error response can precede background recovery. Preserve that result and freshly observe the exact original session's job state before stopping its VM or replacing its app. Unknown/active work retains custody; do not infer completion from a timer or a released registry file alone.

## Missing Dev tray and unanswered WebRTC offers

A listening SDK API does not establish Electron startup completion. In the
November 3, 2026 local-dev incident, startup stopped at
`createWindow_skipped` (`managed-runtime-headless`), awaiting
`ensureRemoteDesktopHostWindow` before `initializeStatusTray_start`. The hidden
renderer readiness probe waited indefinitely for `hostEligible` and
`pendingPollScheduled`. Viewers authenticated and loaded chats, but host sessions
had `hasAnswer: false`. This explains the missing tray and connection timeout;
the original renderer boot failure's trigger was not captured. Do not label this
a compilation failure solely from these symptoms.

- Identify the original development profile, listener and selected compiled
  entry in `source-app/package.json`; current Electron source edits do not prove
  that generation includes them. Distinguish renderer Vite HMR from compiled main.
- Inspect that profile's `logs/startup-profile.jsonl` for the last milestone and
  use authenticated local `GET /chats/remote-desktop/webrtc/host` for answer
  progress. Its API `ready: true` alone does not prove renderer readiness. Keep
  SDK credentials in memory and out of logs.
- Check active work through the bounded `GET /chats/active` SSE snapshot and
  coordinate executing tasks before recovery. During authorized repair, gracefully
  restart the exact original dev runtime through its existing launcher/service,
  preserving profile, identity and selected generation. Inspect whether its
  supervisor already restarted it before launching anything else. Viewers may
  reconnect; unknown or active provider work must retain custody.
- Verify tray startup completes, host answers appear, and the stable Console
  route displays live video with nonzero dimensions and advancing playback time.
  Rebuild only when evidence identifies a compilation or generation mismatch.

The observed recovery reused the same compiled generation: tray initialization
finished in about four seconds and Console video advanced at 1920×1080. A restart
recovered this incident; it did not prove a permanent fix for the unbounded wait.

## Source agent behavioral validation

A setup-terminal error about an unconfigured team does not prove the source
profile cannot run its existing default agent. Use authenticated `/chats/init`
and `/chats/send` with an existing authorized agent and the selected model.
Inspect the persisted assistant reply and terminal provider outcome; a send
receipt or model-discovery response is insufficient. Never invent team records,
credentials or authorization metadata to make the check pass.

For local model bridges, qualify a complete namespaced tool round trip through
Codex app-server: definitions, tool choice, historical calls, streamed call names,
call IDs and arguments must survive translation. Reject unsupported tool kinds
instead of silently dropping them. A completed reasoning item without a final
assistant answer is not a successful reply. Record requested and effective
thinking controls explicitly; summary formatting must not be mistaken for a
reasoning-effort selection. Measure native device memory and swap alongside
model allocation, without adding overlapping RSS and MLX counters.

MLX-VLM's `--model` option eagerly preloads weights. For a private SDK setup that
needs only catalog discovery, omit preload and verify that weights remain
unloaded, then exercise the first real inference. Record prefill chunk size and
measure memory with the actual UI/browser running; a standalone model peak does
not establish whole-device fit.

Compare compact tool names with readable names on the same frozen task snapshots
before adopting a compressed vocabulary. Fewer characters may use the same token
count while reducing action accuracy. Keep raw model commands, and limit any
vocabulary translation to action names; preserve arguments and observations.
Use `JSON.stringify` for machine-readable `nodeRepl.write` results; object display
can be JavaScript inspection text rather than JSON. Preserve actual executor
errors in subsequent observations, and never infer that a failed call had no
side effects or automatically replay a possibly dispatched action.

Qualify the actual MCP child too. An API can boot while an external development
output cannot resolve its runtime dependencies, and a model-only response can
succeed while native browser assets are absent. Keep outputs under Pipeline,
reuse the existing repository dependencies and canonical signed public native
asset bootstrap, and verify one real browser action plus its original capture.
Preserve native credentials, permissions and existing browser profiles.
For an isolated source profile, explicitly select its already-qualified public
plugin source with `AGLIT_CODEX_NATIVE_PLUGIN_SOURCE` (benchmark launcher:
`--native-plugin-source`). Existing session links do not select that source on
restart. Reuse those public assets; never copy an account or authentication store.

- For an existing physical-host Computer Use development profile, keep backend
  watching active with `node scripts/dev/watch-computer-use.cjs --root "<existing Aglit Computer Use root>"`.
  The watcher uses the canonical source checkout, preserves the existing receipt,
  profile and identity, compiles an immutable candidate before normal shutdown,
  waits while the runtime reports executing work, and relaunches through the
  original source launcher. Vite continues to own renderer Fast Refresh. The
  lower-level `run-computer-use.cjs` launcher is one-shot and does not watch files.
  Do not mistake it or a listening API for an active backend watcher. Verify a
  source-change event, replacement PID and the changed behavior on the live API.

- Computer Use source CLI checks need the matching native source process. An installed app's private SDK socket still targets its installed JavaScript; an API-only fixture has no Electron account capability registry. Use `scripts/dev/run-computer-use.cjs` with a private isolated development root and distinct ports, and use the printed development environment for the source CLI. Sign in normally in that profile; never copy installed OAuth or device identity. Keep production receipt validation, login items and update ownership separate. Native composition changes require only the owned JavaScript rebuild/source restart, preserving the profile. Report `nativeComputerUseHelperAvailable: false` honestly; model transport does not prove native computer control.

- A source native main bundle alone is not a provider runtime. The same selected generation must contain the pinned `runtime/node` plus both MCP stdio entry and bundle. Reuse `prepare-dev-runtime-emulation.js` and its workspace/provider package closure, then pass its runtime root and resources through the normal launcher environment. Check `PathManager` resolution and the actual Node/Codex `--version` before retrying a chat. Include `@aglit-ai/runtime-api` in that closure for worker modules; a working bundled API does not prove a plain SQLite worker can resolve them.

## Isolated Desktop API checks

`dev:api` selects `api/tsconfig.dev.json`, resolving changed crypto and generated
runtime contracts from source. A green source fixture does not prove the dev entry
can load compiled dependencies. Exercise actual startup before adding another peer;
repair a missing source export or malformed generated contract at its owner instead
of copying a production profile or trusting stale `dist` files. Isolated standalone
operator profile names must contain `(Dev)`; a healthy listener under another name
does not establish local operator authorization.

`dev:api` runs `applyDevUserDataIsolation`, which replaces raw
`AGLIT_USER_DATA_PATH`, `SERVER_PORT`, and related listener overrides. Select a
new profile with `AGLIT_DEV_USER_DATA_PATH` and ports with
`AGLIT_DEV_SERVER_PORT`, `AGLIT_DEV_REMOTE_ACCESS_SERVER_PORT`,
`AGLIT_DEV_REMOTE_CHAT_PORT`, `AGLIT_DEV_REMOTE_WEBHOOK_PORT`,
`AGLIT_DEV_ELECTRON_BRIDGE_PORT`, and `AGLIT_DEV_MODEL_PROXY_PORT`. Verify the
printed profile and listener before sign-in or any action. A registration
identity conflict is a stop condition, never a reason to replace an identity.
For a bounded route check that needs no code watching, set
`AGLIT_API_HMR_DISABLE_WATCH=1`; otherwise this entry starts a shared runtime
TypeScript watcher and can write an existing owner's runtime output. Sign in
normally in the isolated profile and stop the exact owned API tree afterward.

## Source pipeline and invitation checks

The source Computer Use profile uses the actual Pipeline scheduler in its own
profile-local store. It must not adopt the installed controller or release
receipts. Preserve the native development receipt/executable checks and the
cross-device admission denial. Launch Services needs the standalone Node directory
in the explicit session PATH; otherwise the first real command can fail admission
even while catalog reads succeed. Verify a completed native attempt and its saved
exit code through the actual user-settings UI.

For no-reply invitation checks, inspect the delivered MIME and rendered footer.
The private Worker refresh resolves the authored shared email template directly;
a stale types artifact previously reintroduced reply instructions despite the
no-reply body. Open the real invitation URL signed out, sign in as its recipient,
verify it remains pending, then explicitly accept and reload. A sign-in-code email
alone does not verify invitation delivery or acceptance. The private API now owns
real email delivery by default through `private-dev-email.cjs` when separate local
sender credentials are absent. Verify its startup, real inbox receipt and recovery
without changing the original signing settings. This normal development service
lives with the API; do not stop it as an ad-hoc QA process. Temporary remote sender
previews must have no production routes/data bindings, a private loopback token,
a bounded lifetime and an exact recipient allowlist; stop them and restore only
their owned local settings after verification. Workers fetch uses redirect manual
with explicit rejection; redirect error is unsupported in workerd.

### Native authentication component checks

For a bounded Windows Hello check, run the actual source authentication helper
under the original interactive user with an owned Electron window. Use that
user's existing home for the isolated profile and result files; an administrator
SSH-created directory under a different C:\Users path can be readable yet deny
native result writes to the Limited GUI process. A diagnostic-write failure must
not be mistaken for an authentication failure. Keep the native helper unchanged
and inspect its actual result, not Task Scheduler's running status.

Check native Sign-in options before declaring PIN readiness. SSH WinRT availability
alone does not prove interactive-user configuration. After a user configures Hello,
verify real approval and cancellation from the foreground HWND-bound prompt.
Stop/remove the exact owned task and process afterward. This component evidence
qualifies the authentication helper; it does not prove Host-to-VM settings mutation,
persisted readback, CLI enrollment or mobile acceptance.


Workspace CommonJS providers included in Vite optimizeDeps need source-versioned
immutable dependency URLs. A forced rebuild can preserve the old browser hash even
when generated dependency bytes change. For Teams enrollment the optimizer define
includes the source SHA-256. Check the actually served module URL and run the real
changed action after reload; a fresh renderer file alone does not establish that
its imported provider is current. Do not keep rebuilding native code to repair a
renderer dependency cache.

## Browser UI validation

Open https://dev.aglit.ai in the built-in browser and follow the normal Console
and sign-in flow. Test the actual authorized employee UI. Do not substitute a
localhost Vite browser bridge, isolated Computer Use profile or component preview
for product acceptance. Preserve authentication and device authorization.
If the development origin or sign-in is unavailable, report that blocker rather
than creating another endpoint or copying credentials.

## Browser development and control

Open https://dev.aglit.ai and use normal sign-in and the Console. Verify the actual
selected computer and a harmless observed action through its existing viewer.
Keep native SDK credentials and protected Electron operations in their original
transports.

## Windows Chrome launch failure before extension connection

For `p1_browser_use` returning `launch_failed`, distinguish the Windows app
launcher from the native extension handshake. Windows `Get-Process chrome` can
select a child process with no MainWindowHandle even while Chrome windows and
the extension are healthy. Waiting for that arbitrary process HWND adds ten
seconds and can exhaust the PowerShell launch timeout before extension discovery.
Browser startup deliberately uses `activate: false, waitForLaunch: false`; the
existing native extension readiness check remains authoritative. Do not remove
that handshake or restart Chrome, reset its profile or reinstall its extension
solely because the launch preflight failed. Verify the actual Aglit browser tool
after runtime adoption; a successful desktop-app browser session proves only
that separate connection.
