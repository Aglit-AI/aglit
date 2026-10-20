# Aglit guidance

Managed Mac startup runs Tart with `--no-graphics`; the Aglit host app owns the
visible device view and input. Both the bootstrap path and the generated
launchd watchdog retain this mode, including the existing VNC setup transport.
Do not convert an already running graphical VM by starting a second Tart owner.
Install the corrected launcher for its next activation, checkpoint and drain
original work, then coordinate one normal stop/start of that same registered VM.
An existing watchdog keeps its loaded code until that controlled activation.
Preserve the original VM disk, identity, profiles and held approvals. Verify
actual video, pointer and keyboard input inside Aglit after recovery; hiding the
Tart window alone is not migration acceptance. Never atomically replace a live
Tart `config.json`: it can detach the VM's lock from the named inode. If a legacy
byte pin needs an identical-value repair, retain the original inode and first
prove native canonical equality. Prefer the additive canonical enrollment pin
after the compatible signed host is installed.

Runtime drain status counts logical provider work, pending approvals and in-flight
tools together with resident native provider PIDs. Stopped/ended history without
any of those owners does not block retirement. Released or finalized providers
with a live PID remain blocking until native exit; known other-generation owners
are excluded from the current runtime's resident view. A live provider with unknown
owner metadata remains blocking. Drain reads preserve invocation history and task
linkage checks; do not delete records or force-release a provider to obtain zero.

This guide now lives in the [aglit-deploy-device-identity skill](../../skills/aglit-deploy-device-identity/SKILL.md). Its [maintained reference](../../skills/aglit-deploy-device-identity/references/guidance.md) preserves the detailed guidance.

Pipeline login starts on the shared `https://aglit.ai` homepage. Its session-sync
bridge accepts that exact source only when the receiving origin is
`https://pipelines.aglit.ai`; the persisted session, CSRF token and Pipeline
operator allowlist remain required. An allowed handoff origin grants no device
or deployment access.

Each screen-capture helper signing invocation waits at most five minutes for the assigned guest’s native keychain approval. A timeout fails the build without admitting an unsigned helper; retry with the guest available to approve the matching prompt. Signature inspection is bounded to fifteen seconds per command. This timeout applies to new builds and does not terminate an existing release job.

Pipeline prefers delta transport by default (`preferDeltaTransfers: false` explicitly selects full transport). On managed Macs, a valid signed host cache with the same bundle identifier is cloned into an isolated incoming bundle. Rsync sends changed bytes; the reconstructed bundle must pass deep strict signature validation and match the source CDHash and build-info digest before normal guest admission. Missing baselines, unsupported cloning or failed verification fall back to the complete installer transport. This changes transport only: build provenance, native installer admission, immutable guest activation, health and rollback gates remain mandatory. Windows retains its native installer transport until a verified delta adapter is available. Rsync statistics report actual literal/matched bytes.

```mermaid
flowchart LR
  A[Verify signed installer archive] --> B{Verified host baseline and clone available?}
  B -->|yes| C[Rsync changed bytes into owned clone]
  B -->|no| F[Transfer full installer]
  C --> D{Source signature and build digest match?}
  D -->|no| F
  D -->|yes| E[Normal native admission and immutable activation]
  F --> E
  E --> H[Health and identity checks with rollback protection]
```

Pipeline standard-archive packaging accepts the isolated job directory alongside its candidate artifact root as well as the original sibling build root. Both layouts require the exact job/source/output manifest binding and canonical, non-symlink private candidate and output directories. A retention migration must not weaken those checks or redirect packaging into a shared release directory.

Pipeline native release recovery runs through the independent read-only resource
inspector, without taking or releasing the active compiler's heavy lease. A frozen
inspector predating persistent source provenance cannot verify those preparations;
adopt the reviewed recovery closure and re-observe the exact original job. Preserve
source ownership, empty outputs and Apple observations as separate evidence.

Completed local Xcode output is distinct from a retained cloud archive. The
inspector admits an unsigned local archive only after checking its original Git
input hashes, source-lane ownership, native identity, full archive digest, idle
runner and absence from Apple. The Pipeline resume action copies that exact
archive to a new job, verifies its digest again and resumes signing/export; it
does not compile again or edit the original archive. Any export/upload marker or
unknown output keeps quarantine. Preserve the original native source and run ID
in resumed receipts. Write compile completion before the next network
authorization; retry only bounded transport failures, never authorization denial.
Report compiler cache hit rates and stage durations: a persistent folder alone
does not establish a warm cache. Use Pipeline’s “Check native cache” action for
an unsigned measurement of a frozen, integrated revision in Agle’s existing iOS
lane. The command requires fresh native source capability and the existing
staging gates; it rejects review, paired-release and resume flags. It never loads
Store signing configuration, exports an IPA or calls Apple. Its job receipt
reports elapsed native preparation/compile time and ccache hits/misses/calls.
Zero cacheable calls can mean Xcode reused intermediate products; compare stage
durations before interpreting a zero hit count. Cache-check jobs are excluded
from TestFlight/App Store release status and cannot resume into signing.

Fresh release lanes fetch and verify the exact selected commit before creating a
source ref or reading its sparse profile. Only an existing verified HEAD may be a
fetch negotiation tip. Interrupted initialization may have no HEAD; preserve its
owner record and retry the same lane. The pinned credential helper handles GitHub
credentials through its pipe and is configured before fetch; credentials never
enter checkout receipts or logs.

## iOS review submission without publication

Pipeline's iOS staging release accepts explicit `submitForReview: true`, mutually
exclusive with the legacy `pairedMobileRelease` mode. Staging's deploy switch,
manual QA, time gates, exact source capability observation and live release lease
remain required at queue, claim and every store authorization. Legacy paired
releases and Android retain both transition gates. No production policy is edited.

The staging adapter uploads one signed IPA, waits for Apple processing and verifies
that its exact Apple build ID is `IN_BETA_TESTING`, then attaches that build to the
App Store version. Before review submission it sets and reads back `releaseType:
MANUAL` and the exact attached build ID. Private per-job target receipts bind the
TestFlight ID, review ID and manual-release setting to that one IPA. Failed or
uncertain uploads preserve their original output and quarantine; they are never
retried by reconciliation. App Store approval does not publish a manual-release
version. Publication remains a separately authorized production action.

```mermaid
flowchart LR
  Source[Exact source and staging gates] --> Lease[Existing build lease]
  Lease --> IPA[Build and sign one IPA in persistent lane]
  IPA --> Apple[Upload and verify Apple processing]
  Apple --> Beta[Verify exact build available in TestFlight]
  Beta --> Manual[Attach same build and verify MANUAL release]
  Manual --> Review[Submit for App Store review]
  Review --> Hold[Wait for separate publication authorization]
```

Apple documents [MANUAL release type](https://developer.apple.com/documentation/appstoreconnectapi/appstoreversionupdaterequest/data-data.dictionary/attributes-data.dictionary)
and a [separate manual release request](https://developer.apple.com/documentation/appstoreconnectapi/app-store-version-release-requests)
for approved versions; the review-only staging adapter never creates that request.

Resource workers fetch master and verify selected-commit ancestry inside the
exclusively owned source lane. Concurrent shared-operator fetches can race
`refs/remotes/origin/master` before a workspace exists; an observed ref race must
be reconciled read-only before another attempt. Never delete a shared ref lock or
interrupt its owner. Exact source verification and fresh master ancestry remain
required after moving the fetch into the lane.

The native listener shares its GitHub capability observer with
`scripts/deploy/pipeline-source-observer.cjs`. An on-demand observation uses the
existing source-only runner operation and credentials; it never claims jobs,
changes policy or acquires/releases a build lease. Use it to verify a new adapter
while preserving a live older listener's workers, then adopt the listener after
those workers drain. Its reported capabilities bind the exact observed source,
not the observer checkout; unsupported state-service contracts omit new fields.

The operator's commit listing prefers the fresh native observation, including its
exact per-revision capabilities. A direct GitHub listing is only an informational
fallback when that observation is unavailable; it cannot infer release capability.
Do not discard native capabilities merely because a server GitHub token exists.

Pipeline managed guest shell/runtime modes and their native/public boundaries are documented in [managed VM releases](../architecture/pipeline-managed-runtime.md). The host app retains VM setup/adoption ownership; direct runtime artifacts never restore Git update feeds.

Guest delegation acceptance uses one persisted `delegation-check` intent through the ordinary signed `p1_employee` path. The original enrolled source squad and public-key fingerprints must match the new SDK capability digest. An eligible peer must complete the exact original task/run, show the terminal marker in a successful persisted native tool result, and return the marker after work is terminal with no provider owner. Never select a later run or replay an uncertain create. A valid enrolled singleton squad instead needs the actual audited normal create denial bound to the original execution and exact request digest, explicitly before task/run admission; missing roster, enrollment, capability, or SDK support remains blocked. Reporting lines grant no permission. This is source plumbing until the matching Worker contract, listener, and SDK are adopted and the actual original device evidence is observed.

The separate host-app migration dashboard is removed. Use the standard package Source, Staging, Production and per-device workflow controls; migration acceptance state remains authoritative backend evidence.


For an explicitly authorized same-host Hyper-V retirement, the existing native
administrator enrollment command accepts `-Retire` with the reviewed registry,
original device selector/runtime user and exact `-ExpectedEnrollmentSha256`. It
requires the retained protected enrollment to match those independently checked
registry/native host facts, a successful exact original UUID query observing no
Hyper-V object, no Hyper-V worker/viewer, and no active qualification scope. It
holds the qualification maintenance lock exclusively through the archive and
final observation. If that fixed lock is absent, after the initial original-host
checks it creates only the one-byte lock atomically under the already held,
protected maintenance parent with Administrators ownership and a protected
Administrators/SYSTEM-only DACL. It then repeats the original-host checks under
the same exclusive handle before any rename. An existing lock is never rewritten
or repaired; an inaccessible, busy, invalid or colliding lock blocks. A partial
new lock is preserved for inspection. Missing or unprotected maintenance parents
still block. This initializes serialization only, never qualification state or
acceptance. It archives the same held file object, without overwriting, as
`host-vm-enrollment.retired-<sha256>.json` beside its original protected path. It
does not delete a record, VM, disk, profile or credential, create a replacement
binding, or grant native access. Existing unknown or conflicting names block.

Complete and retain the real retirement/data-custody evidence before invoking
this metadata retirement, including Joe's separate external-work recovery hold.
Run it only after any initial fresh-installer qualification has fully restored
its original checkpoint; no qualification is required when none was started.
Removing the obsolete active Hyper-V selector through
this guarded command lets the normal full customer Host use its existing VBox
setup/current/native-owner custody. Restore and verify the original registered
key/device identity through the existing guest lifecycle before conflicting
first launch, then perform normal configuration, activation, registration and
acceptance. A retired selector is no proof of fresh-customer qualification or
replacement identity. Managed-existing-VM artifacts and their Hyper-V-only
installer/broker paths remain separate; use the full customer artifact for the
authorized replacement. No guest rebuild is required for this operator script. A post-rename native
check failure retains the archived bytes and reports failure; inspect the fixed
names rather than retrying or reconstructing the active selector.
