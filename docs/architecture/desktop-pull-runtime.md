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
