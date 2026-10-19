# Original Windows desktop CD qualification

This is a private native Windows listener handoff and qualification contract, not
an installer, task updater or source-observation admission. It is inactive until
the original Windows owner wires the new async functions into the existing
runner and performs an explicitly queued Pipeline listener update. Mac v2 and
ordinary public Worker release behavior are unchanged.

## Authority and owner boundaries

The only admitted physical host is `allens-windows.tailnet.ts.net`, original
Eglit device `ecc0ab8810cb1ebf`, physical UUID
`89a8789a-a446-7914-ad3d-d843ae4e4089`, runtime SID
`S-1-5-21-1778931381-4266543411-850914771-1001`. These constants constrain an
already authenticated operation; they are never credentials. Native token and
hardware reads must match. No VM inspection/control, enrollment, guest credential,
account/group change, publisher generation or access grant occurs here.

The Windows release owner alone owns config, original build task, source
preparation, task replacement, job claims and native packaging. The new helper
never registers, starts or stops a task. It returns immutable-stage wrappers
which the owner must write through the existing protected atomic writer. The
parent backend owns the versioned public API. Do not edit its existing runner,
lease, custody or native probe modules to adopt these files outside that owner.

## Existing protected publisher setup

The runtime publisher is Ed25519, distinct from Windows Authenticode. A publisher
is required even when the previously approved managed internal installer policy
allows unsigned NSIS. `runtimeRelease.signingKeyPath` must name the existing
private publisher for the original physical Windows builder. Missing key/config
means `existing protected Windows runtime publisher setup required`, with no
fallback key, claimed key ID, macOS signer or GitHub job.

The known original Windows profile currently has no `runtimeRelease`. Its first
publisher setup is therefore a concrete local-owner gate, not a search for a
missing Authenticode certificate. The reviewed provision sequence is:

1. Freeze the existing original `configurationPath` bytes/SHA256, actual physical
   UUID/runtime SID and canonical `stateDirectory`; preserve every existing field,
   especially `allowUnsignedWindows`, device mappings and build/ingress credentials.
   Use `<stateDirectory>\runtime-publisher\ed25519.pem`. The newly created
   `runtime-publisher` directory and key must be owned by the original runtime SID,
   with protected DACL containing exactly original SID and SYSTEM FullControl.
   Reject reparse ancestors, alternate streams, noncanonical final paths and any
   existing key or unknown directory. Never overwrite or rotate an existing key.
2. Only the authorized native provisioner creates the first Ed25519 PKCS8 PEM
   using an exclusive private file handle, write-through/fsync and held-handle
   readback. Require one link, original final path/owner/exact protected ACL and
   compute the public SPKI key ID. Keep this new private key in that namespace;
   no command-line/environment/console key material, AppRSA change or guest copy.
   An uncertain partial create remains preserved for explicit inspection.
3. Back up the original private config, recheck its exact old SHA, then atomically
   update only `runtimeRelease: {signingKeyPath: <above canonical key path>}`.
   Preserve the configured existing `buildCredentialPath`,
   `ingressCredentialPath` and `stateDirectory`. A `commandCredentialPath` must be
   provisioned through the existing authorized minimum command-runner enrollment
   workflow, not synthesized from the build token. If no canonical command-role
   credential exists, that is a separate local-owner provisioning gate. Its private
   path is `<stateDirectory>\credentials\commands.token`; never replace an
   existing configured command path or unknown file. Freeze the resulting config
   digest only after all three role paths pass existing native custody.
4. Build/admit a canonical managed-shell baseline with
   `AGLIT_RUNTIME_RELEASE_PUBLIC_KEY` supplied from that public key through the
   existing protected native build environment. Verify actual baseline
   `runtimeReleaseKeyId` equals this key ID before deploying it or enabling
   managed-runtime updates. A runtime-only job cannot bootstrap its own trust.
5. Freeze exact next Task XML for both original native listener tasks, whose
   launcher environment selects the unchanged `AGLIT_PIPELINE_RUNNER_CONFIG` and
   the per-kind `AGLIT_PIPELINE_WINDOWS_LISTENER_HANDOFF` paths described below.
   Paths may appear there; tokens/private key material may not. The native owner
   must preserve the original Limited interactive runtime, not create SYSTEM or
   administrator runtime tasks. Only the explicitly authorized Windowsv3 job may
   apply those selectors and acknowledge their actual processes.

These are setup design instructions for the local Windows owner; this source
change does not execute any of them or grant a new backend role.

`inspectWindowsRuntimePublisher({configurationPath,configurationDigest})` is
read-only. Native NTFS custody must admit config and key as canonical regular
single-link files under protected original SID/SYSTEM custody, then the key must
actually sign and verify a fresh random challenge in the fixed
`aglit-windows-runtime-publisher-v1` domain. The returned public proof grants no
backend/device authority and cannot sign caller-selected release payloads. The
helper re-admits unchanged bytes after a native snapshot. Secret buffers are
cleared; worker output is hashes only.

The frozen original config alone uses the existing
`heldProtectedWindowsFileBytes` checker: its canonical single-link file must have
original SID/SYSTEM ownership and a protected private DACL; its existing parent
need not be private. This is an exact `configurationPath` selection, never a
fallback after failed private-parent admission. Publisher keys, role credentials,
job authorization, source-owner markers and handoff wrappers retain the existing
held private-parent checks. Both initial admission and unchanged-byte rechecks
apply the same distinction in the asynchronous owned custody child.

The local owner must resolve the existing publisher through documented protected
custody. If first-baseline publisher enrollment is needed, that is a separate
reviewed canonical managed-shell setup action: native shell admission must pin the
same public key ID before runtime updates. Do not create a key here or treat a
challenge as baseline enrollment. Protect the minimum existing build, command and
ingress role files under the same original native custody before handoff; none of
these helpers provisions credentials. Configured signer/publisher identity remains
strict and cannot downgrade.

## Versioned lifecycle and integration API

```mermaid
sequenceDiagram
  participant UI as Authorized Pipeline job
  participant O as Native Windows owner
  participant B as Authenticated backend
  participant S as Actual successor process
  UI->>B: resource-release / public-api / public-worker / production<br/>listenerUpdateOnly:true, listenerPlatform:win
  O->>B: claim platform:win, guarded-windows-listeners-v1, exact source
  O->>O: Frozen source/config/publisher/actual old build task and PID
  O->>B: listener-prepare(build, profile, planDigest, oldPid)
  B-->>O: Private build ticket; staging-build
  O->>B: listener-attempt(build, ticket)
  B-->>O: handoff-build
  O->>S: Existing owner replaces original native build task
  S->>B: Actual task/source/PIDbirth checked; listener-ready(build)
  B-->>S: build-ready
  O->>B: prepare/attempt commands; same immutable profile
  O->>S: Existing owner replaces or initially creates command task
  S->>B: Actual task/source/PIDbirth checked; listener-ready(commands)
  B-->>S: verified
  S->>B: Both fresh authenticated sockets carry per-kind proof v2
```

The existing explicit job creates `listenerUpdate.version:3`. It is not a public
Worker deployment. A build-only listener/source summary is never guest-CD ready.
The backend must advertise `nativeWindowsDesktopQualification:2`; the existing
Mac `nativeDesktopQualification:1` flag does not authorize this proof.

The existing integration owner must wire `pipeline-runner.cjs` bootstrap (currently
Mac acknowledgement/pair polling) and `pipeline-runner-connection.cjs` qualification
refresh/wake. Do not call the async Windows helper as the current synchronous Mac
probe. Keep a single in-flight refresh per actual socket, keep heartbeats active,
and discard a result if that socket closed/replaced while awaiting. Clear Windows
capability on every connection; require that same authenticated wake to advertise
Windows version 2. The deployed Worker must include PR1467 merge
`524554a19852532f122a2a8e3dde8fe94658db18`; an older generic capability or Worker
source label is insufficient. Persist the returned verified wrapper through the
owner's protected writer before pair readiness. These existing files remain the
exclusive owner's integration work, not part of this source change.
Do **not** enable ordinary Windows command claims until that owner has integrated
explicit platform/host routing. The existing unscoped `action: claim` queue may
contain macOS/Tart work; an authenticated Windows command socket must not consume
it. Listener handoff readiness and safe ordinary command routing are distinct
activation gates. The runner sends `platform: win` on Windows command
`claim`, `feature-pending` and `host-feature-pending` hooks; the matching
backend routing contract must be deployed before activation. Non-Windows hooks
retain their existing request shape; other global inventory/control hooks also
need explicit original-host scope or must remain held.

New module: `pipeline-windows-listener-handoff.cjs`. All native/backend methods
are **async**. Existing owner wiring must await them while continuing lease and
socket heartbeats; it must not synchronously block those protocols.

- `captureWindowsListenerProfile({configurationPath})` observes actual original
  Windows identity and existing publisher, returning the four-field profile and
  public publisher challenge. This is a preflight, not backend admission.
- `prepareWindowsListenerHandoff(input)` accepts the exact closed input documented
  in the private schema: config path, listener kind/job/source/sourceRoot,
  `nextTaskXmlSha256`, original old PID/birth/script/current task XML hash, Node
  executable/hash, and `initialCommandListener`. It re-reads actual native source,
  task, PID, identity and idle state before one authenticated prepare request.
  Result is `{handoff,file}`. Persist this `prepared` wrapper privately before
  attempting any selector change. Private stage tickets are UUIDs, not hashes.
- `attemptWindowsListenerHandoff(wrapperBytes)` rechecks the original idle owner
  and all frozen custody before a one-shot attempt. Persist the returned
  `attempted` wrapper before changing the task. On timeout/uncertainty, inspect
  with `windowsListenerHandoffStatus(wrapperBytes)`; never automatically replay.
- The owner alone uses its existing canonical updater to apply the exact frozen
  next Task XML, including `AGLIT_PIPELINE_RUNNER_CONFIG` and
  `AGLIT_PIPELINE_WINDOWS_LISTENER_HANDOFF` in the selected launcher environment.
  Wrapper path is
  `<stateDirectory>\windows-listener-handoffs\<jobId>-<build|commands>.json`.
  Task names are `Aglit-Pipeline-Windows-Build` and
  `Aglit-Pipeline-Windows-Commands`. Validate these names with the live owner before
  adoption; do not silently alias another task.
- Actual successor calls `acknowledgeWindowsListenerStartup()` once. It validates
  current Node argv, image/hash, actual token SID/PIDbirth, canonical source and
  task XML/running instance ancestry, config/three credentials and publisher;
  ready uses its own build or command plus ingress credentials and **no release
  lease field**. It returns the `verified` wrapper for protected persistence.
  The canonical runner atomically persists that returned wrapper only after the
  acknowledgement completes, before waiting for the verified pair. A native
  operator must not reconstruct a verified wrapper from an intermediate status
  response while the successor still holds its original handoff bytes.
  A module-local occurrence is recorded only after the backend ready receipt and
  a second actual native occurrence read. Later process restart remains
  authenticated but unqualified until a newly authorized handoff acknowledgement.
- `windowsHandoffPairReady()` is filesystem-only polling while either wrapper is
  absent/unverified. No native/Git subprocesses or ordinary runner work should be
  started before this bootstrap gate. Both plans must have identical immutable
  profile/source/config/three credential digests.
- `nativeWindowsDesktopQualification(channel,{supportedVersion:2})` returns
  `{ticket,proof}` only for `builds`/`commands`, the actually acknowledged current
  process and the fresh verified pair. It re-admits both private wrapper files
  and original source/config/credentials/publisher/native process. A verified pair does not
  expire because its original preparation timestamp gets older; preparation
  expiry applies only while prepared/attempted. Fresh actual native evidence and
  the same acknowledged process occurrence remain required. Both separate
  authenticated sockets must be accepted by the backend, which checks Windowsv3
  profile/job/source/per-kind ticket/PIDbirth. Files alone cannot qualify.

Prepare/attempt/status require the unchanged private
`AGLIT_PIPELINE_RELEASE_AUTHORIZATION` with `{jobId,lease,configPath}` and matching
`AGLIT_PIPELINE_RESOURCE_JOB_ID`. Successor ready never reads that lease file.
The original task/source/config and publisher are frozen across stages. The
backend uses one immutable closed profile:
`{configurationDigest,publisherKeyId,physicalHardwareId,runtimeSid}`.

## Initial command listener

Absence must be proved, not represented by a fake PID. For a first command task,
`initialCommandListener:true` is permitted only for `commands`. `oldPid`,
`oldBirthDigest`, `oldScript`, `oldScriptSha256`, and current `taskXmlSha256` must all be null. The
read-only probe requires the canonical task to be genuinely not found (other
COM errors fail closed), and no original-SID Node command listener. The absence
check is repeated before attempt. The backend permits this only after the same
job's build-ready stage. The next task XML hash remains required. Actual new task,
process, native identity and source are checked normally at successor ready.
Ordinary build/commands updates require all original owner fields.

## Native proof and remaining adoption gates

The new PowerShell source is frozen and admitted before its bytes are passed via
EncodedCommand; all request data travels over bounded stdin, never interpolation.
It uses canonical Windows PowerShell/PSModulePath, fixed imports, native process
handles, exact token SID/image/creation time, parsed actual command lines and
registered task XML/principal/instance lineage. WMI queries have per-operation
timeouts, output and owned-child lifetimes are bounded. It runs no caller script,
task operation or VM query. The public Git source must be clean at the selected
SHA/tree and retain the existing original private source-owner record.

Source-only contract checks and syntax checks do **not** establish live Windows
qualification. Local owner gates remain: native PowerShell 5.1/C# parsing,
actual build task running-instance ancestry/XML roundtrip, protected publisher and
minimum role provisioning, canonical paired owner wiring/atomic persistence,
first command-task absence/setup, explicitly queued listenerUpdate v3 job and
both live authenticated sockets receiving the backend v2 proof. No native action
or ready claim is performed by this source change.

Historical physical identity anchor: task-owned public receipt
`/private/tmp/aglit-windows-public-readiness-retry-observed-20261017.json`, SHA256
`002514a5983d460aa6f446098fb0554c47091be4d7aebd49460dfd9d22fa4937`,
records actual `hostUuid` above and passed native Scope/Token checks. Its separate
DPAPI failure is not replayed or generalized. This source still rechecks actual
hardware/token before admitting a handoff; a historical receipt alone cannot
qualify a live listener.

## Canonical original-owner update driver

The original Windows owner can run the following committed phases from the same
clean, owner-admitted source revision selected by an explicitly queued Windows
listener job. The earlier `pipeline-runner.cjs update-listeners` entry remains
Mac-only. These phases never create credentials, change an ACL, grant access,
reconstruct a verified wrapper or acknowledge a successor on its behalf.

1. Under the existing original **Limited Interactive** shiki token, run
   `node scripts/deploy/pipeline-windows-listener-plan.cjs JOB_ID SOURCE_SHA PREDECESSOR_JOB_ID`.
   The predecessor must be the retained successful original pair operation. Its
   protected per-kind receipts and verified wrappers supply the original source,
   PID, birth and task XML; actual native reads must match. The plan freezes both
   old/next XML, the exact existing task DACL and engine PID, config, source and
   publisher. It writes a new private operation directory only after both native
   idle checks succeed. Record the returned plan SHA256. The native probe returns
   a distinct no-proof busy exit while children remain; the owner waits
   asynchronously for at most 90 seconds for actual closure. It returns a full
   idle proof only when both child checks are empty. Unknown errors fail
   immediately and children are never stopped by this wait.
2. From that same standard token and immutable source, run
   `node scripts/deploy/pipeline-windows-listener-owner.cjs --execute JOB_ID SOURCE_SHA PLAN_SHA256`.
   The owner admits the source/profile and private plan, claims only the exact
   queued job and keeps its real lease alive. It persists the actual prepared
   wrapper before one attempt and the attempted wrapper before asking for task
   replacement. The private `native-owner-status.json` and hash-only stdout mark
   `awaiting-build-task-replacement`, then the corresponding commands stage.
   A null claim remains unclaimed; identical original task checkpoints may be
   reread on another admission attempt, but lease/attempt/verified files are never
   replayed or overwritten as a recovery shortcut.
3. Only while the matching stage is awaiting replacement, the existing elevated
   original Windows owner runs `pipeline-windows-listener-task-control.ps1` from
   that same revision. Supply one bounded stdin JSON object with exactly
   `jobId`, `source`, `planSha256`, `kind` (`build` or `commands`), and
   `authorizerSha256` (the reviewed SHA256 of sibling
   `pipeline-windows-listener-task-control.cjs`). It holds that exact source,
   re-admits the actual lease/stage/profile, clean source, native original
   task/PID/birth/image and idleness before control. It stops only the original
   registered task, holds both old process occurrences until proven closed,
   archives only the exact stopped singleton, then registers the frozen next XML
   with the original DACL and `DONT_ADD_PRINCIPAL_ACE`. Limited Interactive and
   every other frozen task setting remain unchanged. A changed selector, reused
   PID, active child, unknown lock or uncertain operation fails closed. There is
   no automatic retry, rollback, task alias or general lock clearing.
4. The canonical successor completes its own native/backend acknowledgement and
   atomically writes its own returned verified wrapper. The standard owner only
   observes that same wrapper and actual backend PID/birth before proceeding to
   commands. It writes the final listener-only resource receipt and sends normal
   completion after both actual successor receipts. A registered/running task is
   never a readiness receipt. Verify both live authenticated socket proofs
   separately before describing the pair as desktop-CD qualified.

The elevated task controller writes no lease, handoff, credential, configuration
or verified receipt. Its only file mutation is the guarded rename of the exact
stopped original PID lock into the private operation directory; an original
process that removed its own lock during shutdown is recorded as absent. The
standard owner creates and admits private atomic files under its unchanged
original SID/SYSTEM namespace. After any uncertain outcome, retain all files and
original records and inspect; do not reconstruct a phase or rerun an attempt.
The strict native idle contract still needs a genuinely child-free original
listener. Background verification probes are allowed to finish within the
bounded wait; their presence is never treated as an idle proof or ignored.

### Live singleton lifetime

A running original listener keeps a WRITE-access singleton descriptor open. Its
PID file is observed through a dedicated bounded live-read phase after the
controller holds and rechecks the exact original process occurrences, task XML,
source, profile and admitted attempt. This observation supplies only the original
file identity/stamps and matching PID bytes; it does not prove immutable custody
or authorize task control. After the real task/process closure, archival still
requires the unchanged native immutable-file owner/DACL/no-writer check and the
same file identity/stamps/hash. Code, credentials, configuration and private
handoff custody keep their existing strict readers throughout. No generic
file-sharing guard is relaxed, and an unknown post-closure writer still blocks
archival and successor startup.


### Interrupted update of an existing original pair

The read-only inspector admits a retained original-pair owner plan only while
both original listeners are still live, idle, and bound to their saved task XML,
DACL, engine, PID/birth, source/profile and verified command-predecessor receipt.
The original build wrapper must remain attempted, the original owner must be
closed with a stale lease checkpoint, and no proposed successor, command-stage
handoff, adoption, verified receipt or stopped-lock evidence may exist. Legacy
prewritten command XML is admitted only as exact private planning metadata from
that same frozen plan; all original evidence is retained. The existing legacy
inspection path and backend reconciliation receipt contract remain unchanged.

New owners persist each next-task XML only when entering that actual stage. In
particular, command next-task metadata is written after the real build successor
acknowledgement, before preparing its own command handoff. No task operation or
startup acknowledgement is performed by inspection.

The original-pair inspector finishes all asynchronous source, ancestry, publisher
profile and authorization checks before its final native paired observation.
That read-only observation holds both original listener and engine occurrences,
rechecks exact task XML/DACL/action ancestry and executable/source hashes, rejects
proposed successors, and queries both original child trees together. Any child
returns busy and may close naturally within the bounded wait; none is ignored or
stopped. The receipt uses this final native checkedAt, with no later source or
authorization await and no timestamp refresh over sequential snapshots.
