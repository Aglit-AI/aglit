# Pipeline host controller updates

Pipeline distinguishes the host controller installer from the desktop runtime in
its VM. Commands explicitly select `deploymentTarget: host-controller` on build,
canary and promote. Omission preserves existing guest desktop behavior. A host
release cannot be deployed through an implicit guest command, and guest releases
cannot be promoted as host installers.

The `host-app` package uses the same Source → Staging → Production layout,
transition editor, registered device cohorts, workflows and execution history as
the other Pipeline packages. Its build component is fixed to `host-controller`;
the `desktop-app` package is fixed to `guest-desktop`. Candidates, latest
deployments, workflow children, QA release selection and history follow that
package target, including the bounded host rollout history. A host page never
offers guest generation rollback as host recovery. Both packages still use the
same authoritative desktop transition policies.

Host continuous deployment controls and all registered devices' migration
acceptance remain a supplemental section below the shared stages. Enrollment is
not migration evidence. A newer unresolved host rollout invalidates historical
acceptance; the original installer receipt and its bound native control outcome
are still required. Guest health and capacity in device details describe the
retained VM, separately from host installation.

The shared customer installer is the only admitted host package. The native build
adapter admits an existing producer output and seals its immutable source commit,
installer SHA-256, platform and installed version in `build.hostControllerInstallers`.
This admission does not assert that a native compilation or fleet rollout ran.
The runner binds that sealed build to the original registered physical target.
It verifies installed host entry/signature and retained enrollment/VM before
reporting a closed `hostControllerReceipts` completion. Windows remains explicitly
unsigned under the existing release decision; its receipt never claims a verified
publisher signature. Mac admission requires the notarized Developer ID path.

The Windows host-bridge observer uses that same internal policy only when the
protected runner still allows it, the sealed `managed-windows-host` master recipe
admits the original device and source, and the private native installation receipt
matches the deployment, physical host and exact installer. The closed collector
receives and verifies those bindings, distinguishing the admitted release source
from the actual cached artifact source and its sealed host-input digest. A missing
publisher alone is never admission.
Signed Windows and Mac retain their native publisher checks. The SSH collector's
administrative enrollment query is separate from the application's actual Limited
token control receipts and does not prove those controls succeeded.

```mermaid
flowchart LR
  Source[Selected master revision] --> Artifact[Shared customer installer]
  Artifact --> Seal[Immutable Pipeline build binding]
  Seal --> Gates[Existing policy / workflows / QA / time gates]
  Gates --> Host[Original registered physical host]
  Host --> Receipt[Source / installer / native host admission receipt]
  Receipt --> HostState[Host deployment record]
  Host --> Preserved[Existing VM / enrollment preserved]
  Preserved --> Sanity[Independent guest sanity]
  Sanity --> Promotion[Host production promotion gate]
```

Host receipts are persisted separately on the bounded existing job record. They
never replace a guest generation, invent a guest source revision, or assert desktop,
model-account or browser acceptance. Host canary promotion requires matching
installer receipts for the applicable Squad platform and a later successful guest
sanity job. Guest health rollback continues selecting only guest deployment jobs.

Authentication, operator checks, runner credential scopes, leases, idempotency,
disabled transition switches, automatic cleanup/sanity workflows, manual QA and
time gates stay on their existing authoritative paths. Native adapters still own
measured host capacity and actual install validation. The host path does not reset
guest permissions. Host rollback/reconciliation is unavailable until a separately
bound native host recovery receipt exists; guest generation reconciliation must
never be used to settle a host installation.

Managed Mac adoption recognizes existing official Tart bundles in Applications,
the managed user's `.local/opt/tart.app`, and the exact installed Homebrew wrapper.
Enrollment and the installed controller both retain canonical-bundle and native
publisher checks. They never install Tart, search arbitrary versions, or replace
the original VM to satisfy adoption.

Windows host delivery launches its reviewed local PowerShell adapter with
process-only `RemoteSigned` execution. This supports the default client policy
without writing machine or user policy; managed Group Policy remains effective.
Native installer admission, original enrollment and VM preservation remain
mandatory before a successful host receipt.

Managed Windows hosts use the protected runner's existing
`allowUnsignedWindows === true` policy for internal fleet releases. Its absence,
`false`, or any nonboolean value does not permit unsigned production or delivery.
An unsigned producer must omit the publisher pin; a supplied publisher always
selects signed mode and requires its exact valid Authenticode signature. Signed
builds and native installs reject an unsigned-mode request rather than falling
back when signing fails. This policy creates no certificate, trusted root, IAM
permission or guest access.

```mermaid
flowchart LR
  Config[Protected runner policy] --> Producer[Exact source and target producer]
  Producer --> Build[Native managed host build]
  Build --> Manifest[Closed source and SHA-256 manifest]
  Manifest --> Admission[Current protected policy and sealed release admission]
  Admission --> Transport[Explicit original-host policy delivery]
  Transport --> Install[Native installer policy and enrollment checks]
  Install --> Receipt[Installer receipt and unchanged original VM]
```

Only an exact Boolean policy opt-in reaches an unsigned native build or delivery.
The build translates it into a dedicated managed-only environment setting;
manifest creation independently requires that setting's explicit opt-in. Sealed
release admission rechecks the current runner policy, so disabling it prevents
later deployment of an earlier unsigned build. The transport accepts the policy
separately from artifact metadata and passes `-AllowUnsignedWindows` only for an
unsigned artifact. The native adapter requires that switch, no publisher pin,
an actually `NotSigned` installer, exact source and installer hash, and the
administrator-owned original device/VM enrollment. The managed artifact flavor,
private source custody and guest-preservation checks do not change. This remains
an internal Pipeline release; it does not publish an installer or establish guest
runtime, account, desktop or reconnect acceptance.

A closed failed host CD build can be retried explicitly in Pipeline after its
blocker is resolved. The existing audited policy transaction advances its
revision once; fresh source and original-target admission are still required.
The new rollout preserves the failed attempt in history. Repeated observations
do not retry it, verified releases are not rebuilt by this action, and active or
uncertain rollouts and failed deployments keep their original recovery gates.

Listener-only updates prepare the canonical `release-tooling/runner-<sha>/source`
successor directly. They no longer create a duplicate full source checkout under
the resource job UUID. Reusing a successor requires its original source owner,
exact clean commit and read-only ancestry against the durable integration
checkout's `origin/master`; missing evidence stops preparation. Existing source
files, indexes and Git refs remain unchanged. Fresh preparation registers the
existing tooling lifecycle and retains its process pin until acknowledged job
success or a verified native handoff. Failed or interrupted preparation remains
pinned. Historical source clones without lifecycle evidence remain protected;
this prevention change does not grant cleanup authority for them.

The source schema is `packages/types/schema/public-api.openapi.yaml`. Existing
schema generation materializes ignored API types during builds; no new endpoint,
manual generated client contract or independent permission surface is introduced.

Native Windows builders can observe versioned host recipes through the same
source observer. Admission records live under an owner/SYSTEM-only protected
directory. Reading an inherited record ACL requires holding and rechecking that
original protected parent, the current user's ownership, every effective ACL,
the exact native file identity and bounded bytes. An elevated writer that creates
an Administrators-owned record fails admission. Source/tree, recipe revision,
target bindings and revocations retain the existing closed contract. Recipe
observation does not establish native installer admission or original-host
acceptance; those gates remain separate.

## Native acceptance audit compatibility

The host guest evidence collector reads native registry metadata from the actual
audit response `_meta` and success from `structuredContent`. It also accepts the
historical nested result envelope. The original task/session binding, execution
ID, code digest, approval state, native target and image checks still apply.
