# Pipeline host controller updates

Pipeline distinguishes the host controller installer from the desktop runtime in
its VM. Commands explicitly select `deploymentTarget: host-controller` on build,
canary and promote. Omission preserves existing guest desktop behavior. A host
release cannot be deployed through an implicit guest command, and guest releases
cannot be promoted as host installers.

The shared customer installer is the only admitted host package. The native build
adapter admits an existing producer output and seals its immutable source commit,
installer SHA-256, platform and installed version in `build.hostControllerInstallers`.
This admission does not assert that a native compilation or fleet rollout ran.
The runner binds that sealed build to the original registered physical target.
It verifies installed host entry/signature and retained enrollment/VM before
reporting a closed `hostControllerReceipts` completion. Windows remains explicitly
unsigned under the existing release decision; its receipt never claims a verified
publisher signature. Mac admission requires the notarized Developer ID path.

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
Native installer signatures, original enrollment and VM preservation remain
mandatory before a successful host receipt.

A closed failed host CD build can be retried explicitly in Pipeline after its
blocker is resolved. The existing audited policy transaction advances its
revision once; fresh source and original-target admission are still required.
The new rollout preserves the failed attempt in history. Repeated observations
do not retry it, verified releases are not rebuilt by this action, and active or
uncertain rollouts and failed deployments keep their original recovery gates.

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
observation does not establish a usable Windows publisher or a signed installer;
the native signing and original-host acceptance gates remain separate.
