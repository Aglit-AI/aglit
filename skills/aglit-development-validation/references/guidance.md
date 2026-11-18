Repository policy: automated test files, runners and formatting tooling are removed. Do not recreate them. Older test references in runbooks are historical; use focused syntax/compilation and authenticated product checks instead. Commit hooks do not run formatters, tests or automatic typechecks.

For customer macOS image capacity, measure the guest's actual Data APFS container;
an image's logical size does not prove usable storage. The Golden Gate base has
the main APFS container before a trailing Recovery container. Native `diskutil
image resize` targets the last resizable partition, so its nominal 128 GB result
cannot qualify a larger macOS disk. Preserve Recovery and the authenticated vendor
layout unless a supported relocation or fresh-install path has passed in the real
signed sandbox. A standalone empty-image fixture does not qualify that boundary.

For workspace configuration imported by both Workers and Node ESM exports, use
explicit JSON import attributes (`with { type: 'json' }`). TypeScript and a
CommonJS preview can pass while the compiled workspace fails in Node. Verify
the emitted ESM import before publishing the public Worker. Consume another
package's compiled module and declaration boundary when the consumer has a
restricted `rootDir`; a broad focused check can miss cross-package TS6059 errors.

## Simulator Keychain entitlement diagnosis

For an iOS simulator's `errSecMissingEntitlement` / `-34018`, inspect the actual executable: simulator entitlement XML and DER belong in `__TEXT,__entitlements` and `__TEXT,__ents_der`. An empty `codesign --entitlements` result alone does not establish that a simulator app lacks entitlements. Adding iOS-only entitlements to its host ad-hoc signature can instead prevent launch. Do not disable secure storage, inject authentication, or borrow another app/account's keys to make this pass.

Build the matching current native simulator client with the installed Xcode, `-sdk iphonesimulator`, the selected runtime's exact destination, `CODE_SIGNING_ALLOWED=YES` and `CODE_SIGN_IDENTITY=-`. Xcode's simulator signing uses no private development/distribution key. Preserve the generated simulated entitlements and existing configured app/Keychain groups; `CODE_SIGNING_ALLOWED=NO` can omit the sections needed by Keychain. Keep builds in one task-owned output directory under the existing resource budget.

Run `python3 scripts/mobile/verify-ios-simulator-client.py <built.app>` before installing a candidate. This inspects the real arm64/x86_64 simulator executable, both entitlement sections, the application identifier and Keychain groups. It rejects a device artifact or structurally incomplete simulator client. A successful guard is only artifact qualification: require the actual login-return screen sequence and secure session persistence before reporting product acceptance. Do not replace a matching native build with an old frozen debug library plus a scene/window shim; that can launch yet fail loading current JavaScript/native modules.

## Development Commands

### Browser availability and evidence

Chrome's ChatGPT extension needs its selected profile's **Allow access to file URLs**
setting for browser file uploads. Desktop setup checks that profile's original
extension preference record and reports `guest_browser_file_access_required` when
the setting is off. Open `chrome://extensions` inside that same mini computer,
select ChatGPT → Details, enable the setting, and retry setup. Readiness rechecks
the setting; it never edits Chrome preferences or replaces the profile. The
enterprise `file_url_navigation_allowed` policy permits navigation and does not
establish file-scheme access. Verify an actual authorized file chooser/upload
after setup; preference metadata alone is not browser-action acceptance. See
[Chrome's extension access guidance](https://developer.chrome.com/docs/extensions/develop/concepts/declare-permissions#allow-access).

Browser diagnostics report the authenticated native connection and failure cause without launching Chrome, reinstalling a host, or retrying a failed status request. A running process, historical crash dialog, or extension version is not current browser-operation proof. A native disconnect after tab cleanup can leave Chrome running with no usable extension-bearing window.

When background actions report `no_safe_background_window`, preserve profiles, user tabs and focus. Inspect the scoped desktop target and recover through supported setup only with authorization for the required foreground action. Retry the original operation and inspect `get_state` plus a fresh screenshot. Attach that original result image or recording to the matching todo; label diagnostic captures as blocker evidence and leave visual acceptance unfinished. Do not claim every agent or device is repaired based on one successful attachment or local code tests.

If opening Chrome returns a Problem Reporter or crash dialog instead of a browser window, inspect its latest screenshot and accessibility controls (using the desktop tools). Handle the observed reopen or dismiss control through the canonical desktop tool on that exact dialog when authorized; do not repeatedly open Chrome or infer recovery from an app-open receipt. Verify a real Chrome window and extension response afterward. Record any user intervention explicitly: in AGLI-2666, the user dismissed the error dialog before browser calls resumed, so the successful call was not an autonomous recovery.

For Host setup operations that navigate the initiating renderer, do not await its
`webContents.executeJavaScript()` IPC promise after navigation. That frame's promise
can remain pending even when the new Desktop page and native connection are ready.
Observe the actual new page and `getConnectionState()` with a bounded deadline,
including after save/reopen. Persist the real session ID before starting inference
so a bounded diagnostic can target that request. Keep application-update deadlines
separate from ordinary reconnect deadlines.

Force a viewer renewal while a real chat stream is active. A replacement relay can
report the same verified identity and healthy endpoints while still terminating
that stream. Reauthorize the held native relay in place through fresh guest custody;
verify transport continuity, not only before/after health or identity equality.

A guest-model admission failure after an audited reply can mean the native provider
continued requesting inference after the task was completed. End the idle native
turn on its original successful owned reply receipt; preserve concurrent tools and
queued user input. Do not weaken live-job admission or suppress errors for unfinished
requests. Distinguish an operator's elapsed check budget from a transport disconnect;
completed tools and HTTP 200 alone do not prove a completed reply.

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

- Canonical local hosted UI: `https://dev.aglit.ai/`. Always use this authenticated product surface for local chat, task, and stream validation. `aglit.dev` is not an Aglit name. Local app and device endpoints come from `AGLIT_APP_ORIGIN` and `AGLIT_DEVICE_API_ORIGIN` in the env file.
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

### Native Host VM development

For a source-backed macOS guest permission change, choose **Later** in the OS
restart dialog and use the existing Desktop generation reload. This retained the
VM/profile and picked up the microphone grant on Mike. macOS **Quit & Reopen**
launched the signed development shell without its required source-session argument;
that failed launch then vetoed guarded Host cleanup. If this already happened,
verify the exact task-owned executable, UID, parent and missing source-session/
guest-profile environment before normally closing that failed launch, then recover
through the original source launcher. Preserve valid source processes, native idle
checks, VM identity and existing grants. A new permission switch alone is not
audio proof: verify decoded speaker samples and the exact virtual microphone input.

For physical-iPhone mini-computer QA, `run-ios-device.js` and store builds use
the same `scripts/mobile/device-native-inputs.cjs` preparation for the pinned
Codex, Vitre and OAuth libraries. A native app built without those flags cannot
qualify browser tools or inference. Use the current mobile signing team and the
existing opt-in App Store Connect Xcode authentication for provisioning. A
Device Hub WebView shell showing a stopped server is not a running React Native
app; record that failure before continuing through the physical-phone bridge.

The October 26 physical-phone first login reproduced subscription failure before
any request: React Native 0.81's `abort-controller` has no `AbortSignal.timeout`.
Use an `AbortController` timer with cleanup, and qualify the authenticated access
check on the native app before accepting browser or purchase workflows.

- A signed guest ZIP, valid ASAR inventory and complete native file list do not prove JavaScript dependency closure. Before signing/archive acceptance, exercise the packaged SDK exports and WebSocket library with the distributed standalone Node, resolving every executed transitive import only inside the sealed app. Keep the probe home empty and private, omit inherited Node/SDK/provider environment, and never call an SDK operation. The October 25 native guest failed before opening service ports because its copied SDK required an omitted `undici`; require the canonical packaged-module closure guard in local producers as well as release packaging. Follow this with the actual signed Electron startup and product journey; a successful module probe alone does not establish native setup or tool behavior.

- After a shared setup-payload change, exercise the initial Mac **Set up mini computer** action in the actual renderer. Resuming an enrolled VM does not cover the license-bearing `create-vm` request. Development and packaged Mac handlers must parse the same versioned setup contract before allocation; native qualification observes the ordinary license acceptance instead of manufacturing it. The October 23 fresh run reproduced immediate rejection of that payload while existing-VM tool and cold-reopen checks passed.
- A long unchanged download label is not evidence of a stalled VM setup. Check the original download process and exact private disk growth before restarting; the disk's logical size is preallocated, and allocated bytes are not a download percentage. Forward only measured percentage lines from the pinned engine's CI logger. Validate this path with a bounded official-image pull in a separate private directory, close the exact owned child, and preserve the active setup.

- Windows Store updates can remove a previously cached Codex `WindowsApps` path while inference and desktop video stay healthy. On an original configured guest reconnect, reuse the admitted native Codex/Chrome preparation and wait for its live native pipe; keep account import and Desktop installation out of that reconnect. The October 24 two-VM check required current Store publisher/version/hash observations and separate real browser, terminal and native Notepad actions.
- Use the Host package's real `pnpm run dev` entry with an isolated original VM/profile. Windows VM lifecycle checks require a Hyper-V-authorized token; a successfully rendered unelevated Host is not proof of VM access. Keep shells hidden and retain the development supervisor.
- Stop a background Host through its native window lifecycle or the existing supervisor IPC message `aglit-host-development-quit-v1`. Do not use CDP `Page.close` to stop it: destroying the renderer before VM cleanup was observed to strand the controller after a successful VM save. Recover only the exact owned process after proving the original VM's preservation; keep unrelated services running.
- For Windows OAuth-backed dispatch, exercise SDK credential publication and reads under the actual limited guest task token. POSIX `0600` does not establish Windows ACLs; publishing an inherited-ACL replacement caused the worker to deny session authorization while independent SDK HTTP checks returned 200. Keep the native owner/SYSTEM protection at the atomic writer, then verify real chat and tool execution separately.

### Lean VM Dev

- On a 16 GB physical Mac, an 8 GB managed VM beside the official 4 GB minimum customer guest caused sustained memory churn and stopped the isolated test VM even after its desktop stream became live. Count the physical OS, source compiler and Vite renderer as well as guest allocations. Keep the memory guard enabled and do not lower an official guest below its declared minimum. Use an authorized temporary allocation only after real work drains, preserve the original disk/identity and held native jobs, and restore the managed VM's intended allocation after validation. Stage native packaging and local guest acceptance separately when both do not fit.

- Prefer performance diagnosis and remediation inside the VM. When an authorized task needs physical-host access, use the device's verified registered host for guest address discovery, connectivity recovery or performance diagnosis without requiring a separate host-specific request or emergency. Preserve active host/guest work, identity and original assignment. Changes to VM allocations, host processes or launch settings must be necessary for the authorized task; host access alone does not authorize destructive cleanup, new access grants or an unrequested deployment.

- Include the repository's `.watchmanconfig` in sparse task checkouts. Watches with no commands for one hour become eligible for Watchman's idle reaping; subscriptions and triggers preserve their watches. Existing watched roots keep their loaded configuration until their watch is recreated, so a merged configuration change alone does not update a live watcher. If an unused Watchman server is consuming memory, inspect its subscriptions, triggers and client connections before supported shutdown; preserve active consumers and do not use blanket `watch-del-all` cleanup.

- Phone diagnostic captures default to one screenshot or a small explicit screenshot-series count. Never redirect continuous `/stream.mjpeg` or native live video into a file: the legacy fallback sends full PNG frames until client disconnect. Use compressed recording only when the installed recorder enforces both a duration and byte ceiling, closes its exact owned client on every exit, and selects the latest usable owned output before retiring superseded captures. Default to ten seconds and 16 MiB, stopping at the first limit; if no such recorder is supported, use screenshots instead of inventing flags or raw stream dumps. Preserve the newest/active/pending capture, phone identity, session JSON/DB, small audit receipts, and incremental build/CAS/Nx/delta inputs. Continuous live viewing remains continuous. See the [QA capture procedure](../../aglit-remote-qa/SKILL.md#diagnostic-captures).

- Continuous iPhone syslog collection is off by default. Start `idevicesyslog` only for a specific active debugging need, with a bounded duration and cleanup of the exact owned process on timeout, interruption, and completion. Do not detach collectors or leave them behind after QA.
- Lean dev preflight stops current-user orphaned `idevicesyslog` processes; it preserves collectors whose parent is still alive. When physical-host cleanup is needed for the authorized task, run `node scripts/dev/stop-orphaned-iphone-logs.js` on the verified registered host (`--dry-run` previews the targets). VM cleanup cannot reclaim host processes, and the full VM preflight should not be run on the physical host just to stop collectors.

- Reuse an existing checkout. Only for a user-requested worktree, use `python3 scripts/dev/create-task-worktree.py <path> --branch <branch> --base <reviewed-ref> --include <needed-path>`. The versioned profile applies sparse rules before checkout and verifies that excluded proof/media and generated files are absent. Avoid broad `docs`/`packages` selections when a source/test leaf is enough. Archived media requires explicit `--with-proof-media`.
- When a worktree was explicitly requested, keep it outside OS temporary directories, for example `~/Projects/aglit-task-worktrees/<task>`. The macOS temporary-file cleaner was observed scanning old checkout files under `/private/tmp`; Git registration does not exclude them from that cleaner. Preserve existing active worktrees rather than moving or deleting them during performance cleanup.
- Start dependency-free and install only the required package closure when a focused check needs it. Never copy or share writable `node_modules` across checkouts. Sparse checkout does not limit untracked dependency installs; inspect their scope and headroom separately.

- In the managed macOS VM, use `pnpm run dev:lean-vm` before long local dev, mobile QA, or deploy loops to stop stale simulator/log-stream probes and booted simulators while keeping the packaged managed supervisor/tunnel running.
- The expected VM steady state is Chrome plus local Aglit dev. Keep iOS Simulator shut down; mobile QA uses the attached physical phone through its registered host bridge.
- Employee-device policy forbids installing or downloading Simulator components as well as booting them, including inside managed guests. A native asset compiler or component-preflight error is not authorization to install a runtime. Restore the source- and hash-validated original compiled-resource cache used by the mobile device build, then verify the actual archived resource hashes. Keep the selected device SDK and normal signing gates.
- Attribute sudden capacity loss before purging a warm compiler lane. On October 29 an unrelated iOS runtime download and its generated data consumed the build reserve while native work was running. Non-Pipeline writers can exhaust that reserve even when Pipeline stops its own work. Preserve live owners; any authorized component retirement must use the exact native runtime identity and native uninstall tooling, with a fresh check for booted devices. Do not delete system asset directories by hand or disable the reserve guard.

- Never stop, kill, or restart Chrome from lean-VM/dev tooling. Preserve the existing Chrome process, authenticated profiles, tabs, and extension state. Use `pnpm run dev:lean-vm -- --stop-screen-sharing` when CUA/screenshots are enough and VNC is not needed.
- Do not stop packaged `/Applications/Aglit AI.app` on managed remote devices unless you are deliberately debugging packaged startup; the managed supervisor keeps the remote tunnel alive while local dev runs.

## HMR Notes

For signed source guests, qualify both the API and MCP bundles from the selected immutable generation. A successful API catalog read does not prove that a chat can call the tool. Resolve an admitted absolute development dist independently of the launcher's workspace discovery; a signed app can start outside the source workspace and otherwise fall back to an older packaged MCP. Mike's actual chat called the new VM status action only after its matching MCP sidecar was selected. Preserve backend authorization and verify the persisted tool execution, rather than treating a model's availability claim as catalog evidence.

A main-only development generation can pass health and chat initialization, then fail at `ensure_mcp_started` before native inference. Check its matching standalone entry, bundle and schemas before replacing a working generation. Preserve a newer owner's main; restore missing sidecars only after qualifying their source dependency closure. Native question acceptance must inspect full chat reads as well as lightweight reads: a null summary projection does not establish that the original RPC waiter is absent.

Retained-owner acceptance requires two actual user turns on the same native PID, including the second final and replay deduplication. An idle process after the first final is insufficient. The ordinary config writer stages an unbound guard and empty lifecycle catalogue; reuse must restore only the original child's exact policy-bound manifest and registered lifecycle source, and include the tool catalogue in its admission fingerprint. Mac source development passed two turns and replay after this repair. Keep the prior development generation available and preserve the original denial category on failure. Recheck canonical disk admission before each build; another writer can consume previously admitted capacity.

- HMR supported:
  - Desktop API (`packages/desktop-app/api/src/*`)
  - Action tools (`packages/*-tools/src/tools/*`)
  - Desktop UI (`packages/desktop-app/src/*`)
- Restart required:
  - Electron main (`packages/desktop-app/electron/*`)
  - Electron preload (`packages/desktop-app/electron/preload*.ts`)

## Modular Type Checks

Across compiled package boundaries, import frontend types from the package's
exported declaration entry rather than a relative `src` path. A combined no-emit
UI check can pass while the Public API's narrower `rootDir` rejects the same
import with TS6059. When changing a shared renderer contract, emit its real
declarations and check the consuming catalog/shell with the consumer's source
root. The Pipeline catalog release failure reproduced this boundary; exporting
`PipelinePageRoute` through `@aglit-ai/pipeline-app/ui` passed the focused check.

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

## Safe diagnostic output

Do not dump credential-bearing SSH helpers, runbooks, device defaults, authentication files or their subprocess output into tool results, logs or task evidence. Read-only inspection is not permission to disclose their contents. Do not use `inspect.signature` or print function signatures: defaults and annotation representations can contain secrets. When only a helper's calling convention is needed, parse its source with Python AST and emit only function/parameter names (`FunctionDef.name` and `ast.arg.arg`), excluding default, value and annotation nodes. Do not import or execute the helper for introspection, or print its AST/source/signature.

Report failures through fixed categories such as `auth_denied`, `host_unreachable`, `unknown_host_key`, `missing_runtime`, `permission_required` or `internal_error`. Keep diagnostics bounded and use only reviewed nonsecret fields. Raw exception messages, tracebacks, command arguments, environment dumps and stdout/stderr can reproduce credentials; replacing a secret after printing it does not undo disclosure. For Windows customer startup, create new intended customer storage with native owner/SYSTEM protected ACLs before startup logging; POSIX mode `0700` does not establish Windows privacy. Refuse and preserve existing damaged profiles instead of repairing or adopting them, and do not expose credential-bearing startup output.

## Validation

For Windows release dependencies compiled by node-gyp, set process-local
`npm_package_config_node_gyp_devdir` to the owned task's header directory outside
the user profile before the filtered dependency installation or rebuild. Verify
the effective header path in the actual node-gyp/compiler log; the environment
value alone is not proof. PNPM 12.6.0 lifecycle execution can strip or override it.
If installation still uses profile-local headers, preserve the previous owned
build metadata privately and directly invoke the task's installed node-gyp with
`rebuild --directory <owned-addon> --devdir <owned-header-directory> --jobs 1`
under the normal resource queue wrappers, then verify the effective header path.
Release assertions can embed the header's absolute `__FILE__` path in runtime
code; stripping PDBs does not remove it. Keep privacy scanning strict, exclude
native compiler projects, logs and intermediates before ASAR creation, retain
required runtime binaries, and check the fresh native bytes and actual packaged
ASAR/unpacked output before release.

Use the smallest relevant syntax or compilation check, and targeted authenticated product or physical-device checks for native input, capture, tunnel routing, signing/TCC or runtime continuity. Report exactly what was verified. SSH transfer, signature assessment, installer completion and startup/health checks prove only those phases. They do not satisfy a requested visible end-to-end journey or video. For Download → install → fresh VM setup → account reuse → AI browser control, validate the actual product journey on the assigned device and record the requested visible steps and original successful browser action. Label partial checks and blocker recordings accurately; keep E2E/video acceptance open until the journey and recording have actually been inspected. Do not add test files or test runners. For visual changes, inspect the affected rendered surface when available; record unavailable product access without launching unrelated journeys.

For pinned Tart 2.32.1, distinguish its configuration `PIDLock` from the storage-home `FileLock`. The configuration uses `fcntl(F_SETLK, F_WRLCK)` with a native process owner; a `FWASLOCKED`/`l_pid == -1` flock predicate rejects a healthy Tart child. Require the exact unreaped child PID, whole-file lock range and matching read/write configuration descriptor, while retaining process birth, publisher and inode custody. Capture a closed native admission phase before rebuilding: the actual `config-lock-deadline` diagnostic identified this mismatch. [Pinned implementation](https://github.com/cirruslabs/tart/blob/2.32.1/Sources/tart/PIDLock.swift).

After retiring a verified redundant qualification download, measure filesystem free bytes again after APFS settles. An immediate zero-byte increase does not prove the deletion reclaimed nothing. Preserve the failed VM and its small custody/diagnostic records; never delete employee VMs to meet a qualification reserve.

For a pristine Mac guest, Apple's `sshd -T` requires an existing host key.
Admit the fixed SSH policy bytes before enrollment; run native effective-policy
and syntax checks after generating the new guest host key. An absent-key rejection
does not show that the policy itself is invalid.

For MAS helpers with an inherited sandbox, Foundation can return the physical
account home while Electron returns the app container. Derive the fixed parent
app container from the native OS account after signed-parent admission; never
trust `HOME` or a caller's directory as authority. Validate this in an actually
signed parent/helper pair. A doubled sandbox home missed the October 25 capacity
failure. Inspect the existing setup record first: an empty allocation with
`bootstrapStarted:false` may continue in place; it does not authorize replaying
an interrupted bootstrap or deleting a configured VM.

For a native VZ engine consuming a public Tart-layout image, verify its guest-visible
hardware contract against the pinned guest agent. Agent 0.15.0 exits before starting
RPC when `/dev/cu.tart-version-*` is absent; October 25's imported guest booted and
served SSH while that service never started. A larger timeout cannot repair missing
virtual hardware. Diagnose the original guest, preserve its disk and identity, and
finish a clean guest OS shutdown before changing hardware that would invalidate a
saved VM state. Never delete saved state to force a cold boot or replay enrollment.

Exercise the actual enrollment response and interruption recovery in the signed
app. On October 25, the guest completed bootstrap but the Host rejected its
lowercase UUID after uppercasing the independent native observation. Normalize
to the authoritative receipt contract before comparing. If `bootstrapStarted`
is already true, read only the original guest's completed receipt and validate
every owner/VM/image/MAC/serial/key/UUID binding; never generate a replacement key
or replay bootstrap. An absent receipt remains a preserved recovery hold.

Customer guest installation uses the bootstrap SSH phase. Compare that exact
phase across controller, native authority and installer; changing its timeout
without updating the strict authority rejects the enrolled transport before any
guest installation. The signed October 25 run reproduced control timeout 8
versus bootstrap timeout 0, then installed successfully with the matching phase.
Retain strict host-key, identity and forwarding checks.

On macOS 27 the legacy per-user TCC database is absent because Apple moved it
into protected storage. Do not synthesize it, reset broad permissions or hardcode
protected container IDs. Customer capture bootstrap skips its obsolete duplicate
user-database pass while retaining the original system grant writer and exact
client/signature checks. Apply the same customer capture-store selection to
consent verification and watches. A successful grant receipt alone is insufficient:
exercise the actual signed capture helper, Accessibility trust, visible product
control and any audio stream separately. Preserve older macOS behavior.

For isolated package-manager bootstrap, resolve the executable declared by the
actual owned package's `bin` field and verify its native `--version` in both the
tooling and source contexts. Do not assume a `bin/pnpm.cjs` layout from another
version. Preserve the failed namespace and diagnose the actual phase before
repeating dependencies or rebuilding. Likewise, queue exit 137 alone does not
prove memory pressure: a supervising guard can deliberately kill its own group.
Preserve the original stage and native exit before cleanup, and distinguish an
empty pre-admission ledger from a failed artifact operation.

Apple's system Python 3.9 gives fresh interpreters different `time.monotonic()`
origins. Do not pass that absolute value as a child deadline. Use the verified
shared native `clock_gettime(CLOCK_MONOTONIC)` clock for cross-process deadlines,
derived conservatively from the parent's remaining local budget, while retaining
the original parent timeout. A real Agle probe reproduced the rejected child
budget and deliberate guard termination; no memory-pressure inference was needed.
See the [official clock documentation](https://docs.python.org/3/library/time.html#time.monotonic).

After a separately authorized purge, recheck exact source, artifact and dependency
paths before resuming a job. A retained receipt cannot admit a missing artifact.
Respect the user's centralized retention choice; do not rebuild an older artifact
collection or undo cleanup. Use an immutable task-worktree queue closure for new
native jobs, preserving other owners' live source and processes.

## Explicit build and deployment requests

Normal production delivery after merging reviewed changes to master is owned by registered [package Pipelines](../../../docs/agent-guidance/package-pipelines.md#production-delivery-after-merge). Their existing automatic build and deployment stages continue under configured gates without an agent starting a separate release. For delivery questions, inspect the source-bound live pipeline run, command outcome and production/store state. Do not answer whether a build is running solely from whether this chat manually started one.

Authorized implementation and feature-verification work includes the focused local Dev builds, compilation and guarded reloads necessary to finish that work, without asking Allen for separate permission. Check resources and active work, preserve original profiles and native approvals, and use the existing Dev launcher and admission guards. Staging builds and releases must continue through the registered Pipelines; this local Dev exception does not authorize manual Staging packaging, signing, publication or deployment. Other release operations still require their existing explicit authorization. The resource queue, a previous release or an available build machine does not authorize a new release job. Preserve holds and progression gates, and never retry an uncertain upload merely to make a merged change ship.

As a location hint only, Allen generally performs requested builds and deployment orchestration on his MacBook Air (`/Users/allen/Projects/monorepo`). This is not a standing assignment to agents or permission to start a job. Confirm the requested target from the conversation, preserve original employee physical-host assignments, and retain their implementation and feature-verification responsibilities. Preserve existing live jobs and dirty work; do not migrate or terminate them based on this hint.

## Build resource limits

Preserve the invocation path from `xcrun --find swiftc` while verifying its
resolved binary. Agle selects Xcode's compiler, whose resolved executable is
`swift-frontend`; invoking that resolved name directly changes driver behavior.
Do not require Command Line Tools when an existing Apple-signed Xcode toolchain
is selected. Keep new compiler module caches in the owned build namespace.

Resolve authored Xcode source references and typecheck affected native sources
against the actual release SDK before full Pipeline packaging. Swift `#available`
is a runtime check; it does not hide newer API symbols absent from the build SDK.
Use a real SDK compilation guard, preserving the newer behavior when the SDK
declares it, and keep focused compiler caches in the owned task namespace.

For strictly allowlisted native Mac worker environments, account for Darwin's
injected `__CF_USER_TEXT_ENCODING`: validate its bounded hexadecimal format and
native UID, while continuing to reject unrelated aliases. An explicitly supplied
child environment still receives this field. Keep public Git's Documentation and
unconditional `gitweb/Makefile` include when extracting core compilation inputs;
they are required before the selected core binaries can build and need not ship.
Pass an inline Apple code requirement as an argument beginning with `=` after
`codesign -R`; otherwise the native tool interprets the text as a filename. Retain
the strict anchor, publisher/team, hardened-runtime and timestamp checks.

For source-only native build packets, compare each bootstrap leaf with the frozen
revision before copying it from an older seed. The task-worktree profile can
change while the queue wrappers and worktree helper remain unchanged. Preserve
an interrupted transfer, verify its existing payload hashes, and exclusively add
the missing reviewed leaf instead of replacing the seed or weakening its pins.
Read the pinned package manager's declared `bin` and actual file kind before
invocation; never assume a JavaScript entry or run a native launcher through Node.
The observed pnpm 12.6.0 package declares `pnpm`, initially a placeholder that
its selected `node install.js` step replaces with the native executable. Verify
`--version` in both tooling and source contexts after that bounded setup, keeping
other dependency lifecycle scripts disabled and downloads/config/cache task-local.
Use distinct user/global npm config files; npm rejects double-loading one file.
A projected dependency manifest must not add package-manager self-management
when its frozen source lock has no matching `packageManagerDependencies`.
Preserve the source's single-project YAML layout: a leading `---` denotes an
environment document to pnpm. A serializer-added marker can hide the project
lockfile. See the [official lockfile layout](https://github.com/pnpm/pnpm/blob/main/pnpm/docs/lockfile.md).

Independent build/check commands start concurrently. The compatibility wrappers retain process-tree custody, lower scheduling priority and build worker caps, without a machine-wide lease, finite slot queue or CPU admission wait. Legacy serialization environment flags do not restore that queue. Keep source/dependency/output directories isolated. Shared mutable stores, destructive maintenance and device activation retain their own ownership checks; build concurrency does not authorize changing live traffic.

Swap occupancy alone is historical and does not establish active thrashing: compare swap-in/out counters over a bounded interval and inspect current memory pressure. Do not purge swap, restart Chrome or kill serving processes to lower a number.

Prebuilds default to serial on hosts with at most 16 GiB RAM; `AGLIT_SERIAL_PREBUILD=0` is an explicit opt-out. Prebuild generates interfaces but the main build compiles the API once afterward. Dependency/build caches are preserved; use `AGLIT_CLEAN_BUILD_CACHE=1` only for an identified cache problem. Prefer the smallest component build, including the supervisor-only build when appropriate.

Desktop prebuild, shared-dependency builds and standard API/UI/Electron build commands keep their supported wrappers. Each independent invocation owns its custody record; nested commands inherit verified process ownership without blocking other invocations. Raw targets must still preserve source provenance and the release authorization boundary.

An older frozen app-only build may still expose the existing
`AGLIT_HEAVY_DEPLOY_RELEASE_SIGNAL_PATH` protocol while waiting on Apple
notarization. Release only that exact owned record after a real submission ID
and native confirmation that packaging/signing children settled. New independent
build records do not exclude other builds. Preserve the notarization process and
never remove another owner's lock. Unlock an approved existing signing keychain
immediately before signing, preserving native credential prompts.
The Electron build flag is exactly `AGLIT_SKIP_ELECTRON_TYPE_CHECK=1`; do not use
`AGLIT_SKIP_ELECTRON_TYPECHECK`, which silently leaves the broad typecheck enabled.

Prebuild does not automatically rerun the entire dependency/helper matrix after SIGKILL/137. Record the failed component, inspect pressure and rerun that component deliberately rather than repeating successful compilation.
For Mac signing, an SSH keychain status is not the GUI audit session's status.
The original Agle producer failed before signing in SSH while the canonical
GUI-session helper reported its login keychain already unlocked. One fresh
producer through the existing `launchctl asuser` route at actual UID 501 then
passed publisher and relocated-worker admission. Verify the reviewed helper and
original console identity; use the existing protected unlock path without putting
credentials in argv, environment or logs. `launchctl asuser` alone does not change
the effective UID. Preserve failed namespaces and use a fresh producer occurrence;
successful signing proves neither helper execution nor factory qualification.

## Supervisor builds

For runtime-supervisor or runtime-generation-supervisor changes, use `pnpm --dir packages/desktop-app run build:control-plane` after the normal dependency/shared-contract bootstrap. This compiles only the two supervisor entrypoints and preserves main, preload, UI, publisher assets and API outputs. It does not run the full Electron typecheck, native helper rebuild, UI build or packaging pipeline. Use an isolated `AGLIT_ELECTRON_DIST_DIR` when comparing artifacts.

This is a compilation boundary, not a fully independent remote-access service: the supervisor still uses Electron capture and shared API code. Changes to those broader dependencies require the corresponding build. Signed releases and rollout verification still use the authorized release path. Do not substitute these two files into a running signed application.

Nx API and Electron outputs are scoped separately so restoring API build artifacts cannot restore an old desktop main bundle. The supervisor-only target is uncached until its transitive inputs have a complete independent dependency manifest.

### Windows native browser and result durability

A fresh Chrome installation has no Preferences file. Initialize the real profile with the shared Windows Chrome initializer before running the official extension checker. Host and managed bootstrap own machine policy; the ordinary Desktop runtime verifies that policy and waits for the official extension instead of writing the protected Policies registry. Keep Chrome launches within the original VM and reuse its existing browser process.

Exercise durable tool-result writes under the actual guest limited token. A 219-character receipt target passed path normalization but its longer temporary sibling failed in Windows FileStream, leaving tools executed without readable result files. Compact target-bound staging names passed both direct replacement and the normal write fence under elevated and limited guest tokens. Preserve atomic replacement, original ACLs, mutation fences and failed-write evidence; a successful host-side write or GetFullPath check does not prove the guest write path. Use a fresh product chat after repair and verify actual result reads and browser/computer behavior.


For original Mac disk resizing, qualify the file operation inside the actual
signed App Sandbox Host before touching the employee disk. Validate the result
with Apple's independent native reader and full Recovery/volume identity
comparison. A 1 GB increase overlaps the old Recovery extent; read from the
original immutable ASIF directory while appending new chunks. The ASIF metadata
chunk in the admitted image is `0xffffffff`, not an all-ones 64-bit sentinel.
Fixture success is separate from the canonical tool request, real guest APFS
growth, positive OS shutdown and subsequent normal application reopen.

When moving management UI into the shared renderer, exercise its actual Vite imports as well as the compatibility module compiler. A relative CommonJS file can pass an isolated bundle but fail browser HMR with a missing named export; use the canonical contract through the prepared ESM management dependency. Verify tab unmount and real authorization failures, and keep an unauthenticated component check distinct from signed-in acceptance.

## Private web development memory

`scripts/dev/start-private-dev-web.cjs` retains the existing three loopback ports and independent app/website/Desktop configurations, but initializes each Vite graph only when that surface receives its first connection. HTTP and HMR WebSockets use the same lazy TCP listener, and subsequent connections follow Vite restarts. Keep surface-specific roots, bases, proxy boundaries and dependency caches; sharing one process does not make unlike module graphs interchangeable. Reuse the registered development service rather than launching another copy. No idle eviction is performed: a loaded surface stays available to active sessions until a coordinated service restart. Verify a cold listener, concurrent first requests, source HMR, and a Vite restart with `node --test scripts/dev/lazy-vite-listener.test.cjs`. These fixture checks do not establish current installed adoption or a measured reduction for all live surfaces.
