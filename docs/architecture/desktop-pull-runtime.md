# GitHub desktop runtime updates

Windows packaged Electron ignored the positional signed-runtime root during a readiness canary; its installed bootstrap must verify and load the signed entry with the native key and baseline, and reject invalid supervised selectors instead of falling back to installed application code.

## Warm updater policy adoption

Public installer updates use the stable native supervisor too. A signed ordinary
Desktop starts the supervisor in its original OS profile; a supervised child
starts the application rather than another supervisor. Ordinary startup does not
set managed flags, create an employee assignment, or acquire customer enrollment.
Its candidate MCP canary selects the unique visible default agent returned by the
authenticated candidate backend. An unavailable or ambiguous default defers the
update; managed and sealed customer guests retain their existing admission.

On an ordinary first open with no qualified prior owner, only the exact executing
installed baseline may start its setup UI without claiming update readiness. Its
native publisher status and loaded clean source identity are checked first.
Private inventory reports `initialSetup.state: pending`; health reports starting
and `runtimeReady: false`. Permission, account/default-agent and native dependency
holds retain that same visible process. The supervisor retries the full ordinary
qualification gates on the same owner; no downloaded candidate can request this
mode and update promotion defers until setup qualifies. Normal tool middleware
continues to authorize each request.

An unsigned original Windows installation may retain that same first-open UI,
marked `nativeAdmission: unsigned-public-baseline-pending`. Qualification rechecks
the exact executing native installation in the fixed worker. It requires the
selected repository's current-version tag receipt with the approved unsigned
policy, downloads and admits the complete public ZIP, then compares every public
native, ASAR and compiled file against the installation with size, digest and
before/after custody checks. Local build metadata alone never qualifies it. A
missing receipt or byte mismatch leaves setup pending; checks are bounded and
retry no more often than every five minutes. A proven public-payload mismatch
holds for deliberate recovery without downloading identical bytes again in that
owner. Installed application bytes are not
changed by this qualification.

Intentional ordinary-user Quit uses the authenticated private `ordinary-quit`
route, advertised by `ordinaryQuitVersion: 1`. Its closed request binds a UUIDv4
to the exact supervisor PID and active generation ID/PID. Managed, customer,
development and standby owners cannot use it. Conflicting lifecycle operations,
another live generation, known work or unknown native ownership return a known
refusal and retain the UI. The admission snapshot is not an atomic work barrier.
After acceptance has flushed, only the exact original child receives normal
SIGTERM; there is no forced kill, profile sweep or update/relaunch action. The
owner then closes its own listeners/timers and exits. Unknown responses are
observed by GET under the same UUID. A blocked post-acceptance shutdown stays
bound to that occurrence and cannot be replayed as another Quit.

The private `prepare`/`promote` contract accepts an explicit closed `updaterPolicy`
with boolean `checksEnabled` and `automaticInstall`, an exact generation ID and
the expected active generation. `warmUpdaterPolicyVersion: 1` advertises support.
The policy belongs to the new child first. After normal readiness, MCP, native
control, capture and routed serving verification, the same listener owner adopts
it for subsequent children; status reports its actual in-process policy. Rejected
candidates leave the serving owner's policy and work unchanged. A retry cannot
bind an existing generation to a different policy.

ZIP preparation runs in the fixed packaged `public-desktop-activation-worker.js`,
including all copy/hash loops, extraction, native signing and Windows full-bundle
verification. The stable listener only validates the closed request and original
profile, admits the worker against its own service's pinned build manifest, and
awaits it asynchronously. The fixed source bootstrap compiles the admitted held
byte buffer with its original packaged filename, rather than reopening a mutable
path. Normal and control-plane builds include that worker;
its bytes enter the supervisor identity and the normal privacy closure. A
compatible service adoption can use its own admitted worker without replacing
the loaded native wrapper or SQLite worker. Cooperative cancellation signals only
the exact preparation child and waits for actual closure. HTTP timeout, partial
output or a posted result alone never releases ownership or permits a replay.
The worker must acknowledge that its tracked native children closed before its
terminal exit. An abnormal exit without that acknowledgement keeps the unresolved
owner latched; worker termination is never assumed to close a native child.

```mermaid
flowchart LR
  Old[Original listener and serving work] --> Stage[Verify immutable candidate]
  Stage --> Warm[Start candidate with requested policy]
  Warm --> Ready[MCP, native, capture and routing gates]
  Ready --> Select[Select new traffic and verify serving]
  Select --> Policy[Adopt and persist updater policy]
  Old --> Drain[Existing providers, terminals and native I/O drain]
  Drain --> Retire[Normal verified retirement]
```

Managed Mac deployment defaults to checks enabled and automatic installation,
while explicit `0`/`1` operator overrides remain supported. Early preflight retains
the installed policy. The requested future LaunchAgent policy is persisted only
after the candidate passes the normal serving gate, without reloading the live
owner. A compatible controller service may adopt code on the same object after
the existing standby, loaded-wrapper/storage hashes, state-layout and durability
checks. Incompatible loaded artifacts defer; they never justify a pre-ready
launchd reload. The strict two-runtime limit also defers while both slots remain
owned, including RTC viewers, providers and native I/O. No old runtime is stopped
to create room for an unready replacement.

These are source invariants. Native overlap, real Codex tool continuity and actual
GitHub download/apply still require evidence from an authorized rollout.

The signed host package owns VM start/stop, enrollment and display. The VM owns
the AI application and its processes. Routine application updates fetch prebuilt
minified production files from GitHub; they do not run a dev server, dependency
installation, native rebuild, packaging, signing or notarization on the device.
Downloadable-host packaging/profile integration stays with that task's owner.
This change provides the runtime transport boundary, not a smaller replacement
host installer or proof that the downloadable installer is ready. Existing
managed MCP admission retains the original assigned employee; sealed customer
guests use their native enrollment, and ordinary Desktop uses its authenticated
backend default. None of these paths creates an identity or bypasses tool access.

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

Existing managed guests can qualify this milestone independently of fresh
customer setup. Keep their original hosts, VMs, identities, accounts and active
generations. The one-time managed baseline enrolls the compiled key/feed and
minified native-controller preset through the normal signed archive path. Then
the same Pipeline Build/Canary actions select compatible signed runtime files.
Customer host packaging, restore/bootstrap receipts and the first customer VM
boot remain separate customer acceptance gates. Do not install new developer
tools on a physical host to unblock the managed milestone; qualify the existing
Git transport inside the original managed guest.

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

The installed Pipeline runner must also contain this runtime dispatch path;
updating application source alone does not update a pinned runner checkout.
The current integration retains its bounded logs, retained source registrations,
artifact roots and version-2 retention manifests. A successful runtime build is
marked admitted before completion so collection cannot classify it as a failed
native build. Canary/promote hold an owned artifact pin through serving proof.
The configured native baseline is retained independently of the newest candidate,
so later code builds do not lose their compatibility reference after collection.

The publisher preflight checks the configured absolute GitHub CLI's actual write
permission on the compiled-release repository before compilation. Its fixed
askpass helper accepts only GitHub HTTPS prompts and passes a credential directly
from that CLI to Git, without logging it or storing it in a ref, URL, guest or
release file. A read-only builder account is a configuration blocker; it cannot
be repaired by relaxing candidate signatures or using another person's token.
Guests continue to fetch public Git data without publisher credentials.

Pipeline logs separate `runtimeCandidateStaged` publication duration from
`runtimeActivation` device fetch/readiness/serving duration and records the exact
source and Git commit. These are emitted only after their real operations pass.
They do not establish commit-to-fleet timing, continuity or rollback acceptance
without the actual corresponding device evidence.

## Next managed execution: original guest, one owner

As of the October 14 recovery checkpoint, PRs 974/975/976 are merged; the
controller diagnostics checkpoint is `835d653448310cb8ee9afe26c4b27c63743f0d31`.
This is a source checkpoint, not an installed baseline. The recovery operator
owns the live build/install lane. Do not enqueue another install while its
activation failure remains unresolved or its job/process ownership is unknown.
The existing healthy runtime remains the serving and rollback reference.

1. **Prepare the builder, then enroll once.** At an idle runner checkpoint, the
   recovery operator replaces the pinned pre-runtime-dispatch runner with a
   reviewed checkout containing this checkpoint, preserving its existing config,
   artifact/source roots, credentials and jobs. Changing the application checkout
   alone does not replace that pinned runner. Merge the following fields into
   the operator config; never replace the entire device/credential configuration:

   ```json
   {
     "githubExecutable": "/opt/homebrew/bin/gh",
     "runtimeRelease": {
       "baselineRoot": "/Users/admin/.aglit-ai/pipeline/runtime-enrollment/managed-mac-4a034fc4-682c-483d-804e-3b81541a7ca2/baseline",
       "signingKeyPath": "/Users/admin/.aglit-ai/pipeline/runtime-enrollment/managed-mac-4a034fc4-682c-483d-804e-3b81541a7ca2/runtime-release-key.pem",
       "feedUrl": "https://github.com/Aglit-AI/desktop-app-release.git#runtime-managed-canary/darwin/arm64/4a034fc4-682c-483d-804e-3b81541a7ca2"
     }
   }
   ```

   These paths describe the existing prepared enrollment on original Agle, not a
   second host or a new employee identity. The public key ID is
   `60d21abfbef98f1a76f4ee424d1b6867835c2bd7eced1cdde43216abc81b4961`.
   The key is already prepared; do not print it or generate a replacement under
   the same enrollment. The baseline directory has not yet been qualified.
   With no eligible baseline, Pipeline **Build** follows the normal signed Mac
   archive path and injects this key/feed and minification preset. Select the
   exact original managed canary in Pipeline; the UUID in this branch name is
   not a device registry ID. Have the same operator activate that admitted native
   build only after recovery permits it. Verify original device identity,
   supervisor ownership, key/feed/build identity and `runtimeReleaseVersion: 1`
   through authenticated Pipeline inventory. Preserve old work and rollback.

2. **Retain the exact compiled baseline.** From that admitted native build, retain
   `dist-electron/desktop-app/build-info.json` and the five controller/publisher
   comparison inputs listed in `package-runtime-release.cjs`, preserving exact
   presence and bytes. Do not substitute files from a newer source checkout or
   a failed candidate. Bind this reference to the admitted native receipt and
   installed source/fingerprint, outside disposable scratch at `baselineRoot`.
   No full installer or dependency tree is needed for this compatibility
   reference; it is not itself an installation artifact. The configured root
   is protected by Pipeline retention. Qualification must establish its receipt
   provenance before a code-only build; JSON identity by itself is insufficient.

3. **Resolve publisher access before compiling.** The existing original Agle CLI
   reported `permissions.push=false` for `Aglit-AI/desktop-app-release`. An
   authorized release operator must sign in with their own approved publishing
   identity or arrange an approved CI identity on this runner. Do not copy a
   human connector token, borrow another session, or grant guests writer access.
   The owner can perform this bounded preflight from the reviewed runner source:

   ```sh
   /opt/homebrew/Cellar/node@24/24.14.1_1/bin/node -e 'require("./scripts/deploy/pipeline-runtime-release.cjs").publisherOptions({githubExecutable:"/opt/homebrew/bin/gh"},"https://github.com/Aglit-AI/desktop-app-release.git"); console.log("compiled-release publisher ready")'
   ```

   This reads repository write permission through the configured CLI; it does
   not read a signing key, publish a branch or contact a managed device. A denial
   must remain a clear blocker. Use the verified native Node executable if that
   runner uses a different absolute Node path.

4. **Build one reviewed compatible code candidate.** Check that the enrolled
   baseline is an ancestor of the selected source and that `eligibleSource`
   returns true before selecting Pipeline **Build**. A false result chooses the
   full native path; do not mistake that fallback for a fast runtime build.
   Native/controller/dependency changes intentionally need another baseline.
   The successful runtime job must produce a version-3 receipt with
   `payloads.mac.mode="runtime"`, exact source and signed Git pointer, plus
   `runtimeCandidateStaged`. Build publishes only an immutable candidate ref;
   it must not advance the enrolled canary or production polling branch.

5. **Canary and measure, then qualify rollback.** The recovery operator selects
   that exact receipt and original enrolled device in Pipeline **Canary**.
   The guest fetches the pointer's exact Git commit, verifies it, and requests
   `completion:"serving"` with the expected active-generation owner. Require
   fresh authenticated inventory and `runtimeActivation`, same device identity
   and stable supervisor/publisher, chat/tools/model/stream/input continuity,
   and a real rollback through Pipeline before accepting this milestone.
   Record build/dependency time, candidate publication time, publication-to-serving
   wall time, transfer bytes and peak disk/memory separately. A candidate can sit
   awaiting approval, so adding the two logged durations is not publication-to-
   serving wall time. Existing cold-build/readiness deadlines can exceed five
   minutes; no shorter target is proven until the actual run passes.

This targeted managed canary requires neither a production channel publication
nor the customer installer, customer anonymous canary or Windows qualification.
Those remain independent release gates. The earlier 986 ms public Git fetch is
transport-only evidence and cannot satisfy step 5. No step above has been
executed by writing this plan.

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

### Pipeline runtime branch builds

The desktop source picker includes up to twenty freshly observed `codex/runtime-<name>` branch heads alongside master revisions. A runtime branch build freezes its branch and SHA, requires the connected authenticated native build runner, and verifies the exact fetched branch head before compatibility classification. A moved branch or missing/incompatible enrolled baseline fails the build; it never falls back to native packaging. Other pipeline resources continue to use master revisions.

This source control does not grant GitHub publication access. The configured publisher, signed artifact verification, native enrollment, device admission and rollback gates remain separate requirements.

### Existing external release operator

A native runner with read-only GitHub credentials can explicitly set `runtimeRelease.publisher` to `external-operator` (default: `github-cli`). Pipeline still compiles and signs the exact compatible candidate. It then writes an owner-only `runtime-external-publication.json` beside the isolated output, identifying the signed archive hash, manifest/key identity, exact file hashes, expected Git tree and immutable candidate ref. The existing authorized release operator publishes that complete tree through its own GitHub connection; credentials never move to the runner. Create the candidate ref only after every blob and the complete commit are ready.

The running Pipeline job keeps its lease and authorization checks during a fifteen-minute publication polling window; individual Git calls retain their existing bounded deadlines. Public Git readback must match the candidate head, tree and every signed byte before admission. A mismatch, lost authorization or timeout fails closed. Failed outputs follow the existing retention policy and may be collected; a failed job does not promise a reusable signed artifact. This publishes only an isolated candidate; existing separate production-channel parent and advancement checks remain intact.
