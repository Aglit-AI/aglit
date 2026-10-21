# Original Windows employee data restoration

The existing Windows bootstrap has three early, mutually exclusive original-host
operator modes. Neither reaches the legacy Hyper-V bootstrap, imports physical
user accounts, or executes renderer-provided code. This is employee restoration,
separate from fresh customer-download qualification and package publication.

## Retiring the original Hyper-V selector

Use the existing `enroll-windows-hyperv.ps1 -Retire` entry with the exact reviewed
registry and original enrollment hash. The canonical retirement primitive holds
the protected controller, managed directory and original selector before checking
the original registered host, runtime SID, hardware/DNS binding, absent original
Hyper-V object, absent Hyper-V workers and inactive qualification. Only after those
checks may it create a missing fixed `customer-qualification-maintenance` child,
with an Admins/SYSTEM-only protected DACL at creation, and its existing fixed lock.
It holds the directory and rechecks the same native scope under the exclusive lock
before the non-overwriting selector archive rename. An existing directory is
admitted unchanged or rejected; no ACL repair, qualification job, replacement VM,
helper staging or data movement is part of retirement. A pre-rename admission
failure preserves the original selector and any created fixed maintenance metadata.

## Preparing a new native guest before adoption

`-ManagedVBoxEmployeePrepare` launches only the supported installed full Host's
`--aglit-managed-windows-employee-prepare` selector. Use its separate
`-PrepareOperationId` and `-PrepareRequestSha256`, the exact inspected Host
source/EXE/ASAR/entry pins listed below, and the mandatory
`-ExpectedHostAssetsSha256` of the reviewed artifact's
`resources/managed-windows-assets.json`. The new closed descriptor explicitly
advertises `prepareSelectorVersion: 1` alongside `restoreSelectorVersion: 1`.
The installed descriptor must match that exact reviewed SHA, source and fixed
signer bytes. Missing capability, unknown fields/version, an old descriptor,
mixed modes/legacy arguments or any changed artifact blocks before launching an
executable. A version or desired commit alone never proves this capability.

The only preparation input resolves to the protected fixed
`managed/employee-prepares/<operationId>/plan.json` below the native ProgramData
controller directory. It follows the shared closed factory schema. The operator
must already have staged its admitted `registry.json`, exact official
`windows11.iso`, and separate `windows-license-acknowledgment.json` written only
after actual human confirmation of the Windows license prerequisite. The
bootstrap reads that acknowledgment; it never manufactures consent or downloads
media. Native original-host/retirement/image/license and fresh-factory checks
remain the Host coordinator's authority before VM creation.

Use `stage-managed-windows-employee-prepare.ps1 -PlanPath <existing-plan.json>
-PlanSha256 <exact-plan-sha256> -RegistryPath <reviewed-registry.json>
-WindowsIsoPath <verified-Microsoft.iso>` as the original runtime user in elevated
x64 Windows PowerShell. Direct `powershell.exe -File` and nested script invocations
both reject unknown arguments before staging. To stage an already human-confirmed acknowledgment in the
same operation, supply both `-WindowsLicenseAcknowledgmentPath <existing-ack.json>`
and `-WindowsLicenseAcknowledgmentSha256 <exact-ack-sha256>`. The helper admits the
unchanged closed acknowledgment schema and requires the same operation and image
as the held plan, with `windowsLicenseConfirmed: true`. It copies the exact bytes
to the fixed acknowledgment leaf using CREATE_NEW and a protected Admins/SYSTEM
full-control DACL plus original-runtime-SID read access at creation, then publishes
the plan last. Held plan/source bytes are rechecked before and after copying.
Missing, mismatched, changed or unknown input rejects; existing/partial operation
output is preserved, never overwritten or repaired. Supplying neither optional
argument retains the original three-file staging behavior and reports
`licenseAcknowledgmentCreated: false`; supplying both reports true only after the
existing acknowledgment was copied. Neither mode creates consent, launches a Host
or guest, or establishes readiness. The installed Host is not required for this
metadata/media staging step; native original-host retirement, source custody,
inactive qualification and exclusive maintenance-lock checks still apply.

The bootstrap rejects an existing or unobservable installed Host, then holds the
exact EXE, ASAR, entry, descriptor, signer, plan and acknowledgment against writes
and deletion through its owned child's lifetime. It passes only the canonical
closed selector, accepts only the bounded real observed owner response after
successful native exit, and never kills, replays or substitutes the original
operation. If its observation window expires it retains custody until the same
native owner naturally exits and reports the operation unresolved. Native
preparation creates/enrolls the fresh guest through the full Host lifecycle but
does not activate Desktop, configure a local-customer agent or claim readiness.
Use the genuine returned native owner pins for the separately reviewed
administrative adoption and app-state restoration path below.

Existing restore/stage modes accept their original closed restore-only descriptor
or the new closed descriptor with the explicit prepare capability. They cannot
use preparation-only arguments. No preparation or device operation is performed
by the schema, packaging or bootstrap source change itself.

## Restoring the original employee

The administrator first admits the original registry, retired protected selector,
same physical host/runtime SID and genuine new VBox enrollment through the normal
native adoption boundary. Its protected enrollment binds one restore operation.
The fixed operation directory is below ProgramData's Aglit Host Controller
`managed/employee-restores/<operationId>` directory. Admins/SYSTEM write it; only
the original runtime SID additionally reads it. No request accepts an absolute
source/destination path, guest password, agent ID, command or alternative host.

`request.json` follows the shared closed request schema. `registry.json` contains
the exact original reviewed registry bytes pinned by native enrollment. Source
leaves resolve beneath that SID's registered profile and existing
`.aglit-ai/retired-guests` directory. Native host/registry/selector, retirement,
custody, coherent SQL/WAL/SHM, critical identity and complete manifest evidence are
required before the first staging write. The reusable custody interop type is
loaded from the reviewed helper source; no qualification lifecycle, lock or
receipt is executed or created by that import.

Run the existing bootstrap with `-StageManagedVBoxEmployeeRestore`, the bound
`-RestoreOperationId`, and the exact inspected installed Host source/EXE/ASAR/entry
pins (`-ExpectedHostSourceCommit`, `-ExpectedHostExecutableSha256`,
`-ExpectedHostAsarSha256`, `-ExpectedHostEntrySha256`). An explicitly accepted
unsigned Windows artifact additionally uses `-AllowUnsignedManagedHost`. These
pins must come from the actual inspected release, never from a desired version.
The installed Host must carry the closed managed-assets descriptor and canonical
signer pin. Missing capability metadata fails before any executable is launched.

The tree stage holds each manifest against writes/deletes through hash admission
and parsing, accounts for every regular-file row and
streams admitted bytes into one flat ZIP while hashing the bytes actually copied.
It records exclusions for old native/SDK/deployment/checkpoint authority and old
Windows authentication support, whose original bytes remain in custody. Source
links remain preserved metadata; this adapter never recreates links. Original
durable `.aglit-ai` work and externally referenced user paths stay under the
original guest home, while app data goes to the normal managed Desktop profile.
Case collisions, unknown path classes, source changes and existing payloads fail.
Fifty GiB of host reserve is required in addition to the uncompressed payload
budget; guest disk admission remains a separate native requirement.

Successful staging creates `payload.zip` and a hash-pinned `plan.json`; it returns
the closed selector. Partial staging retains its exact pending marker and partial
archive. It is not automatically retried or cleaned up. Apply through the same
bootstrap with `-ManagedVBoxEmployeeRestore`, the operation ID and returned
`-RestoreRequestSha256`, retaining the same inspected Host pins. The installed
Host's ephemeral native mode requires absence of an existing primary; it never
quits or replaces one. Do not send the selector to an older binary or substitute
another executable when capability admission fails.

The native runtime first stages the actual admitted Desktop baseline without
launching it, then transfers the archive once through its private VBox transport.
The fixed guest program admits complete ZIP inventory/destination collision checks
before restoring data, retains a pending sentinel throughout partial restoration,
verifies copied file hashes and runs only the admitted bundled Node/SQLite worker
closure for canonical root-record readback and an actual original RSA challenge.
It creates no customer local-owner configuration receipt and starts no Desktop,
provider or signer. It writes its real readback result to the operation's private
`completed.json`, then removes only that operation's profile pending sentinel.
Normal managed bootstrap, real model-gateway preflight and product/continuity
acceptance remain required; a data-restoration result is not those outcomes.

Source coverage is deliberately bounded. The verified user-tree adapter
requires the main, external-work and common-work manifests plus their original
verification records. A critical-only backup without external-work custody is
unsupported for full preservation. The separate `verified-app-state-reset-v1`
adapter is for the user's explicitly authorized app-state reset scope. It requires
the one verified app-state manifest, pinned standard offline copy-complete and
normal retirement/verification records, original registered RSA key and coherent
SQL/WAL/SHM evidence, preserves all retained backups, and never copies external
work. Its closed source record explicitly says
`externalWork: "not-restored-by-user-authorized-reset"`; successful app-state
restoration does not mean missing external work was recovered. This scope label
grants no backend authority or alternative-host permission.
The reset manifest rows are exactly `bytes,path,sha256`; the standard read-only
every-file SHA verification receipt supplies their source provenance. It does not
invent the later tree adapter's `sourceHashMethod` field or critical-proof file.

The read-only image adapter instead requires the actual pinned
whole-image-copy, critical-state and normal-retirement proofs, with the retained
standalone VHDX hash/length. It holds that exact private file against writes and
deletion, attaches it with read-only/no-drive-letter flags and nonpersistent native
handle lifetime, verifies actual read-only disk/partition/volume identity, and
inventories only the original guest user's directory before copying. It never
registers, converts or boots the image, changes source ACLs, or imports Windows
accounts. Existing administrator backup/volume privileges are scoped and restored.
The original profile's non-app Windows support remains in the image; external
files retain their original guest-home paths. Reparse data remains passive in the
inventory, with no links re-created. The exact owned attachment is detached in
cleanup. Missing Hyper-V/Storage metadata APIs, encryption or unreadable source
data, identity mismatch, an already attached image, or unknown native custody
fails closed. This source implementation has not been exercised against a device;
source parsing and native compilation do not imply lifecycle qualification.
