# Shared installer resource admission

When retiring renderer HTML entries, keep packaging validation and build metadata on the same current entry list. Exercise the validator on the retained failed renderer output before rebuilding native packages; a generic outer native-build error may hide an obsolete asset requirement in the retained build log.

Include `packages/chrome-extension` when creating a desktop packaging worktree.
Electron-builder can silently omit an extra resource absent from a sparse checkout;
require the packaged Chrome manifest and SQLite worker dependency closure before
signing. Use the same deterministic extension version in all released installers.
Compare the packaged extension version and content hash with the installed bundle:
changed filtered bytes require a new version, even when executable extension code
is unchanged. Windows shared-release deployment must use the extension contained
in the reviewed ZIP, never replace it from the deployment tooling checkout.
When a sparse desktop build includes `scripts/sync/sync-public-api-types.js`,
also include its required `scripts/music/generate-contract.cjs` leaf. A dependency
installation does not materialize this source. Preserve a failed build's generated
bytes; reconcile a known owned whitespace-only schema change only after checking
its native parsed value against the frozen committed schema.
Separate a source manifest's total patterns from explicit worktree `--include`
paths. The frozen helper profile owns optional stock roots; passing those as
required includes can reject an absent `.nvmrc` before creating the checkout.
Keep native entry-queue caches separate from freshly exclusive dependency config
roots. Node can create its compile-cache directory before the dependency driver
runs; an exclusive config mkdir there can fail before any package-manager work.
Preserve that owned attempt and diagnose the exact phase before a new namespace
or retry, without treating a wrapper exit as an installation failure.
For `scripts/sync/sync-runtime-api.js`, include all three tracked schema inputs:
`api.openapi.yaml`, `runtime-api.openapi.yaml` and `remote-api.openapi.yaml`.
A zero remote-operation count can indicate a missing sparse input even when the
generator exits successfully. Confirm the required input closure and regenerate;
do not treat incomplete generated metadata as a contract pass.
Normalize ASAR paths for policy matching, but use native separators for its
metadata and extraction APIs. Verify archive admission on Windows as well as
macOS; a public source directory named `cookies` must not bypass or break the
browser credential-file guard.
For Mac privacy-scanner or packaged-resource changes, run the normal complete
release inspection on the actual retained ZIP and DMG before another Pipeline
build. A ZIP-only privacy pass does not cover the mounted DMG app inventory or
extras such as `.VolumeIcon.icns`. Exercise the focused changed-path denials,
then use the canonical read-only DMG inspection and confirm its owned mount is
detached. Preserve the retained signed artifacts; never patch their bytes or
skip source/hash/provenance checks to obtain a pass.
The thin Host renderer admits exact shared UI leaves through `browserSourceAllowed`
in `packages/host-app/scripts/compile.cjs`. Trace the normal `setup-renderer.tsx`
entry when a shared component adds imports: `CustomerProgressRing.tsx` required
its own exact admission. Keep the frozen source-input custody and separate native
and physical-worker source rosters intact.
For Windows ZIP plus NSIS releases, prepare the pinned builder's elevation
helper in `afterPack` before either artifact snapshots the shared app directory.
Use the actual NSIS target's shared cached copy/sign helper so later packaging
does not recopy or resign it after ZIP creation. The measured failure had
`resources/elevate.exe` only in the installer payload (107,520 bytes); equality
correctly rejected it. Preserve failed assets and rebuild normally after the
source fix. Never exclude the helper from inventory comparison, disable its
behavior to hide the difference, or patch a sealed ZIP/installer.

For native Mac bootstrap helpers, compare every request key with the frozen
schema, including digits in names such as `bindingSha256`. Compare fixed SSH
public-key paths with the actual frozen enrollment worker before compilation.
For offline factory disks, query the attached main physical store with
`diskutil info -plist`, then follow its `APFSContainerReference` for the scoped
`diskutil apfs list` call. Require the container's sole physical store to match.
Current macOS container lists omit volume-group IDs; verify System/Data UUIDs
and their common group through each volume's native info instead. Agle's build
VM reproduced both failures and passed the corrected read-only admission.
For the mounted Data volume, require native `GlobalPermissionsEnabled:true`;
`OwnersEnabled` was absent in Agle's actual diskutil plist. Keep exact device,
mountpoint, UUID and pristine-data checks; do not infer ownership from mount success.
File custody stamps must exclude access time: a read or execution can update it
without changing bytes, inode, ownership, modification time or change time.
Before diagnosing an Apple restore-catalog failure, verify the helper's actual
`com.apple.security.virtualization:true` entitlement. An unsigned local Swift
build can fail catalog loading even when the same source with that entitlement
succeeds. Preserve the original outcome and binary; a separate local ad-hoc
diagnostic copy is not production signing or distribution acceptance.
For hardened-runtime admission, parse the unique native CodeDirectory flags field
and require bit `0x10000`. An unanchored search over signing display output can
match an executable pathname instead of the actual signing flags.
When a signed catalog pins native helper hashes, preserve those exact admitted
helper bytes through App signing and recheck copied signatures/hashes afterwards.
The pinned osx-sign 1.3.3 path drops array ignores; compose fixed helper paths and
inherited ignores into one function, retaining empty/null no-ignore behavior.


For an empty, authorized QA VM, trace the applicable maintained admission rule
before adding a boot blocker. Private-evidence and credential DACL rules do not
automatically apply to its VHD or a public ISO. Observe and preserve native engine
ACLs, pin exact VM, disk and media identities, and record unresolved SIDs without
making a friendly name a new boot requirement. Keep evidence and credentials
private under their existing guards. Prove configuration readback, boot, guest
prerequisites and actual install, uninstall and reinstall outcomes separately;
one phase does not qualify the next.

For a fresh Windows VM, verify a guest reboot after interactive startup: inherited unattended AutoLogonCount can leave a healthy app at sign-in on its next boot. Use the existing credential through LSA, verify readback without printing it, remove the one-shot count and plaintext Winlogon value, and require Limited interactive app/signer startup plus live input after reconnect. Persistent login changes need explicit authorization.

Use the app-equivalent Node HTTP client for the signed model preflight. A PowerShell Invoke-WebRequest 502 with signed_proxy_failed/fetch failed can differ from a passing Node request; compare bounded public transport checks before restarting a healthy signer. Never infer model readiness from its listening port.

For Electron dependency exclusions, keep negative patterns in the initial string
file set before resource mappings. The pinned builder normalizes later root file
sets ahead of the initial set, which can let a broad node_modules inclusion undo
later exclusions. Qualify the normalized builder matcher and inspect the actual
unsigned package/ASAR before claiming payload reduction; plain glob matching
against an earlier ZIP does not prove the builder applied a filter. Preserve any
in-flight signed build and validate the correction in the next Pipeline job.

For ordinary customer Mac installation, distinguish immediate `statfs` free
space from Foundation's important-usage capacity before asking for cleanup.
Use the admitted signed restore helper for the actual destination and preserve
the archive, disk and reserve requirement. On October 20 this Mac reported
267.87 GB for important usage but only about 62 GB immediately free. This does
not relax the separate factory qualification guard or prove successful allocation.

When updating a reviewed Codex distribution, verify the actual official DMG,
publisher and public plugin behavior. Keep changed browser-client and installer
script hashes version-specific so older admitted Mac and Windows versions retain
their original bindings. A valid vendor signature does not prove private login,
permission or model/browser handoff acceptance.

A selected Windows image index does not suppress the installer product-key
prompt. Use the reviewed edition-matching installation-only key in the answer
template and disable that prompt; this neither activates Windows nor copies a
physical host license. Verify the actual vendor-generated answer and VM screen.
A retained, stopped, not-yet-installed guest may regenerate only its answer
media under native provisioning and blank-disk guards. Preserve previous media
and metadata, inventory the real new vendor output, and retain VM/disk identity.
The Windows 11 26H2 test passed the former key prompt and reached real OS
installation; that alone does not prove guest integration or Desktop readiness.

## Experimental Windows OpenVMM source development

Treat OpenVMM/WHP as a separate disposable source-development engine. Preserve
the production Hyper-V path and never attach an employee disk, TPM state or
identity to it. A successful Windows Setup boot is not E2E qualification: require
installed Windows, actual TPM 2.0 and Secure Boot proof, original guest enrollment,
Host SDK connection, model reply, browser/terminal/native computer tools, advancing
stream frames and a cold reopen with the same identity. Record manual installer
restarts separately from automatic reboot and normal shutdown acceptance.

Qualify fresh registered customer-package setup separately from an already
enrolled development VM; existing state can hide enrollment and model-selection
failures. An unsigned local MSIX containing executables can require user-approved
installation elevation even when the installed main process and VM engine run
without elevation. Inspect the actual package capabilities, embedded PE manifests
and running process tokens. A Home guest on a Pro host does not qualify a Home
host; retain that limitation when no Home host is available.

For a Windows Host stream with no accepted offer, inspect both `hasOffer` and
`hasAnswer` before diagnosing capture or ICE. A server-created session can outlive
the viewer's connect deadline. Heartbeats and `ready` flags do not prove an offer,
decoded frames or input. Include native ownership checks and concurrent startup
requests in the client deadline budget: repeated full WHP queries can consume it
before the viewer receives a successful connect response. Identity-only reads
must still prove the current SID and physical host binding, recheck the private
runtime after awaits, and retain full platform admission for VM effects. Share
only an in-flight observation; never cache a settled ownership result.

Static vendor pins must not rely on a mutable latest-download URL. A fresh
Windows Store setup rejected a newer official Codex download while development
still worked from its reviewed cache. Carry the exact reviewed public installer
as a sealed package resource, preserving size, SHA-256, native publisher and MSIX
identity checks; use the same guest probe/copy/seal path. Qualify this production
path independently of development-only vendor cache inputs.

For the Windows DVD boot prompt, authenticate and connect the original paused
blank VM's console before resuming it. Native PowerShell checks can block the
Electron main thread long enough to miss the key window. Keep bounded first-boot
input and its native resume/failure observations independent of that thread;
never replay installer keys into an installed guest or reset its VMGS to retry.
Require the actual installer screen and disk writes as positive boot evidence.

Microsoft's raw download-link API can reject a request even when its normal
browser flow works. Use the normal official page and its own browser session;
do not spoof user agents or replay anti-abuse signals. A successful one-byte range
probe proves neither the full download nor cache admission: verify the complete
expected length, SHA-256 and native cache checks. Preserve a verified existing
public ISO when testing reuse; it is separate from private VM and account state.

Host account catalog reads need the actual Host owner and credential-file checks.
When adding a shared contract imported by the setup renderer, update the exact
`browserSourceAllowed` contract list in `packages/host-app/scripts/compile.cjs`.
TypeScript compilation alone does not exercise this frozen browser input boundary;
the actual package bundle must admit the new source before installation.
Look up the owner-bound account index before requiring guest SSH: an absent guest
account leaves the default Host catalog independent of guest enrollment. Preserve
live guest proof when resolving guest-scoped credentials, importing or running
inference. Time the complete setup operation, including work before its catalog
timeout, and verify that real offered models enable the product's Continue action.

Process disappearance alone does not prove normal shutdown. Hold native process
handles before closing, observe Host and engine exits independently, then compare
the original guest SID and TPM endorsement-key hash after reopening. If the Host
has already exited, a missing engine-exit record is inconclusive; preserve stale
runtime metadata until native ownership and recovery checks establish its status.

Snapshot commands alone do not qualify repeated sleep/reopen. In pinned OpenVMM
`284127421030e1cc7c803183662b4287230e5f13`, restore loads snapshot RAM but leaves
the controller's memory-backing path empty, so a subsequent snapshot save fails;
explicit backing-memory options also conflict with restore. Its manifest does
not bind engine/configuration/disk/VMGS generations, and existing hvsock/TCP
connections must not be assumed to survive. Keep memory suspension unsupported
until that runtime defect and custody bindings are addressed and repeated
restore cycles preserve SID/EK, real inference/tools and fresh authenticated
connections. Never label a shutdown fallback as saved-memory suspension.

Official Windows CI OpenVMM binaries can omit the optional host TPM resolver.
A matching official OpenHCL IGVM payload can supply the guest TPM without weakening
host Application Control to compile a replacement. Persist the VMGS as a valid
fixed VHD container, not a raw zero-filled file, and format it only once. The
Windows VirtualDisk backend rejects NTFS-sparse VHDX files even when qemu-img
creates a valid dynamic VHDX; rewrite only a newly created empty image into a
normal file before its first boot. Never apply that rewrite to an existing disk.

Use a fresh pinned-key guest-only transport where Hyper-V PowerShell Direct is
unavailable. Retry only expected connection-not-ready failures during installation;
host-key, authentication, native identity and ownership failures stay terminal.
Retire temporary unattended automatic-login credentials before enrollment. A
source-development Console UI build also needs its authoritative schema generators
and exact shared source leaves materialized in the isolated checkout; dependency
installation alone does not provide generated interfaces.

For the experimental OpenVMM adapter, SSH over the private VSocket endpoint has
passed guarded guest execution and cold-boot reconnection as the original guest
SID. On the evaluated Windows stack, a large input packet reached the guest but
waiting for SSH EOF could stall. Read the host-bounded packet length, retain the
shared closed packet/identity checks, and verify complete file hashes. Do not use
a small health command as evidence that setup-sized payloads work. Cached answer
files retain the original XML plus Windows processed-pass attributes and exact
password-redaction markers: compare against original private mounted media rather
than broadly allowing a changed bootstrap command. Keep metadata reads separate
from live effect admission; repeatedly compiling WHP probes inside provisioning
metadata reads can exhaust account model-discovery deadlines. Recheck the live
host and private directory at each native effect, as the existing custody path does.

Classify an owned SSH occurrence before diagnosing its lifetime: finite guest
programs and the intentionally persistent `ui.ps1` relay have different closure
requirements. A healthy guest service does not identify which startup step has
finished. On Windows, an AUMID/COM launch does not automatically persist the
controller's console-only program traces; do not assume a Host log receipt exists.
Use current native PID/birth/parent evidence and closed command classifications.
For a bounded exact-relay diagnosis, distinguish private readiness, channel open,
actual HTTP bytes and EOF closure. Keep tokens and response bodies private, and
settle the probe's exact guest children and ProxyCommand child even when SSH has
already exited. Such a diagnostic does not replace installed model/tool, advancing
video, input and reconnect acceptance. Record parser anomalies rather than
declaring an overall protocol pass from HTTP 200 alone.

A persistent OpenVMM VMGS container alone is not TPM identity proof. The evaluated
prebuilt OpenVMM/OpenHCL path reported `no_persistent_secrets` and ephemeral TPM
stores; its EK SHA256 changed after engine restart while UUID/SID stayed intact.
Compare the actual TPM endorsement-key hash across graceful engine stop/reopen.
Do not use `--test-gsp-by-id` as a shortcut: it supplies a public seed and replaces
the BIOS GUID. Keep host Application Control enabled; a blocked Cargo helper is
not authorization to weaken the policy. A new engine build needs the skill's
explicit build approval. For existing immutable development archives, the owning
public-asset root and selected build directory must each have an explicit private
owner/SYSTEM DACL; inheriting private permissions alone does not pass admission.

For Desktop production Vite configuration, exercise the actual bundled config loader
before a signed build. Operator configuration helpers are imported by Vite: keep
private native receipt validation behind a fixed runtime createRequire rooted in
the admitted source, so unrelated release tooling does not enter the config bundle.
Public build environment files must stay bound to their real reservation and exact
public contents. Preserve committed branding inputs during public native builds;
retain any failed generated bytes before reconciling an owned closed attempt.

When bundling an unchanged signed third-party helper, run the canonical privacy
scanner on its real packaged ZIP before publishing. A successful vendor signature
check does not establish privacy provenance. Bind the complete helper inventory
(including names, permissions and file digests) to the reviewed exact-source pin;
reject changed, missing or added members. Do not add a path-wide email exception.

Command supervisors must record failures in configuration/cache preflight before
child admission as closed failures. Test that actual process path, not only syntax.
Never infer historical closure from a missing PID. The bounded
`reconcile-device-pipeline-preflight.cjs --inspect <launch.json>` repair admits only
the old runner-config mismatch when the exact unchanged preflight modules and
configuration have native change times preceding the original attempt. Apply only
the returned binding with `--apply <launch.json> <bindingSha256>`; it archives the
original receipt, records failure without execution or publication, and allows the
ordinary service to reconcile. A changed module, configuration or existing command
log prevents this repair; preserve that uncertain attempt for further inspection.

When a shared worker catalog becomes asynchronous or moves to account-owned
storage, exercise Desktop's actual API and Electron production compilers before
another native build. Remove obsolete generated catalog adapters rather than
restoring deployment inventory as server authorization. Desktop invitation target
checks can retain their additional identity-bound local profile check after worker
verification; keep it separate from the server directory, project no administrator
grants, and reject unknown, retired, ambiguous and wrong-key targets. Verify the
normal packaged runtime closure includes any newly imported shared helper.

For parallel native pipelines, verify the next Git observation after a completed
platform branch while another native runner is unavailable. An unstarted missing
runner must not permanently retain the previous source. Supersession must preserve
finished branch outcomes and old artifacts, mark only never-admitted continuations
skipped, and claim no success for the absent platform. Active/uncertain attempts,
external continuations, retries, ready paused stages and explicit repository or
controller holds retain custody. Check real next-source admission after adopting
this change, not merely a successful first build.

A public template moved to another emitted module needs its exact authored-source
and compiled-context provenance updated together. Exercise the actual emitted
member with positive and altered/private-input negative cases, then scan the real
archive before another native build. Never exempt an entire member.

A currently captured native Pipeline publication may finish its frozen source
while newer Git observations queue. Verify the real supervisor ancestry, private
ledger, attempt capability and frozen configuration; copied selectors alone are
not admission. Exercise a real native command plus a foreign process, forged
capability, wrong scope and revoked run. Preserve artifact, signing, privacy and
qualification checks. Later source changes belong to the next admitted run.

When renderer consumers move into runtime-ui, update both native source-input
capture and exact renderer provenance paths. Keep complete source pairs required;
missing proof must not become a whole-file exemption. Run source provenance
preflight before allocating/signing a native build, then inspect the actual ZIP.
After route retirement, retain its regenerated canonical API contract so normal
schema generation does not dirty the frozen source during packaging.

For guest Desktop npm update changes, verify the selected runtime tag and its
matching `.qualification` package before attempting activation. On October 31,
the Mac stable tag selected `5.0.16763-runtime.darwin-arm64`, but its qualification
was absent; the Mac canary runtime tag was absent too. Preserve that publication
blocker instead of falling back to retired GitHub assets or accepting an
unqualified runtime. Exercise the shared CLI downloader against real published
parts and verify the reconstructed ZIP hashes without executing the candidate.
Include imported CLI helper leaves in Desktop's release source inputs.

When removing a retired update transport, trace the native activation and initial
Windows baseline workers too: their independent receipt reads and baseline ZIP
acquisition must use the same qualified npm release source. Local Electron
execution of the source updater can validate unavailable-release handling without
activating a candidate; keep it isolated, stop its exact process, and distinguish
that outcome from full VM promotion acceptance.

Publish and verification steps must progress with bounded automatic command
retries. A CLI publication waiting on a qualified native runtime should wait in
its command instead of failing before the producer completes. Exercise actual
build -> dependency wait -> publish -> verification progression with native
supervisors; no manual advancement should be needed. Retain inspected native
plans across transport failures. Trusted recovery of an older failed command
must acknowledge the exact current run and verify closure of both runs, source
preparation and native output receipts before restoring that source. Ordinary
viewer retries keep their existing current-run boundary.

Prepare each branch workspace once per run; subsequent commands must retain
tracked files produced by earlier steps. Persist reconciled native outcomes
before preparing a dependent command, so preparation errors cannot hide a
finished build. Test a real branch build that edits a tracked file and advances
through its workflow. New-source reuse still preserves unexpected authored edits.

Npm descriptor privacy must classify only exact version/platform-bound public
alias specifications, not entire manifests or arbitrary emails. Exercise the
actual descriptor plus private, altered, duplicate and encoded negative cases.
Publication-only scanner/driver corrections can reload exact committed versions
from the same reviewed repository while native Git HEAD, receipts, signed bytes
and full artifact inspection remain bound to their original source. Capture and
recheck only those two tooling files, record the tooling commit, and restore
their original bytes after all publication commands close. Never rebuild/re-sign
the native runtime merely to correct publication-only inspection tooling.
