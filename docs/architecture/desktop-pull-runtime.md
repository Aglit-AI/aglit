# GitHub desktop runtime updates

The signed host package owns VM start/stop, enrollment and display. The VM owns
the AI application and its processes. Routine application updates fetch prebuilt
minified production files from GitHub; they do not run a dev server, dependency
installation, native rebuild, packaging, signing or notarization on the device.
Downloadable-host packaging/profile integration stays with that task's owner.
This change provides the runtime transport boundary, not a smaller replacement
host installer or proof that the downloadable installer is ready. Existing
managed MCP admission requires a managed employee identity. Anonymous customer
guest readiness still needs a separate local OS-principal canary wired to the
signed installer enrollment; no login/identity gate is bypassed by this draft.

```mermaid
flowchart LR
  Source[Reviewed application commit] --> Build[Compile and minify once]
  Build --> Candidate[Signed files on GitHub candidate branch]
  Candidate --> Canary[Authorized Pipeline canary]
  Canary --> Promotion[Selected devices or separate approved production branch]
  Promotion --> Fetch[VM shallow Git fetch]
  Fetch --> Verify[Signature / hashes / native compatibility]
  Verify --> Stage[Immutable private runtime directory]
  Stage --> Switch[Supervisor verifies and switches generation]
  Switch --> Retain[Active work and one rollback generation]
```

## User interface and local connection

Outside first-run VM/account setup, the host opens the existing Aglit application
UI through an authenticated private connection to its original local VM. There
is no separate everyday host-controller dashboard or fork of the product UI.
VM start/stop/recovery may remain in a small tray/menu or existing settings.
The VM serves the installed production UI/assets locally; the host does not need
the public cloud endpoint or an Aglit login to open it. This local path must retain
origin-scoped credentials, session isolation and guest/owner admission.
After installation, local UI and VM control must work without internet. Cloud
models, external sites, provider login/refresh and fetching a new GitHub release
still need their network destinations. A network outage retains the installed
verified code and does not prevent local startup. Actual offline/local UI proof
remains part of the downloadable installer acceptance.

## Production Git layout

Each platform/architecture/native baseline needs its own branch, for example
`runtime-production/darwin/arm64/<baseline-id>` in the public compiled-release
repository. Git contains only `package.json`, `runtime-release.json`, `dist/`
and the required compiled `dist-electron/{desktop-app,public-api,types}/` closure. It never contains monorepo source, source maps,
node_modules, native binaries, keys, environment files or user profiles. Branch
names and the repository are installation-time configuration, not user inputs.

An Ed25519 signature authenticates the manifest's complete file list, lengths,
hashes, application source SHA and native compatibility fingerprint. The public
key is compiled into the installed supervisor. Git transport and a Git ref do
not grant execution authority. The manifest cannot replace that trusted key.

Release admission confines the tree to the supervisor’s original private OS
profile, checks actual ownership/permissions and refuses hardlinked code. File
reads use held descriptors and compare named/held identity before and after reading.
The supervisor holds root/manifest/package/entry descriptors and rechecks custody
immediately before process creation. These controls isolate other OS principals;
they do not claim to constrain a malicious process already running as the same
authorized OS principal.

A Git fetch rather than an in-place pull keeps serving files immutable. Git
reuses existing blobs and transfers its normal deltas. The guest reads all blobs
through one bounded batch process, verifies every file, stages a new directory,
and then switches through the existing readiness/routing/MCP/capture/publisher
and serving-proof gates. Invalid code leaves the current generation serving.
The stable publisher/controller and native dependencies stay installed once.
Old work drains through the existing supervisor policy; it is never forcibly
terminated to satisfy a timing claim.

The runtime is minified. Aggressive obfuscation is deferred: it can destabilize
reflection/IPC and disrupt Git compression. Minification does not provide source
secrecy. The intermediate `.runtime.gz` is local CI/offline packaging; online
updates fetch individual compiled Git blobs, not a gzip archive.

## Enrollment and Pipeline

One authorized native installer release must first enroll the supervisor and key:

- `AGLIT_RUNTIME_RELEASE_PUBLIC_KEY`: Ed25519 PEM public key.
- `AGLIT_BUILD_RUNTIME_RELEASE=1`: the native API minification preset.
- `AGLIT_RUNTIME_RELEASE_FEED_URL`: GitHub HTTPS repository plus branch fragment.

The existing runner defaults to `runtimeRelease: null`. Example opt-in settings:

```json
{
  "runtimeRelease": {
    "baselineRoot": "/absolute/verified-native-resources/app.asar.unpacked",
    "signingKeyPath": "/absolute/protected/runtime-release-key.pem",
    "feedUrl": "https://github.com/Aglit-AI/desktop-app-release.git#runtime-production/darwin/arm64/BASELINE"
  }
}
```

The repository/branch is illustrative; creating or advancing a production branch
requires the normal explicit release authorization. CI requires a protected,
noninteractive GitHub writer via `GIT_ASKPASS`; guests need only public read access.
No credentials are embedded in a URL or copied to a guest. The guest baseline
must supply a real noninteractive Git executable and its HTTPS transport on PATH.
Do not install the macOS Command Line Tools merely for Git: use a minimal portable
Git dependency in the VM image. This prerequisite still needs installer wiring
and size qualification by the downloadable task owner.

Compatible source changes use the finite JS/UI build queue and skip the installer
signing lease. The source classifier and compiled native/controller fingerprints
reject dependency, native, supervisor or profile changes; those use a full native
release. Pipeline and final packaging share one classifier, including native
source/entitlement formats and explicit host/helper/control-schema boundaries.
Provider and ordinary product UI edits remain eligible when the compiled native
controller/publisher bytes are unchanged. Cold CI dependency/shared-package work still counts toward deploy time.

Build publishes an immutable candidate branch containing signed compiled files
and seals a version-3 receipt. Canary/Promote retain existing job authorization,
QA/time holds, original physical device identity and exact selected devices.
The local SDK-authenticated supervisor fetches the receipt's exact Git commit
from the enrolled repository and obtains fresh serving proof. No public API or
R2 runtime endpoint is needed.

Automatic guest polling checks the enrolled production branch every 30 seconds.
Failed/incompatible/older releases defer with backoff. Shutdown aborts the owned
fetch loop. `publishRuntimePointer` is a separate authorized channel action; it
requires the candidate to directly follow the exact approved prior commit and
uses an ordinary fast-forward push with readback. Targeted fleet jobs never
advance a global branch as a side effect.

## Footprint and unfinished acceptance

Application files are bounded to 128 MiB expanded and 12,000 files; the Git cache
has a 384 MiB ceiling and is pruned after a changed release. Native dependencies
are linked from the installed baseline. Windows runtime admission is currently
disabled until a native ACL/reparse/held-handle custody implementation is qualified;
Windows continues through the native installer path. Retired runtime directories are deleted only after their process references
are gone, preserving active/draining and rollback generations. A fetch claim records its exact PID and nonce; only a proven dead owner is
replaced after a crash. Before fetching, the supervisor reclaims verified abandoned
code older than ten minutes only when its state and process snapshot retain no
references. Unknown directories or ownership remain deferred for inspection.
There is no watcher, development server or extra always-running updater process.

The target is 1–2 minutes from approved production branch advancement to fresh
serving proof on every reachable VM. Source/fixture checks are not fleet timing
proof. Required acceptance remains: actual warm build/fetch/switch measurements,
transfer bytes, peak memory and disk on Mac and Windows; cold restart and rollback;
Console connection/stream/input/AI tool proof; an in-flight chat surviving the
switch; and integration with the downloadable task's host/guest installer.
Native enrollment and native upgrades are separate from routine code updates.
Existing Electron readiness allowances can exceed three minutes on a loaded VM.
Request deadlines preserve those safety windows; they do not establish a faster
startup. If measured generation startup dominates after transfer/packaging is
removed, the next change must reduce the guest startup graph or separate a lighter
production API process from Electron. This draft does not implement that split.


### Customer VM service ownership

The native customer composition supplies `customerGuestServiceFactory` to the
stable runtime supervisor. The factory must verify the sealed original guest OS
owner, selected model/account receipts and registered local agent; flags and
claimed IDs do not grant access. It must bound startup and release any acquired
endpoints when its abort signal fires.

The supervisor starts that service after acquiring its singleton listeners.
Read-only standby controllers cannot start it. Runtime generation replacement,
draining, rollback and guarded in-process controller adoption preserve one
model/browser service owner. Final supervisor shutdown closes it, including a
service that finishes startup while shutdown is in progress. Only the admitted
loopback model URL and dummy token enter generation environments; omitted values
clear inherited settings. Customer deployments use the verified installation
agent for the existing private SDK read-only MCP probe, and recheck ownership and
selection after the probe. Managed workspace canary selection is unchanged.
Customer public tunnels require explicit native composition opt-in.

This supervisor boundary is source implementation, not customer VM acceptance.
The downloadable installer owner must supply the native factory, enroll the
signed GitHub release baseline and verify two actual generations on the original
guest. A dedicated thin host workspace package is being implemented by that
owner; the previously reviewed customer build remains a desktop-app variant.


The native factory receives a closed worker capability: `getSelectedRuntime()`
returns the actual selected generation/source, and `acquireRuntimeWorker()` takes
no caller inputs. Its lease exposes only that identity, verified worker exports,
the same-release Gemini child path, custody assertion and idempotent release.
The loader compiles the exact held parent bytes without a shared entry cache and
holds both parent and child identities. Signed Git releases retain full release
and native-baseline verification; the initial installed worker must match the
immutable manifest cached by the executing native controller. Missing first-boot
selection is unavailable, not an invented agent or a setup admission failure.

The native broker caches workers by the selected identity, rechecks custody before
dispatch, and retires idle old workers after selection changes. Outstanding
responses and child jobs keep their old lease until worker shutdown completes.
Worker leases independently retain the actual generation and code directory,
including during explicit reaping; update completion must not delete their code.
Provider implementation must be bundled only into the fixed platform worker
entry, not into either immutable supervisor artifact.


Native worker affinity uses `observeRuntimeJob(sessionId)` rather than response
counters or elapsed-time guesses. Its private SDK observation resolves the sealed
original installation, exact configured receipt and canonical selected-agent
conversation/task. `held` keeps the prior worker. Only positive `completed` or
user stop/`cancelled` state permits terminal retirement; generic 403, unavailable
transport, missing/malformed registry data and conflicting ownership are unknown.
A live registered CLI is matched to its actual generation process tree, with a
job identity derived from stream/start time/owner PID/provider PID. This identity
observes work and grants no session rights. Every request still passes the original
native broker and private SDK authorization. A later job in the same conversation
has a distinct identity; in-flight multi-request work retains its exact old worker.


### Portable Git prerequisite

Guest pulls execute the admitted native baseline Git, not PATH Git or macOS's
Command Line Tools launcher. `dist-electron/runtime/git/portable-git.json` binds
the complete regular-file closure to `build-info.runtimeGitManifestSha256`.
Mac uses `bin/git` and `libexec/git-core`; the observed official Windows MinGit
UCRT layout uses `cmd/git.exe`, `ucrt64/bin` and its packaged CA bundle. Native
image architecture, file hashes/set, HTTP helpers, license/source provenance and
byte/file budgets are checked. Ambient Git/DYLD configuration is removed; fixed
portable helper/CA paths are supplied. CI publisher Git remains operator tooling.

Run `packages/desktop-app/scripts/qualify-portable-runtime-git.cjs` on the actual
authorized builder after final signing, with a fresh canonical staged tree and
closed JSON input. It creates an isolated HOME, probes version plus public HTTPS
advertisement and shallow fetch/commit read without system Git fallback, and
writes a manifest only after success. The probe repository must be nonempty;
the new application feed can remain unpublished during preparation. Final native
Git artifacts, successful platform qualification and immutable baseline binding
remain actual build/acceptance gates; synthetic header/manifest fixtures are not
native HTTPS proof.
