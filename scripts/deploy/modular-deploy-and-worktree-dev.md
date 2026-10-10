# Modular deployment and persistent worktree development

## User goals and acceptance

1. Routine deployments reach a freshly verified healthy serving revision in under
   60 seconds on every authorized managed target, with changed-component builds,
   reusable verified artifacts and small transfers. Preserve active work, device
   identities, signing/capture continuity and rollback generations. Retain full-app
   upgrade fallback. Report cleanup separately from serving health.
2. Keep the shared development stack running for team testing. Worktrees use
   isolated ports, generated outputs and mutable dependencies, while starting only
   the services required by their changes. Reduce measured resource consumption
   with the same testing functionality. Old age alone never makes a dev server
   disposable. Stop only confirmed obsolete build/deploy workers or orphans;
   coordinate intentional dev-stack replacement.

The first goal is active; the second is an additional required workstream, not
permission to shut down development to make deployment numbers look better.
No test or formatter tooling is to be restored.

Desktop dev startup preserves explicit `AGLIT_DEV_WITH_{ELECTRON,API,PUBLIC_API}`
and `AGLIT_DEV_WATCH_{WORKSPACES,INTERFACES,PUBLIC_CHAT,WEB_APP}` choices over
shared and package `.env` defaults. Unspecified choices still use those files.
This applies on the next intentional startup; existing shared sessions stay up.
Credential precedence and development user-data isolation are unchanged.

### Parallel Vite worktrees

Vite already supports parallel renderer sessions: its config binds source/env and
`.cache/vite/<surface>` to the selected checkout, with explicit strict ports.
Launch Vite from each intended package/worktree with distinct
`AGLIT_LOCAL_DESKTOP_VITE_PORT`, `AGLIT_LOCAL_APP_VITE_PORT` or
`AGLIT_LOCAL_WEB_VITE_PORT`. Existing `VITE_*_PORT` aliases are supported. Set the
matching API/proxy origins deliberately; a renderer can intentionally use the
shared backend, but that does not validate a different worktree's API changes.

The complete desktop orchestrator retains its single-owner guard; use the
package's Vite entrypoint for parallel UI work rather than another whole dev stack.
The desktop orchestrator now uses the same port resolver for service and Electron
wait commands, preserves explicit desktop/app port choices across env loading,
and skips automatic native/Electron bootstrap when Electron is explicitly disabled
(unless bootstrap is explicitly forced). These fixes do not create additional
canonical proxy owners or silently attach a parallel UI to another API revision.

## Intended boundaries

```mermaid
flowchart LR
  Source[Reviewed component inputs] --> Build[Changed component build]
  Build --> Cache[Verified immutable artifact]
  Cache --> Stage[Host transfer and guest stage]
  Stage --> Gates[Identity, signing, capture and health gates]
  Gates --> Serving[Verified serving revision]
  Serving --> Retirement[Preserved live work and deferred retirement]
```

The stable controller, capture/publisher, native dependencies, API, UI, workspaces,
action tools and extension need independent dependency/input manifests. An omitted
component must match an attested installed baseline. A compiler-only target is not
an independently deployable service. Existing full-app upgrades remain available.

Persistent dev should retain one canonical shared stack per host. Worktrees add
only their required UI/API/worker components, with explicit ports and source/output
ownership. Native/control-plane changes still need a dedicated matching runtime.
Do not share writable node_modules, silently reuse a different API revision, or
point a worktree UI at a different backend without making that choice explicit.

## Adapter-only payload reuse

`--reuse-managed-fast-payload --managed-unpacked-runtime-only --skip-checks`
uses a previously prepared macOS sealed payload without compiling or installing
source dependencies. `AGLIT_DEPLOY_SOURCE_REVISION=<commit>` pins its app revision;
the executing clean checkout supplies the separately reviewed deploy tooling.
Without that variable the app revision must match the executing checkout.

The receipt must match app revision, check mode, UI mode, fingerprint and covered
changed-file paths. The bundle must pass strict deep Developer ID verification
and packaged SDK/types checks. Missing, unsigned, mismatched or incomplete payloads
fail rather than trigger compilation or guest signing. This path no longer
requires local SDK/types dist trees; it verifies the immutable packaged closure.
Normal managed preparation retains its existing full-build fallback.

Adapter-only execution verifies the receipt and sealed bundle before selecting
`--sealed-payload-only` deployer preflight. That preflight retains registered SSH
and managed device identity checks, with an 8 GiB system disk reserve, but needs
no local signing private key, source dependency walk/install or full-history
fetch. Source preparation retains its existing signing and 16/25 GiB disk budgets.
The requested check mode must match the prepared receipt; adapter-only execution
does not run source checks or silently substitute a weaker receipt. Incompatible
full-bundle/rebuild flags are rejected before deployment work.

Real Miki readiness-only preflight completed in 0.788 seconds in the dependency-free
owning worktree. Separately, real strict sealed-payload/SDK/types verification
completed in 7.918 seconds. Neither is a complete deployment timing, and neither
activated or restarted Miki's runtime. Full rollout remains subject to
the shared build lease and guest signing/identity/capture/extension/promotion gates.

Run cleanup before compilation and keep the shared deploy lock through rollout.
Memory headroom does not block admission. Worker caps and lower build priority
remain in effect. Record both app and deploy-tooling revisions in benchmark evidence.

## Measured progress: October 9, 2026

- Reviewed artifact revision: `059991468ab09ccffcba2fc13812e7270e8b46c0`.
- Full signed local macOS artifact preparation: 218.565 seconds. Strict deep
  Developer ID verification passed. Peak process-tree summed RSS: 2,370,502,656
  bytes. Kernel pressure stayed normal; sampled swap occupancy fell 16 MiB.
- Agle adapter-only rollout reused that sealed payload without compilation.
  Invocation to promotion: 103.808 seconds. Total command: 290.804 seconds.
  Host adapter: 279.4 seconds; guest adapter: 231.735 seconds. Peak local deploy
  tree summed RSS: 377,798,656 bytes. This excludes serving and dev processes.
- Fresh authenticated serving verification matched revision/fingerprint on
  `deploy-20261009-151318-dev-base`, with both endpoints healthy and capture ready.
  Controller PID 82873 and publisher PID 83306 were preserved. Old-generation
  cleanup remained pending; user-facing stream/message canary was not performed.
- Restored persistent dev at ports 5174 and 6173 returned HTTP 200; update feed
  listened on 5500. One subsequent sample of both dev trees measured 2,479,931,392
  bytes summed RSS across 36 processes and 3.4% summed CPU. This is a sample,
  not a settled physical-footprint or load benchmark. Summed RSS double-counts
  shared mappings; swap occupancy is not swap-in/out activity.
- Cleanup scope resolves the main checkout from Git's common directory, so
  temporary launch worktrees do not exclude project sibling checkouts. Three old,
  merged, clean, inactive worktrees were removed across bounded cleanup runs.
  Native references, dirty/unmerged/locked work, signing artifacts and required
  generations remain protected. Cleanup precedes compilation.

Only Agle has fresh rollout/serving evidence in this workstream. Eglit, Milly,
Iris, Mike, Miki and Brian still require target-specific readiness, benchmarks
and fresh serving verification. Lucas remains rollout-disabled.

Miki's next adapter-only attempt used deploy tooling `dcd0368c2` and app revision
`059991468ab0`, with the signed receipt's frozen changed-file graph. Fresh preflight
found the ancestor revision `890afceeb356`, both generation endpoints healthy and
capture ready. Cleanup ran first in 12.393 seconds and preserved all 157 registered
worktrees. Memory admission then waited 30 seconds and exited 75 before starting
the rollout child: available memory was 3,179 MiB against a 3,456 MiB requirement,
with macOS warning pressure. Total attempt: 43.171 seconds; Miki was not changed.
CPU was mostly idle in the samples. This is an admission failure, not a deploy
timing or proof of target failure. Existing dev and serving processes stayed up.

Mac HTTP payload construction now appends workspaces, action tools and the sealed
extension directly under their existing guest archive names, instead of copying
them into the source app and deleting them afterward. The selected resource trees
occupied 66,188 KiB in the current artifact. Focused old/new archive extraction
matched bytes, permissions, empty directories and symlink behavior in both host
adapters; sealed-source contents remained unchanged. Actual host timing savings
still require a fresh deployment; this does not reduce transferred component bytes.

## Runtime-delta signing

Runtime-delta sealing tries an outer-only Developer ID seal after native hashes
are refreshed. It accepts the result only after strict deep verification and
expected Developer ID/team checks. If nested code is invalid, it retains the full
deep-signing path, refreshes final native hashes and reseals/verifies the app.
Ordinary full-bundle signing keeps its previous behavior. No signature,
identity, capture or extension gate is skipped.

Real Developer ID fixture validation exercised the actual signing function:
resource-only updates used one outer signing pass and preserved nested native
bytes; invalid nested signatures took the deep fallback. Both passed strict deep
verification. Wrong-team metadata and a forced final verification failure were
rejected. These were small disposable app fixtures, not a full release benchmark.
The historical full artifact spent 22.0 seconds on its deep signing pass and
8.4 seconds on the initial expected-to-fail verification after resource overlay.
Those are optimization opportunities, not measured savings for the new path.
Fleet rollout and full-payload timing remain required.

## Guest preflight transport

The Mac VM preflight verifies the same guest SSH transport used by deployment
commands, after checking the running VM and persistent launcher. It no longer
tries Tart's vsock exec socket first, which could spend the default 60-second
metadata deadline before reaching a healthy SSH guest. Missing/stopped VMs,
missing launchers and unavailable guest SSH still fail without starting,
restarting or repairing a live VM.

Fresh October 9 reads verified Mike, Milly and Brian on ancestor app revision
`890afceeb356`, with exact device identity, matching main/remote generation IDs,
clean build metadata and capture ready. Mike's Tart exec control socket failed;
the authenticated status read through guest SSH completed in under one second.
These are baseline checks, not new rollout or user-tool acceptance evidence.
Mike and Milly retain pending cleanup receipts; Brian's receipt was complete.
Evidence: `/private/tmp/aglit-{mike-serving-ssh-before,milly-serving-before,brian-serving-before}-20261009.json`.

## Physical host and guest memory evidence

Use `node scripts/dev/sample-host-guest-memory.js --host user@physical-host`
for one bounded pair of macOS host/guest measurements (15 seconds by default;
`--interval-ms` accepts 1–60 seconds). It reads VM counters and memory/pressure
totals over existing SSH, reports interval swap/pageout byte rates, and rejects
missing metrics. Counter resets produce null rates, not negative or zero activity.
It starts no servers and does not purge memory, stop processes or change VMs.

On Agle's physical host, hardware RAM is 16 GiB and the running `dev-base` VM is
allocated 14 GiB (`Memory: 14336`, eight vCPUs). Both host and guest reported
macOS warning pressure. The Virtualization XPC's vmmap physical-footprint counter
was 14 GiB; that counter is not a resident-RAM measurement and can account for
compressed/paged memory. Do not add it to summed process RSS.

In the first 15.265-second window, physical-host swap occupancy increased from
8,232.19 to 8,309.31 MiB, with 5.576 MiB/s swap-out and 0.372 MiB/s swap-in.
The guest held 1,715.19 MiB swap occupancy, with zero swap-out and 0.004 MiB/s
swap-in. A second 15.24-second window using the reusable sampler showed zero
swap-out and 0.287 MiB/s swap-in on the host. Paging is bursty; neither window
establishes a sustained rate or an exact cause/duration for earlier deploy delays.
Guest-only samples miss this physical-host pressure.

A fresh non-force supervisor reap retained both old Agle generations and preserved
the active generation. The exact retention blocker is not exposed in current
status; zero pins alone is insufficient proof of retirement safety. No forced
retirement, VM resize/restart, app termination or dev-stack shutdown occurred.
Any future VM sizing change needs measured workload headroom and coordinated
maintenance; lowering guest RAM blindly may move paging into the guest.

Evidence: `/private/tmp/aglit-host-guest-memory-sample-20261009.json`,
`/private/tmp/aglit-host-guest-reusable-sample-20261009.json` and
`/private/tmp/aglit-local-safe-reap-20261009.json`.

## Deferred cleanup receipts and Windows baseline

A fresh authenticated Eglit observation found an active `890afceeb356` build
with matching main/remote generation IDs. Its capture flag was false; the legacy
Windows implementation does not maintain that Darwin-oriented flag, so this
was not proof of failed capture.
Its cleanup receipt still reported pending after every retired generation ID
had entered the verified list. This is baseline evidence, not a new rollout.
The periodic reaper now completes such receipts after checking each canonical
retirement record and re-verifying active routing. It rechecks active generation,
receipt identity, promotion/shutdown state and retirement proofs after the probe,
then persists completion durably. Live or unverified owners remain pending.
The normal ten-second reaper drives this recovery without another promotion;
this does not yet separate serving latency from the deploy request's drain wait.

The trusted Eglit host has an existing source manifest/dependencies, but neither
of the two inspected release-resource paths contained an app.asar baseline.
The Windows full-bundle fallback remains unimplemented in the unified deploy
entrypoint. Company hosts still receive artifacts only. Evidence is in
`/private/tmp/aglit-eglit-serving-inventory-20261009.json`; no Windows source
sync, build, app activation or task interruption occurred during this observation.

Iris initially rejected a stale SDK profile. Retrying with the existing runtime
profile authenticated successfully without copying or changing credentials.
Fresh main/remote health identified the same `890afceeb356` build and exact
active generation; its cleanup receipt was complete, but capture readiness was
also false under that legacy implementation, leaving actual capture unverified.
Its company host had no source manifest/dependencies at the inspected
trusted-build path. Evidence:
`/private/tmp/aglit-iris-serving-inventory-profile-retry-20261009.json`.

## Serving completion protocol

The private loopback deployment OpenAPI contract lives in
`packages/types/schema/deployment-control.openapi.yaml`; generate its types with
`node scripts/sync/sync-deployment-control-api.js` (also part of types interface
generation). It is intentionally separate from public/remote proxy clients.

A controller advertising `servingDeploymentCompletionVersion: 1` accepts
`completion: "serving"` on the existing authenticated promote endpoint. Omitted
completion or `"cleanup"` preserves the synchronous retirement gate. Prepare
requests reject completion and all lifecycle requests reject unknown fields.
After publisher reconciliation, serving mode checks candidate execution/routing,
capture-owner readiness, stable routing and the live main endpoint's exact
generation/commit/fingerprint against the immutable bundle. It persists a
generation-bound `deployServing` proof before returning. Unready capture or
publisher, identity drift, active-generation replacement and failed durability
remain failures. This proof never changes the independent cleanup receipt or
authorizes deletion of an old owner.

The normal reaper completes pending cleanup after verified retirement and live
routing checks. Publisher reconciliation is awaited before serving completion;
the request does not leave promotion work running when a controller handoff
starts. Both Mac adapters negotiate this capability from authenticated status and
request serving completion only on supporting controllers. They read the expected
commit/fingerprint before the staged path is consumed, then require the fresh
persisted proof, exact main/remote endpoint identities and a second authenticated
snapshot retaining the same owner. A timeout can recover through that evidence;
arbitrary HTTP errors and explicit serving rejection remain failures. Promotion
is submitted at most once. Older controllers retain the completed-cleanup gate.

While cleanup is pending, the adapter preserves existing retention markers and
rollback owners. It does not forge a completed receipt or authorize generation
deletion. The supervisor's normal reaper owns retirement and completion. Fresh
signed artifacts and per-device serving/resource measurements remain required;
these source changes alone establish no measured deploy-time reduction.

## Read-only list streams and retirement

A fresh authenticated Agle drain observation reported zero provider invocations,
WebRTC sessions, unknown provider linkages and active task runs in both retained
draining generations. That narrows diagnosis but does not prove which supervisor
connection or ownership gate retained them. Evidence:
`/private/tmp/aglit-local-generation-drain-counts-20261009.json`.

The supervisor now tracks confirmed HTTP 200 `text/event-stream` responses for
GET `/chats/active` (including its remote-access API prefix). After the ordinary
grace/provider/peer/pin gates, it ends those list streams only when all remaining
connections belong to that list and the promoted generation is healthy. The UI
already reconnects list subscriptions and retains the last snapshot meanwhile.
Other HTTP requests, provider streams, session-event streams and WebSockets
still finish naturally. Stream ownership survives controller service adoption;
response finish/close releases tracking idempotently. Native retirement retains
its existing ownership and deletion checks.

Focused execution covered the actual proxy with temporary owned HTTP listeners,
actual reaper retention gates and classifier exclusions. Temporary listeners and
sockets were closed. No production process was stopped, and no live RAM saving
or old-generation retirement is claimed before deployment and fresh measurement.

## Windows serving capture proof and build capacity

The legacy Windows helper-readiness method returned without capturing a frame;
its false generation capture flag did not establish capture failure. Windows
readiness now takes one native display PNG through the existing bounded
CopyFromScreen fallback in the serving interactive runtime. Permission, native
capture failure, empty/wrong-format output and timeout reject readiness. The
readiness route requires a loopback transport peer, actual Host and client-visible
host; forwarding claims cannot authorize native capture. The native child retains
its ten-second watchdog and temporary-file cleanup. The
supervisor probes the exact generation and marks readiness only after success;
serving completion still requires endpoint/build identity and publisher checks.
This does not replace post-deploy WebRTC/input/product QA.

A bounded trusted Windows host inventory found no full or fast resource artifact
in the four supported/known release paths, including plain-file app baselines.
Available physical memory was 4,704,174,080 bytes (4.38 GiB) on a 34,191,163,392-byte
host, below the normal 20% reserve plus 2 GiB finite-build budget. No source was
synced, existing checkout modified, VM resized or Windows build started. Evidence:
`/private/tmp/aglit-windows-artifact-inventory-20261009.json`.
The Windows installer now negotiates serving completion from authenticated
controller status. Supporting controllers must return a fresh durable proof
matching the exact generation, installed/live commit and fingerprint, native
capture readiness and both endpoint identities. A second authenticated snapshot
must retain the controller, runtime and proof. The installer submits promotion
once, rejects uncertain transport failures without replay, and records serving
completion independently of pending cleanup. Legacy controllers retain their
existing exact cleanup-error recovery and do not receive the new request field.

Native Windows PowerShell parsed the full installer and executed the actual two
adapter functions against mocked requests in 21 focused scenarios. Coverage
included legacy cleanup recovery, malformed readiness, stale/mismatched proof,
wrong builds, endpoint/controller ownership changes and transport rejection;
each submitted at most one promotion. Missing SDK credentials failed before
control requests. No installer or native app was started. The temporary harness
was removed, including two exact owned SSH stdin readers left by an earlier
transport timeout. Evidence:
`/private/tmp/aglit-windows-serving-adapter-validation-20261009.json`.

Fresh signed/native builds and actual device capture and deployment measurements
remain outstanding; focused adapter execution is not a deploy-time benchmark.

## Complete Windows native upgrade fallback

The full managed entrypoint now accepts a complete native `win-unpacked` artifact
through `AGLIT_MANAGED_WINDOWS_FULL_APP_PATH` (default: the release directory's
`win-unpacked`). It requires a clean build of the exact requested commit, x64 PE
application/Node executables and required shell/runtime files. Compiled-file
hashes and the recomputed build fingerprint must agree with `build-info.json`.
A bounded streaming
inventory hashes the complete artifact and rejects links, Windows path collisions,
private environment/provider-home paths and unsafe names. Missing native artifacts
fail explicitly; the deployer does not build Windows releases on a Mac or sync
source to company hosts.

The transport adds an explicit `--full-app-bundle` mode and carries the receipt
SHA-256 separately through the host runner and guest payload. The guest checks
archive paths/types before extraction, verifies the exact receipt and every file,
and stages incoming resources without cloning or repairing them from the old
generation. The new executable/DLLs also come from the incoming bundle; copied
outer bytes are verified before promotion. Read/execute ACLs apply only to the
private candidate. Existing controller, interactive-session, native-helper,
serving-identity and ownership gates still apply. Full mode rejects runtime-only
and repair-payload combinations and requires an existing generation supervisor;
it is an upgrade path, not an unguarded bootstrap or maintenance bypass.

Focused checks exercised the actual full-payload entrypoint for Windows-only,
Windows/Linux and Windows/Mac selections and the actual Bash config builder.
Native Windows PowerShell parsed the complete installer/runner, rejected tampered,
missing, extra, wrong-receipt and traversal fixtures, preserved the mode/hash
arguments and executed the actual extraction/native-shell staging blocks. A
distinct old executable and old-only DLL were not reused. The checks used
disposable fixtures, ran no native app executable and removed owned remote files
and directories. The existing 21 serving-adapter scenarios still passed. Evidence:
`/private/tmp/aglit-full-windows-native-validation-20261009.json` and
`/private/tmp/aglit-full-windows-fixture-20261009.json`.

No real complete Windows release artifact was available for activation. Cold
upgrade/product QA, actual bundle size, runtime capture and per-device timing
remain unverified; fixture staging does not establish a successful fleet rollout.

## Bounded worktree status checks

Merged-worktree cleanup now asks Git to collapse untracked directories instead
of enumerating every untracked descendant. Any untracked directory still blocks
removal, as do tracked/staged changes. Ignored-content protection, fresh native
activity checks and the final non-force Git removal remain unchanged.

A read-only paired measurement across 153 registrations reached 22 status checks:
full untracked enumeration took 4.164 seconds, collapsed enumeration 1.435 seconds
(a 2.729-second reduction in that phase). Six disposable Git fixtures covered
clean, nested untracked, ignored-only, modified, staged and deleted content.
This measures the cleanup phase, not complete deployment or fleet latency.
Evidence: `/private/tmp/aglit-worktree-status-validation-20261009.json`.

## Next measurements and implementation

- Mac phase events identify payload creation, baseline/preflight, guest staging,
  promotion, controller preparation and launcher maintenance. Events contain only
  phase names, timestamps, durations and outcome, never operation arguments.
- Separate the 120-second old-generation drain wait from verified serving latency
  without clearing cleanup receipts or terminating providers. Recover only an
  exact requested generation after fresh identity/build/endpoint/capture proof;
  arbitrary errors must remain failures. Preserve the bounded original candidate
  readiness deadline when changing client observation behavior.
- Use phase evidence to remove repeated setup and unchanged component bytes.
  Do not weaken signature, native provenance, capture or extension gates.
- Measure steady dev physical footprint and bounded swap-in/out rates with the
  shared stack and worktrees running. Make component selection honor explicit
  operator settings and avoid redundant whole-workspace/native rebuilds.
- Benchmark API-only, UI-only, tool-only and control-plane changes separately on
  all enabled targets; report warm and cold preparation plus full-upgrade fallback.

Evidence logs are local to the owning Codex task, including
`/private/tmp/aglit-artifact-build-cleaned-retry-20261009.{log,jsonl}`,
`/private/tmp/aglit-agle-adapter-rollout-retry-20261009.{log,jsonl}` and
`/private/tmp/aglit-agle-serving-proof-20261009.json`. They are not committed
build outputs and do not constitute proof for other devices.

The stopped Miki attempt is recorded in
`/private/tmp/aglit-miki-adapter-rollout-20261009.{log,jsonl}`; its preceding fresh
serving snapshot is `/private/tmp/aglit-miki-serving-before-20261009.json`.

## Reuse verified Codex packages in the physical-host cache

Mac runtime-delta uploads previously resent the complete Codex wrapper and native
packages on every rollout. The October 9 artifact allocated roughly 316 MiB under
its OpenAI package directory. Uploads now compare each candidate package with the
actual locked physical-host cache using SHA-256 of file contents, paths, modes and
sizes. A matching package is omitted from the uplink; its complete existing bytes
remain in the host payload used for guest staging and normal signing checks.

Missing, changed, linked, oversized, unreadable or unstable components are uploaded
through the existing path. Hashing has a five-second deadline, a 512-entry limit
and a one-GiB limit; the optional SSH check has a 15-second outer deadline. This
does not skip guest capture, extension, identity, signing or serving checks.

The real sealed native Codex package hashed locally in 0.31 seconds. A read-only
comparison with Milly's actual completed host cache matched in 0.784 seconds, and
the extracted upload-selection function selected reuse against that cache. Five
temporary identity scenarios covered identical bytes, content changes, extra files,
mode changes and links. This proves component reuse eligibility; a subsequent
complete rollout still needs measurement before claiming a deploy-time saving.

## Windows post-install guest authentication

The installer and post-install Anywhere Access checks now use the same canonical
PowerShell Direct credential resolver. The probe exposes a credential-only mode
that returns the authenticated account name without SDK tokens or credentials.
The adapter resolves once before checking the runtime-owned SDK config and tunnel,
rather than repeatedly using a rejected preferred provisioning account. Unknown
accounts or failed authentication still fail verification.

October 9 live Eglit validation selected `User` after the preferred `aglit` login
failed. Fresh native capture, both endpoints, the durable ec8d52 serving receipt,
VM Anywhere Access and the public device alias passed. The previous adapter was
stopped only during redundant post-install credential retries after installer
success; its 475.153-second elapsed time is not a natural successful-command
benchmark. Iris is using the already authenticated account for this rollout.
The native corrected build compiled in 8.8 seconds but prepared its payload in
94.3 seconds; Iris uploaded 257,160,891 bytes in 114 seconds. These measurements
leave payload preparation, repeated unchanged components and transfer as open
work for the sub-minute goal. No fleet sub-minute result is established.
