# Aglit guidance

Before choosing a local checkout or SSH destination, verify [development environment identity](development-environment.md). Agle’s current local account is `allen`; the previous `/Users/admin` guest setup is historical.

This guide now lives in the [aglit-development-validation skill](../../skills/aglit-development-validation/SKILL.md). Its [maintained reference](../../skills/aglit-development-validation/references/guidance.md) preserves the detailed guidance.

Independent tasks can verify in parallel. Check host load before starting heavy work and reuse a healthy, compatible stack. If you need another instance, use separate ports and keep ownership explicit. Do not restart another task's service or change its routing. Capture proof from the exact background tab or device you used, and clean up only your own temporary resources.

## Fast Desktop iteration

Keep the existing signed sandbox Host, original VM, signed native helpers,
development account and profile for ordinary Desktop JavaScript changes. Reuse
the running development owner; do not start a second API against its profile or
ports. Host rebuilds and native signing belong to native changes and release
validation, not the renderer/API edit loop. npm-delivered Desktop releases retain
company signing without Apple notarization; Host and Store policies are separate.

### Per-edit loop

1. Identify the renderer, API or native owner and capture the exact error before
   changing it.
2. Edit only the affected component. Reuse the existing renderer HMR or supported
   reload of the owned API, preserving the signed helpers, account and profile.
3. Immediately exercise one actual changed action and inspect its visible result
   and owner logs. Fix the next observed failure without rerunning passed,
   unaffected steps.
4. Finish related fixes before the final signed native/full-setup acceptance
   required for the task. Pipeline and release packaging are additional checks;
   neither is the first functional check.

Use the supported entries and signed-guest boundary below. If the backend reload
adapter is missing, report that concrete gap; a full Host rebuild is not an
ordinary JavaScript iteration workaround.

Inside an existing macOS VM, `pnpm run dev` starts the guest-local source API,
renderer and local public web services in an isolated development profile. Open
`http://127.0.0.1:5174/` for the renderer; its sign-in page uses
`http://localhost:8788/`. This path uses the standalone API's local developer
scope and preserves the existing VM and employee runtime. Verify normal public
sign-in and native tool admission separately. On a physical Mac, the same
command retains the signed Host-owned development path below.

General Desktop source entries, with their development configuration (these do
not replace the Host-enrolled launcher):

```sh
pnpm run dev:lean
pnpm --dir packages/desktop-app run dev:web
pnpm --dir packages/desktop-app run dev:api
```

`dev:lean` selects the existing Desktop stack without native-helper bootstrap;
missing native artifacts fail explicitly. The other two commands are individual
service entries, not additional processes to run beside that stack. `dev:web`
serves Vite renderer HMR. `dev:api` starts the standalone `api/dev-server.ts`
watcher: router and first-party tool changes reload in place; service changes
reinitialize services. Normal Electron development instead bundles the embedded
API into a replacement JavaScript generation, through the [existing Electron watcher lifecycle](../../packages/desktop-app/scripts/DEV-ELECTRON.md). An `rs` on the
existing watcher requests that lifecycle. These are existing source-development
entries, not a command to replace an installed customer runtime or its account.

Live-stream React views and styles use renderer HMR. Shared publisher transport,
protocol and media-profile implementations live in
`packages/desktop-app/shared/remote-media/`; the renderer paths re-export them for
compatibility. Changes to that shared closure require the owned backend/native
JavaScript generation reload above because the persistent publisher bundles it.
The Electron watcher watches `shared/`, not the entire live-stream UI directory,
so a visual-only stream edit does not trigger a main/MCP rebuild. This source
boundary uses the Host-enrolled handoff below when launched by native Host.

For native Mac Host development, use the [Host-owned source loop](native-mac-development.md).
The signed development Host loads its private compiled controller and setup UI;
renderer edits reload the setup page and controller edits use normal Host
relaunch. The Host owns first setup and every VM lifecycle action. No existing
VM adapter or VM request file is required. Guest Desktop API HMR is a separate
boundary and must not be inferred from Host renderer reload.

The native launcher owns the Desktop
[watcher](../../packages/desktop-app/scripts/dev-electron-watcher.js) through its
guest adapter. It compiles immutable generations, stages them for the original
enrolled guest and waits for that guest's supervisor readiness before selection.
Mac source uses the read-only VM share and its one-time signed development
wrapper; Windows uses its registered native development envelope and protected
guest control. See [shared source development](native-development.md) and the
[Windows acceptance gates](native-windows-development.md). These implemented
boundaries require actual runtime verification. A packaged guest, compilation
or Host reload does not prove guest HMR or backend replacement. Preserve the
original signed helpers, account/profile, source admission and generation drain
guards. Never patch a live `host-builds/<hash>` directory.

The separate [local packaged guest producer](../../packages/desktop-app/controller-dev/local-packaged-customer-guest.cjs)
builds the production entry with `NODE_ENV=production`, runs `build:ui` plus the
API and Electron builders, and packages static assets into the signed app's
ASAR. This packaged guest provides **neither renderer nor API HMR**. Use it for
whole-journey and package acceptance, rather than the per-edit loop.

After tool-schema metadata changes, regenerate the interfaces and compile
`@aglit-ai/types` before rebuilding the API and Electron. Those consumers import
the compiled shared package; a fresh `tool-schemas.ts` alone can leave the
packaged approval metadata stale. Check the actual compiled `getToolSchema`
result for the changed action before signing another managed bundle.

### Development orchestration to implement

Use one development entry and four levels of change. These are implementation
targets, not measured guarantees for the current enrolled guest:

| Changed component | Required work | Warm edit target |
| --- | --- | --- |
| Renderer | Vite HMR in the existing window | Under 1 second |
| API route or tool handler | Replace the affected handler while retaining services | Under 3 seconds |
| Runtime service or provider | Build and select a new immutable JavaScript generation; drain existing owners | Under 10 seconds |
| Native helper, entitlement or runtime ABI | Rebuild the affected signed shell through its existing workflow | Separate native acceptance |

Host creates each development VM once. After enrollment, a Desktop-owned source
handoff must reuse that VM's original account and profile and start the existing
Desktop watcher. A generic development shell should keep its signed native
resources independent of VM-specific source paths. Admit the private source
workspace separately for the original owner; ordinary JavaScript edits, new
modules and schema edits must not require re-signing a native shell. Native
payload and dependency ABI changes still require their appropriate admission.

Reuse the existing Vite renderer and runtime-generation supervisor. The
standalone API watcher already separates handler reloads from service reloads;
its full service reload disposes native input and Codex computer providers, so
it cannot transparently reload active provider work. Use the existing readiness
and draining lifecycle for those changes. Keep compiler contexts and dependency
caches warm, and retain a single runtime owner per profile. Changing Host
UI/controller source should eventually reconnect to a stable VM owner rather
than suspend and resume the VM as part of each edit.

Setup, recovery and source iteration need separate entry paths through the same
product owners. Retry only the failed setup phase, expose its readable cause,
and retain completed downloads and provisioning. Check usable guest filesystem
capacity and upgrade staging requirements before installation. Increasing an
ASIF image's logical capacity does not establish that its main APFS filesystem
grew; preserve the original Recovery partition and VM identity.

Qualify this loop on each original physical development Mac with the same VM
identity before and after: show a renderer edit, a changed API/tool result, an
actual Codex response and a working computer action and stream. Record source
revision, native ABI, guest identity, reload duration and readiness failure in
one development status view. Native packaging and TestFlight acceptance follow
that product proof instead of serving as the per-edit loop.

Tool discovery does not preload a local embedding model or compute tool-sample
embeddings. Semantic memory search initializes its model only when requested.
The retired Aglit Chrome native-host copier and extension-ensure watcher are
removed; Codex owns the current browser bridge.

The legacy p1_model registry/testing tools, standalone Ollama bridges, agent-store
preview and voice-input emulation are retired. Keep current model connections,
managed model endpoints and proxy routing, plus shared agent archive import.

External ChatGPT Desktop configuration and dynamic suggested phrases are retired.
Default source and Electron startup do not warm Cartesia or import the retired
streaming-STT bridge; speech initializes when requested. Explicit opt-in voice
startup warmup remains supported.

Public remote MCP serving and external OAuth client registration are retired.
The Codex provider still requires its session-scoped local MCP bridge for app tools.
Myra, Photos tools, Bambu and external frame emission are retired; Myra task
definitions are removed during catalogue loading while historical runs remain.

Keyword-based skill/tool recommendation injection and the unused prompt tool catalogue
are retired. Keep saved/global skill storage and the asynchronous native Codex skill
exporters; Codex discovers their SKILL.md packages directly.

Embedded Electron BrowserView automation and its text-selection IPC are retired;
use the existing Codex browser integration. Legacy local Screen Vision/OCR and
experimental speech segmenters are retired. Startup extraction always skips vision
archives, including when the old vision opt-in environment flag is set.
Use the existing image-view path for image inputs. Voice/email approval replies
use deterministic keyword rules; ambiguous replies cannot grant approval and do
not invoke a hidden classifier chat.

### Standalone source SDK authorization

The standalone `dev:api` entry enables an OS-local operator for its isolated
`(Dev)` profile. Requests still require the private SDK credential and an actual
loopback peer. The profile must remain owned by the current OS user and must not
be writable by other users; its canonical IPC directory and discovery file must
remain private, owned and free of symlinks. Missing or invalid credentials return
401 even on routes with an optional OAuth alternative.

This entry grants access to that development profile, not an enrolled guest,
employee identity, managed device, production profile or model proxy. Enrolled
and managed runtimes retain their existing authorization. Environment flags,
routing IDs and HTTP headers cannot enable the source operator by themselves.

A successful SDK request does not prove model readiness. When the user requests
proxy-backed validation, use the existing approved proxy identity on its original
host through the canonical signed proxy helper. Verify native Codex discovery and
an actual completed response, then explicitly configure the source API's
`AGLIT_LOCAL_MODEL_PROXY_BASE_URL` and `AGLIT_PROXY_DUMMY_TOKEN`. The dummy value
selects the local signer; the signer's existing identity authenticates upstream.
Do not copy a private key, mint a fake registration or substitute personal OAuth.

Keep a task-owned diagnostic signer independent of the SSH connection, record its
PID and output, and stop it only after the exact chat's provider/tool work is
terminal. Native discovery and a health response alone do not establish chat
execution. Inspect the session provider config and correlate the real tool calls
with the signer requests. A standalone direct Codex account run still requires
the supported original Host-approved account handoff; it is not a proxy fallback.

### Explicit lean desktop preset

Use `pnpm run dev:lean` (or `node scripts/dev/dev.js --preset=lean`) when the
physical host also runs employee work. It keeps the desktop runtime API, renderer
and Electron, and explicitly disables public API/proxy, hosted web, Metro,
simulators, optional workspace/interface/public-chat watchers and native helper
builds and automatic VM/process cleanup, even when the shell inherited opt-ins. Windows also omits the optional
hosted web and public API services. This preserves desktop authentication and
does not change packaged managed runtime or browser ownership. Missing Electron
artifacts fail with an explicit bootstrap instruction instead of an implicit rebuild.
The tmux desktop child uses desktop `dev:lean` so its package script cannot
re-enable a duplicate public API stack. Hosted remote
web/mobile flows need the corresponding explicit full preset; lean is not proof
that those routes work.

On macOS/Linux, lean startup reuses the existing tmux owner. Without that owner,
occupied desktop ports cause a refusal, never automatic process or port cleanup.
Ask the original owner to release a stale stack through its supported lifecycle;
do not launch a second stack or stop unrelated services. Inspect the selection
without starting anything with
`node scripts/dev/dev.js --preset=lean --print-command-selection`.

## Pipeline compilation caches

Independent build commands start concurrently. The compatibility wrappers keep
owned process records and lower scheduling priority without a shared build lease
or finite slot queue. Standalone desktop `--build-only` / `--local-only` commands
use a stable external workspace per real source checkout; Pipeline keeps its
explicit isolated lane. Commands sharing the same mutable checkout/output still
coordinate ownership. Real rollout, shared-store mutation and destructive
maintenance retain their scoped protection.

### Latest relevant deployment source

Continuous delivery tracks the latest source affecting each target. Unrelated
repository commits do not move a pending deployment to a new SHA. Compare net
target inputs with the accepted deployed baseline before scheduling another
release; a verified no-op preserves the existing deployment. Missing or stale
baseline evidence keeps normal admission checks in force.

Coalesce only untouched queued work. Preserve active build children and their
receipts, then check relevance again before publication or device activation.
An old completed build cannot authorize a superseded source. Recovery requests
retain their exact original source and outcome rather than adopting a newer
commit silently.

Freshness applies before a publication begins. Once an activation starts, retain
its original running lease and record its actual receipt even if a later source
arrives. The Public API adapter admits its four sequential Worker uploads once
at the first write; it does not introduce a separate candidate-health or
WebSocket drain guarantee for the hosting platform.

Normal managed desktop updates start a separate generation and wait for health
before switching the stable listener. Live Codex invocations, terminal server
handles, connections and durable task owners retain the draining generation.
At the two-generation limit, another rollout waits. The native Host viewer may
reconnect during its own replacement while its guest remains running. Preserve
these lifecycle guards when changing build scheduling; the separate unmanaged
desktop restart path and explicit force cleanup do not share this drain contract.

```mermaid
flowchart LR
  Source[Verified forward source comparison] --> Scope[Latest relevant source per target]
  Scope --> Inputs{Deployed inputs changed?}
  Inputs -->|No| Keep[Keep accepted deployment]
  Inputs -->|Yes| Queue[Coalesce untouched queued work]
  Queue --> Build[Independent build and owned receipt]
  Build --> Fresh{Source still current for target?}
  Fresh -->|No| Preserve[Preserve superseded outcome]
  Fresh -->|Yes| Deploy[Scoped publication or device activation]
```

Pipeline builds and resource releases use an empty job-local Nx cache plus a
private persistent tier under `<artifact root>/cache/durable-nx-v1/<platform>-<arch>`.
Nx 22.7.1's native local cache deletes records after seven days regardless of its
capacity setting. The Pipeline tier uses Nx's supported HTTP cache protocol and
the original task input hashes; it has no age expiry. It evicts least-recently-used
entries only to enforce a 50 GiB capacity limit and 50 GiB free-space reserve.
The loopback server has a fresh per-job bearer token, validates successful archive
metadata and safe paths, admits immutable artifacts atomically and verifies byte
digests before restoration. It closes and removes the job-local duplicate cache
after execution. Unknown owners remain protected; proven dead owners release only
their own incomplete temporary writes. Cache startup/storage failures fall back to
compilation rather than blocking releases. The older `cache/nx` directory remains
intact during migration; do not delete another job's cache to manufacture a cold run.
Committed-source commands outside Pipeline keep their existing local cache policy.
Sparse task checkouts include `nx.json`; keep `scripts/build` available when using
Nx targets because the toolchain fingerprint is a shared input.

Web landing/app builds and public API compilation use explicit Nx targets. Public
API workspace generation and remote UI preparation still run before compilation.
Remote UI builds use a separate `desktop-app:build-remote-ui` target and
`dist-remote-access` output, then copy the result into the existing private staging
area. They cannot restore over a live desktop development bundle. Desktop named
inputs exclude dependency build outputs and caches to avoid invalidating themselves
when outputs are restored. Source, generated contracts, configuration, lockfile,
Node version, OS/architecture and relevant build environment values remain inputs.
Environment-file contents contribute only a digest; values are never logged.

Caching covers compilation only. Source freshness, release authorization, security
scans, signing and publication still execute through their existing boundaries.
Landing-page SEO generation runs after cache restoration so date-dependent metadata
stays current. The first build for new inputs remains cold; later jobs can restore
matching outputs. Local caches remain runner-owned and are not shared with untrusted
runners. To diagnose a cache issue, bypass Nx with `NX_SKIP_NX_CACHE=true` for the
specific authorized job rather than deleting all dependency/build state.

Pipeline uses the deployer's existing `--skip-startup-cleanup` option to avoid a
repeated registered-worktree census/cleanup on each release's critical path. This
previously cost roughly 9–10 seconds in measured API runs. Pipeline admission,
idle artifact retention and the deployer's independent disk/source/signing checks
remain active. Do not remove authentication, freshness or publication gates to
improve a timing result.

For retention proof, distinguish a controlled old-metadata diagnostic from an
actual historical baseline. A real completed remote-UI cache artifact restored
through Nx's native HTTP client after server restart into an empty local cache;
changed hashes missed and corrupted/invalid archives were rejected. Real Pipeline
first/warm runs must record HTTP cache hits as well as successful publication.

### Recovering blocked API and Pages pipelines

Public API and Pages use the same signed `resource-release` runner boundary.
Web cards become connected only after the native runner advertises their adapter;
production deployment policy remains a separate operator-controlled switch.
An uncertain Public API/Pages attempt exposes **Reconcile stopped web release**.
That read-only job checks the exact source, job, legacy and candidate paths plus
runner process/cwd ownership. An idle runner with no retained preparation can
release the old attempt as failed. Public API also admits a retained source-only
checkout: exact frozen Git revision, clean deploy inputs, no built Worker or Pages
output, no receipt/candidate, and a frozen deploy script that requires compilation
before publication. The checkout remains intact for audit. Missing/unknown
observations or other retained files keep it quarantined. Its prior publication remains explicitly unverified; recovery
never fabricates a success receipt or modifies traffic. A subsequent release is a
new operator request through Pipeline.

Flow: operator recovery request → existing job/revision/lease checks → signed
native read-only inspection → fresh bound evidence → failed attempt with original
audit history retained → new exact-source Pipeline release. Pages runs frozen
workspace installation/generation, cached web compilation and credential scanning
before reauthorizing and publishing the selected project.

When adopting resource recovery changes, refresh the independent
`pipeline-resource-inspector.cjs` listener as well as build/inventory listeners.
Its supported resource IDs must match the server claim filter before new jobs run;
otherwise an older inspector can claim a new resource and leave it waiting for
lease expiry. Preserve the failed/uncertain attempt while that lease drains.

## Desktop managed-data compilation boundary

The API shared-worker and Electron Node bundles use the same
`scripts/utils/desktop-managed-data.cjs` plugin and input-closure check. The server
team catalog remains server deployment data; desktop invitation logic uses the
existing identity-bound managed runtime profile and the pure team catalog builder.
Fresh customer builds do not require exporting private Pipeline workspaces. Both
compilers reject private workspace/registry bytes in their executable input closure;
do not solve a missing private workspace output by compiling it into the customer
app, externalizing the required invitation module, or replacing it with a stub.

Windows VBox final-installer cleanup requires the existing native resource
snapshot's exact `poweroff` state, not the UI's grouped non-running state. The
host must also observe closure of every guest UI relay it spawned, including
failed opens, after normal product detach and before recording cleanup or quit.
An uncertain owned relay remains a blocker; never clear it or stop the VM to
manufacture successful qualification.

Native desktop account composition imports the canonical shared vault source
directly from `host-setup-shared/src/native/local-account-vault`, matching the
host controller. The model-proxy package retains its compatibility export for
server consumers; it is not a desktop dependency or build prerequisite. Electron
cache inputs include the exact shared vault source. Existing frozen sources that
used the server re-export need the normal model-proxy workspace dependency context
and `pnpm --filter @aglit-ai/host-setup-shared run build:native`; no alias or stub
is required, and an already running native job can complete on its frozen source.

Same-host Windows employee restoration keeps its proved existing agent ID. A
current native-owner configuration receipt may bind the canonical `root-agent`;
normal activation still uses its one-use grant and rechecks that exact receipt.
Its request must match the preserved root's resolved name/provider/model and use
an empty prompt to preserve the code-owned prompt. The explicit `preservedRoot`
result never claims that requested prompt/name/model changes were applied. No
request accepts an agent ID, and ordinary fresh guests still create UUID agents.
Restore identity and durable work through the authorized original-host operator
before first app launch; never seed an installed checkpoint to skip activation,
copy old native/SDK authority, or treat restored employee data as fresh-customer
qualification proof.

Windows qualification maintenance can checkpoint a retained original Hyper-V
enrollment after a successful exact-UUID native query observes no VM object,
provided every Hyper-V worker/viewer is closed. The private checkpoint records
that distinct absence and requires it again before and after restoration; the
original enrollment, physical host/SID, app/source and file custody remain bound.
This proves neither disk deletion nor employee replacement ownership, and it
does not authorize execution through an external-work recovery hold. In
particular, Joe's explicit recovery hold remains an operator prerequisite; this
source support is no permission to act on that host. A new VBox guest still needs
its own genuine administrative replacement binding, and restored employee data
never counts as a fresh-customer acceptance result.
