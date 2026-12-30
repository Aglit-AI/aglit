# Why agents get blocked verifying in Dev, and what we do about it

Evidence comes from Agle's private-web logs (`~/.aglit-ai/pipelines/development/mobile-client/logs/private-web*.log`),
about 80 agent transcripts from 2026-11-18 to 2026-11-22, and `scripts/dev`.

## What blocks verification

| Cause | Evidence | Effect on an agent |
| --- | --- | --- |
| The whole private-web process recycles | 59 process starts in the log; 11 were the 4-generation Vite budget recycle. Each Vite reload is a new generation, and closed generations stay pinned in memory. | All three surfaces (58884, 58888, 58889) go down together and cold-start with `503 Aglit Dev is starting`. Every open page reloads. |
| Graph reloads from linked CommonJS | 9 desktop graph reloads; 8 came from `runtime-api/provider/prompt.cjs`, which is prebundled through `codex-voice`. | Full reload of every desktop page, and one more generation used up toward the recycle. |
| Full page reloads from shared types | 39 page reloads, triggered by `types/src/generated/*`, `public-api-client/src/*` and `crypto/*`. The website and app graphs have no accept boundary for these, unlike the desktop `main.tsx` fix. | The page reloads mid-check and its in-memory state is lost. |
| Half-edited shared tree | Hundreds of `Failed to resolve import` errors (`RemoteEmployeeUnavailable`, `useEscapeToClose`, `SecureMedia`…) while another agent moved or added files. | Error overlay, or a broken page, for every agent, not only the one editing. |
| Sign-in and device verification | Transcripts: "Dev Console reached sign-in", "separate Dev Console tab reached device verification", "chat subscription returned 403". | `aglit-dev console` hands the session to the OS default browser through `shell.openExternal`. An agent verifying in its own browser (the Claude pane, or another Chrome profile) never receives that 120 s handoff. |
| Shared Console ownership and native approvals | "Another chat currently owns the Dev Console…", "blocked on Agle's native approval…". | The agent waits for another chat, or for a human. |
| Host contention | Load average 137–225 on 10 cores during this investigation. Dozens of agent `git diff`/`git log` processes sit open in `less` pagers for hours. | The first module transforms after a reload take more than 60 s, and agents time out. |

## Options

1. **Blue-green private-web (shipped).** A small supervisor owns the public loopback ports and never closes them. Vite runs in a backend child process on ephemeral ports. When a backend reaches its generation budget, or on `kill -USR2 <supervisor pid>`, a replacement backend starts and warms up. The warm-up loads every surface that has been used and gets its config and dependency optimizer done. Only then does new traffic flip to it, and the old backend is retired. Pages reconnect once to a warm server, and the 503 window and the three-surface outage are gone. Memory stays bounded because old backends exit. Escape hatch: `AGLIT_DEV_WEB_SINGLE_PROCESS=1` restores the old single-process mode.
2. **Session handoff into the agent's own browser.** Add an `aglit-dev console --print-handoff-to <fd|file>` (or a loopback-only one-shot redeem URL) so the 120 s encrypted handoff reaches the browser the agent drives, without printing the ticket or key into transcripts or logs. Handoffs stay one-time, short-lived and E2E-encrypted, and nothing about device verification gets relaxed. **Recommended next.** Sign-in loss is the most common blocker in the transcripts.
3. **Accept boundaries for the website and app graphs, and no graph reload for `prompt.cjs`.** Extend the desktop `main.tsx` accept pattern to the other entries, and keep `prompt.cjs` out of the `codex-voice` prebundle so prompt edits hot-update instead of rebuilding the graph. This removes most of the full reloads and slows down recycles.
4. **Per-agent isolated ports and profiles.** This gives strong isolation, but it multiplies Vite memory (about 400 MB per backend) and CPU on an already overloaded host, and every agent needs its own sign-in. Not recommended while Agle is CPU-bound.
5. **Last-good snapshot ("verify against stable").** Serve agents a graph pinned to a commit while others edit the shared tree. This fixes the half-edited-tree problem, but it is a larger change (a separate checkout per snapshot). Revisit after 1–3.
6. **Host hygiene.** Run agents with `GIT_PAGER=cat` (or `git --no-pager`) so `git diff`/`git log` never block in `less`. Watch the Staging Computer Use app, which used 137% CPU here.

## Round 2: shipped 2026-11-22

| Change | Before | After (measured on Agle) |
| --- | --- | --- |
| **Blue-green dev Public API** (`scripts/dev/start-private-dev-api.cjs`). The launcher owns port 58887. Each OpenOrange Worker runs on its own loopback port. Source changes, socket/memory budgets, readiness timeouts and `kill -USR2 <launcher pid>` start a replacement, wait for `/health`, flip, then retire the old Worker after 2 s (SIGKILL after 15 s for stuck streams). | 33 of 57 restarts in two days were source changes. Each one restarted the whole launcher: Rivet engine, email bridge, D1 prep. `/health` was down 40–740 s per restart (median about 60 s at 30 s probe granularity). | Source change to switch: 6.8 s. 31 of 31 `/health` probes through 58887 returned 200 across the swap. The Rivet engine, email bridge and APNs bridge stay up. |
| **Shared state.** KV, D1 and Durable Objects are Rivet actors in the single engine, which holds `engine.lock` and its store lock. Worker processes hold no state files; OpenOrange already tracks concurrent serve sessions. Every backend uses the one `RIVET_NODE_VERSION` recorded in `worker-version.json`, and stopping the old backend moves its actors to the replacement, so each one keeps a single owner. Do not go back to a new version per reload: the engine keeps every version forever and walks all of them on each worker renewal (about 820 versions cost Agle half a core by 2026-12-22). | — | No auth, device-key or E2E change: traffic is forwarded as raw TCP. |
| **Stale engine lock.** `packages/cli/src/server-engine.cjs` now reclaims `engine.lock` only when its recorded owner PID no longer exists, using rename-and-verify. A failed launcher now stops its bridges and exits, so launchd retries. | A launcher SIGKILLed mid-cleanup (for example by `launchctl kickstart -k`) left `engine.lock`. The next launcher failed with EEXIST and hung forever, because the email bridge kept it alive. This caused a 7-minute outage during this work. | Reclaimed automatically; the first backend was ready 8.6 s after spawn. |
| **Website/app accept boundary** (`packages/web-app/src/main.tsx`): accept `./i18n` and `./utils/fetchWithAuth.ts` without re-running them, and re-render on `./App.tsx`. | Edits to `public-api-client`, `types` or `crypto` that reached `main.tsx` caused 39 full page reloads. | A touch on `browser-device-identity.ts` now logs `hmr update /src/main.tsx…`, with no page reload. |
| **`prompt.cjs` out of the desktop prebundle.** The voice-name map moved to the dependency-free `runtime-api/provider/codex-voice-names.cjs`, which the renderer imports and Vite prebundles instead of `codex-voice`. | 8 of 9 desktop graph rebuilds (each a full reload plus one Vite generation used up) came from `prompt.cjs`. | `prompt.cjs` is no longer in the renderer graph; the desktop graph serves `codex-voice-names` from the prebundle cache. |
| **`GIT_PAGER=cat` in agent terminals** (`terminal-automation-service.ts`). Profiles and session variables can still override it. | Dozens of `git diff`/`git log` processes were stuck in `less` for up to 18 hours. | Takes effect when the Computer Use app ships via its Pipeline. |

### Option 2 (handoff into the agent's browser): designed, not shipped

The handoff envelope carries a full session (session ID, CSRF token and a device-verification code). Any URL handed to an agent's browser tool is recorded in the transcript. Opening a specific browser with `open -b` would put it in process arguments that every local user can read. Both would loosen the current guarantee, so neither shipped. Safe design, for review:

1. The agent navigates to the device route with `?desktopWeb=1&handoff=request`, which contains no secret.
2. The page generates an ephemeral ECDH P-256 key pair, posts only the public key, and gets back a short request ID plus a key fingerprint, which it displays.
3. The agent runs `aglit-dev console --accept <requestId>`. The CLI shows the fingerprint and encrypts the existing signed handoff envelope to that page's public key, keeping the device signature, the 120 s expiry and single use.
4. The page decrypts the envelope locally. The transcript only ever contains the request ID and the fingerprint; neither grants access.

The remaining risk is an agent accepting a request someone else created. The fingerprint check and an owner-only, same-account binding on the request close that gap. This needs a security review before it ships.

## Round 3: 2026-11-22 (the 502s, Chrome signature, extension)

| Failure | Root cause (reproduced on Agle) | Fix |
| --- | --- | --- |
| Dev returns 502 for agent, chat and settings reads. 2,000+ `502 {"error":"encrypted_channel_required"}` (38 bytes) in the TLS gateway's error log between 18:55 and 19:58. | Dev API and web were healthy. The original Dev app (port 58818) answered `GET /remote-access/api/agents/:id` with a plaintext 500, which the API rewrites as that 502. The 500s came from its SQLite storage. One storage operation returned an uncalled transaction wrapper: the `chat.stars.set` branch, fixed on master in 293436a1bd, but the app had loaded the older module at 13:16. `postMessage` threw `DataCloneError` and the worker crashed. `SqliteStorageBackend.fail()` then rejected every later request with that same error, permanently. Native admission reads settings from that storage, so the in-place native reload was refused too. Runtime `/remote-access/api/health` kept returning 200 throughout. | The worker returns an error for an unpostable result instead of crashing. The backend replaces a crashed worker (at most 5 times in 10 minutes), fails only the in-flight requests, and re-registers change watches. `scripts/dev/reload-private-dev-runtime.sh` is the one-command adopt/recover path; `--restart` covers a wedged runtime that refuses the reload. Agle recovered at 19:58 with `--restart`. Storage that stops recovering now makes the app's `/health` return 503 (`/__aglit/runtime/identity` adds `reason: storage_failed`); the private Dev runtime watcher runs the `--restart` path itself after 5 consecutive 503s a minute apart, at most once per 30 minutes. |
| Browser control "fails Chrome signature verification". | `codesign --verify --strict` rejects `/Applications/Google Chrome.app` because of Finder metadata ("resource fork, Finder information, or similar detritus not allowed"). | Already fixed on master (127264e76d, 2a38a9ee18): `--strict=symlinks` plus the Google anchor and team. On Agle today it passes in 0.1–0.2 s, also at load average 150. Older Staging runtimes still running an old native host need the current Staging build. |
| "Chrome extension disconnected". | Not reproducible today. Both bridges were connected: Dev through its native host PID 60558, and Staging through PID 60557, which runs from the older 5.0.21531 runtime. Retention removing that runtime does not stop a running host, and when the host exits the extension reconnects through the registered `native-host` wrapper, which already points at the current runtime (5.0.21711). | None needed: it self-heals on reconnect. |
| Error overlay or broken page while another agent is mid-edit (`Failed to resolve import`). | Every surface transforms the one shared tree, so a half-finished edit breaks every agent verifying in Dev. | `scripts/dev/vite-last-good-modules.cjs` (desktop, app and website Vite configs) answers a module that fails to build with the last version that built, and logs the error only to the private-web log. The cache survives a blue-green flip on disk under `~/.aglit-ai/development/private-dev-web/last-good/`. A module that never built since startup still shows Vite's error. |
| Timeouts | Load average 112–225 on 10 cores. 17 Staging Codex processes plus long-running agent `grep`s over the Staging profile. SSH to Agle timed out during banner exchange. | None here. Host hygiene stays option 6. |

## Recommendation

Ship 1 now, since it removes the outage class with no security surface. Then do 2, and 3 alongside it. Do not do 4 on Agle. Restart private-web through the supervisor
(`kill -USR2 $(pgrep -f 'start-private-dev-web.cjs$')`) and the dev API the same way
(`kill -USR2 $(pgrep -f 'start-private-dev-api.cjs$')`), not with `launchctl kickstart -k`, which drops every surface.
Adopt native/API source into the original Dev app, or recover it, with
`scripts/dev/reload-private-dev-runtime.sh` (add `--restart` if the in-place reload is refused).

## Dev worker registration recovery on Agle, 2026-12-30

Rivet 3.1.1 accepted engine health requests while the OpenOrange 1.0.3 D1 runner repeatedly failed with `serverful envoy startup timed out`. Longer deadlines and retries alone did not restore registration. On Agle the private API LaunchAgent now sets `RIVET_ENGINE_BINARY` to the installed 3.1.3 engine under `~/.aglit-ai/development/private-dev-api/rivet-engine-3.1.3`. Preserve this override when regenerating the LaunchAgent. It applies only to Dev.

Before changing engine versions, stop Dev cleanly, keep a consistent private backup of both `log` and `objects`, and verify the installed worker on a separate copy using fresh loopback ports and credentials. On Agle the isolated runner served HTTP 200. After startup, verify the public Dev health route and switch between two live desktops on a signed-in phone. The engine health route alone misses registration failures.
