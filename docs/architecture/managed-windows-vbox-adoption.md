# Native managed Windows VirtualBox adoption

The administrative adoption record uses the separate
[`aglit-managed-windows-vbox-enrollment-v1` schema](../../packages/host-app/schema/managed-windows-vbox-enrollment.schema.json).
The existing Hyper-V schema and enrollment command keep their original meaning.
The new record is an adoption fence and a set of expected pins. It never proves
restoration, enrollment, employee authentication or runtime readiness.

The fixed record is `%ProgramData%\Aglit AI Host Controller\managed\host-vm-enrollment.json`.
Once present, Host must select the managed restoration path and deny fresh local
customer configuration or activation. Missing, partial, invalid or conflicting
managed metadata must fail closed. The shared
`parseCustomerManagedWindowsVBoxEnrollment` parser returns protocol data only;
its return value is never a native capability.

## Administrative writer

`packages/host-app/scripts/managed/enroll-windows-vbox.ps1` runs in native Windows
x64 PowerShell as the same existing runtime user, elevated to administrator. Its
required arguments are `RegistryPath`, `RegistrySha256`, `DeviceId`, `RuntimeUser`,
`RetiredEnrollmentSha256`, `RestoreOperationId`, `GuestSid` and
`EnrollmentRevision`. They contain no guest password, credential path, agent ID,
executable, guest command, backup root or replacement host selector.

The reviewed registry byte hash, original protected retired Hyper-V enrollment,
actual local account SID, physical hardware binding, DNS address assigned to a
local interface and registered RSA SPKI key must agree. The retired enrollment
retains the historical original VM ID/name and its original registry hash; the
new record also pins the current reviewed registry bytes. The original Hyper-V
UUID must be absent, with no Hyper-V worker/viewer or active qualification scope.
The command observes those facts before acquiring the existing fixed one-byte
qualification serialization lock, then repeats them under its exclusive lock
before creating the record and after writing it. It creates no qualification
request, checkpoint, receipt or lock.

The native writer holds canonical non-reparse parent handles, verifies native
owner/DACLs and single-link files, and retains current file identities, security
descriptors and bytes through commit. It checks the fixed private Host
`%APPDATA%\Aglit Customer Host\customer-windows-guests-v1` tree: `current.json`
must be the real setup-phase owner for that user/physical host; provisioning is
held as ciphertext; the fixed Oracle-signed `VBoxManage.exe` must report that
exact private registry, VM name, UUID and configuration path. The observed XML
must use the existing private native execution/NAT/media boundary with no host
sharing, forwarding, clipboard, drag/drop or remote display. It does not import
a global VirtualBox VM or move one to another physical host.

Private Host directories require the existing runtime-owned protected DACL;
Host-created files may inherit only runtime/SYSTEM full control from that
protected parent. Administrative records/directories require protected
administrator/SYSTEM ownership with at most read access for the runtime SID.
The existing Windows ProgramData ancestor exception admits only its exact
SYSTEM-owned protected DACL's explicit Users Write/ContainerInherit ACE, with no
duplicate or additional nonprivileged writable ACE effective on that ancestor.
It never applies to private or administrative children.

The new fixed record is created with native `CREATE_NEW` and its protected DACL
already applied. An existing file, collision or any failed native check blocks;
the command never overwrites or repairs it. A partial record remains protected
for inspection and continues to block activation. There is no automatic retry or
cleanup. The output reports an adoption fence with `ready: false` and
`restorationVerified: false`. Its observed configuration digest is an audit
snapshot, not a permanent pin on mutable VirtualBox state or resources.

## Runtime admission and restoration

```mermaid
flowchart LR
  Registry[Reviewed registry and retired original enrollment] --> Native[Same original host and native private VBox checks]
  Native --> Fence[Protected adoption record bound to restore operation]
  Fence --> Runtime[Main-only native admission and sealed owner verification]
  Runtime --> Restore[Exact protected restore plan and original employee data]
  Restore --> Challenge[Live original guest-key challenge]
  Challenge --> Auth[Normal backend authentication and managed activation]
```

`guestSid` and `enrollmentRevision` are expected native-owner pins. This command
does not decrypt provisioning and cannot claim that its ciphertext is enrolled.
The Host runtime must load its genuine sealed provisioning internally, compare
the actual `CustomerWindowsGuestLocalOwner`, and independently verify the live
guest hardware/SID and native owner revision. It must match the exact protected
restore operation and freshly challenge the guest's original registered private
key before normal backend authentication and activation. Claimed IDs, roles,
record presence, restore receipts and ready flags grant no access.

The current/provisioning digests pin initial admission bytes. A consumer must not
silently accept changed sealed bytes or refresh these pins from a request. Any
later native-owned transition must preserve its own authoritative custody and
revalidate the same original employee/host/VM/key. Runtime Node selection comes
from the genuine verified installed guest baseline; this record accepts no Node
path or credential location.

The administrative writer alone does not stage adoption, install Host, restore
data, mutate a VM, grant access or establish live migration acceptance. Native
execution requires independent review and the already authorized original-device
workflow.

## Host composition and continuity

Full Windows Host artifacts advertise the closed
`managed-windows-assets.json` descriptor and carry the exact canonical public
managed-device signer selected from the frozen source commit. The packager
checks those source bytes, the descriptor schema and privacy rules before and
after copying. Existing-VM-only artifacts do not advertise this restoration
capability. Operator commands must reject an older artifact before invoking it.

Host dispatches the fixed native enrollment to the original Hyper-V adapter or
the new VBox adapter. Unknown, unreadable, partial and conflicting records never
fall through to fresh customer setup. VBox admission repeats native original
host/account, retired enrollment, actual private Oracle VM and sealed owner
checks. Main-only binding capabilities are minted after those checks; a parsed
record or structurally matching object cannot be used instead.

The installed Host accepts one closed
`--aglit-managed-windows-employee-restore=<base64url selector>` argument. Its
selector contains only version, kind, operation UUID and protected plan SHA-256.
It requires an existing private profile and exclusive primary-instance lock,
then waits for Electron's actual protected storage readiness. An existing primary
ignores this selector and continues running. The standalone operation opens no
window or HTTP server. It holds native protected plan, payload and parent handles
through the fixed runtime restore/bootstrap, joins its owned helpers, and emits
observations only. Its output is not migration or release acceptance.

The supported sequence is original native retirement, full Host installation,
native factory VM creation and owner enrollment (before local customer
activation), administrative adoption fence, protected source staging, and the
standalone restore/bootstrap. The operator must use the existing Host setup and
bootstrap lifecycle rather than fabricating current/provisioning/checkpoint
files. Source adapters must independently prove the original backups; a cleared
operational hold does not manufacture missing backup evidence.

Ordinary managed startup opens the existing signed guest UI, retaining the
restored application profile and registered private key. Host reconnect reuses
the Mac `createManagedViewerRecovery` policy. It owns viewer transport only and
does not launch, stop or restart the VM, Desktop supervisor, signer or provider
work. Actual guest key possession and normal backend authorization remain
required. Fresh local-customer configuration is never used for restored managed
employees.

Public Host polling now downloads and verifies on the shared Mac/Windows path
without invoking automatic quit/relaunch. A staged installer is not an installed
or verified release. The existing native handoff does not yet preserve every
Host viewer stream, so idle detection cannot justify automatic installation.
Managed VBox does not mount the old Hyper-V update-custody endpoint. Guest
Desktop keeps the shared generation updater; active provider and Codex work
remain pinned to their original generation until drained.

Keep package-CD progression disabled until the actual managed Windows collector
proves runtime, remote access, real model/tool work, reopen and owned-helper
closure on the named original host. The local-customer-only verification suite,
source checks, staged downloads and restore/bootstrap observations do not prove
those outcomes. Native read-only image projection and external-work evidence
must also be admitted by their supported source adapter before any restoration.

The Windows VBox release adapter reuses the Mac collector's eight audited
computer, file, browser, download and terminal checks through the ordinary
managed SDK. Its distinct `aglit-windows-managed-public-release-proof-v1`
envelope binds the exact public ZIP, current native enrollment and actual
runtime process. This tools-only check explicitly dispatches no provider run;
it does not replace the migration's model, remote-viewer or reopen acceptance.
Completed verification may only re-observe its original retained guest proof;
a missing proof or different serving generation must not start fresh work.
## Preserving an adopted guest during Host installation

The ordinary `install-shared-host-controller.ps1` wrapper recognizes this
separate administrative VBox kind before its legacy Hyper-V branch. An
administrative record cannot select `-CurrentCustomer` to bypass its native
checks, and an adopted VBox uses the full customer Host artifact.

A live process in the exact installed Host directory blocks before update-pipe
contact, backup staging or NSIS execution. There is no admitted VBox update
handoff yet. The wrapper never asks the old Hyper-V broker or a local-customer
descriptor to detach this Host and never terminates Host, the guest, a signer or
a viewer. Shared public polling stages and verifies packages; this route adds no
automatic installer launch. Apply remains deferred until Host has naturally
closed through its ordinary lifecycle.

With Host already closed, the helper captures a distinct in-process
`aglit-managed-windows-vbox-install-preservation-v1` observation. It validates
the closed adoption schema, protected original/archived enrollment and physical
host binding, original UUID absence, native Oracle VM/configuration/media, private
current record and sealed bytes, and any settled resource journal. It holds the
existing qualification lock exclusively and rejects an active scope. Canonical
non-reparse parent handles, single-link files, native owner/DACLs, exact stable
file identities and bounded byte snapshots remain held through installation and
provenance writing. Configured media must stay within the existing private
native NAT/no-sharing policy. A running guest VDI retains its file identity with
normal write sharing; the helper does not hash its changing disk contents.

The wrapper repeats the actual native VM power/identity observation before NSIS
and after installation. Its completed installation receipt reports native
custody and enrollment preservation, with desktop/model verification still
false. It carries no synthetic `guestSha256`, guest handoff or runtime-ready
claim. The current/provisioning bytes must still match their exact administrative
adoption pins. Any changed owner or ciphertext blocks installation; a future
rebind requires its own genuine native transition. Installation never refreshes
these pins or authenticates the encrypted contents.
