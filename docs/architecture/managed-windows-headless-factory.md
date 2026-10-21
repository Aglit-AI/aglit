# Original-host headless Windows preparation

The installed full Host may receive one canonical base64url selector through
`--aglit-managed-windows-employee-prepare`. The selector schema and parsers are
`packages/host-setup-shared/src/contracts/customer-managed-windows-factory.*`.
The main process must hold its exclusive Electron single-instance lock before
calling `prepareManagedWindowsEmployee`. It creates no Host window or HTTP server.
An already running primary must ignore this selector and remain running.

After canonical original-host enrollment retirement, use
`scripts/deploy/stage-managed-windows-employee-prepare.ps1` as the same runtime
user elevated to native x64 PowerShell. Its closed arguments are `-PlanPath`,
`-PlanSha256`, `-RegistryPath` and `-WindowsIsoPath`. The existing closed factory
plan supplies the registry and image pins; the operator script holds and checks
the actual source bytes and original native identity, then takes the existing
exclusive maintenance lock. It creates the fixed protected operation directory
without overwriting, copies and reads back the ISO and registry, and publishes
the exact plan last. Output remains administrator/SYSTEM owned with read access
for the original runtime SID. A failed partial operation remains protected and
blocks replay; staging creates no VM, native owner, readiness or license record.
The separate human Windows-license acknowledgment described below is still
required before the installed compatible full Host may prepare the guest.

The main-owned native reader admits only the fixed protected operation directory
`ProgramData/Aglit AI Host Controller/managed/employee-prepares/<operationId>`.
It holds `plan.json`, `registry.json`, `windows11.iso`, the protected original
retired enrollment, and their protected parent identities. The selector pins the
plan digest; the plan pins the reviewed registry, retired record and Microsoft
image digest/size. Original physical host, runtime SID, registered employee and
successful native absence of the retired VM must agree. Missing/unreadable
observations never establish absence. Existing enrollment, qualification or
foreign customer VM state denies preparation. No source path, executable,
command, password, model or account can appear in the selector or plan.

The native source lease keeps the existing qualification maintenance lock and
all original protected records open. It repeats successful retired-UUID absence
after image hashing and throughout preparation. Native query errors or changes
to a held parent's canonical identity or security descriptor revoke the lease
and cancel only the owned setup operation. It joins that native helper before
the exclusive headless Host exits; the guest remains preserved on failure.

The existing unattended template contains `AcceptEula=true` and hides the EULA
page. Reset or migration permission does not authorize that legal acknowledgment.
Only after the actual human operator confirms the Windows terms and licensing
prerequisite for the concrete image may the operator create the separate fixed
protected `windows-license-acknowledgment.json`. Its closed fields are `version`,
`kind`, `operationId`, `imageSha256`, and `windowsLicenseConfirmed:true`; operation
and image must exactly match the admitted plan. Missing, false or mismatched
acknowledgment denies before VM creation. Agents must not infer confirmation or
create this record from reset permission. This record supplies no identity,
device-access, account or SDK authority.

The factory first checks native platform readiness, the already installed pinned
Oracle engine and the exact existing `CUSTOMER_WINDOWS_ISO_SHA256`. It then reuses
`createCustomerWindowsSetup.createVm`: native custody generates the original
safeStorage owner, creates the VM, prepares the reviewed Windows installation,
and opens that exact new VM through its existing native lifecycle. The factory
does not install an engine, enable Windows features, download media, change an
existing guest or accept any other consent action. Temporary fresh-guest account
and sign-in behavior is the existing reviewed installation policy; no credential
is returned or changed through a UI.

Windows enrollment retries only the existing transport-unavailable category,
bounded to 45 minutes. Native lease invalidation cancels the owned setup work.
Failure retains native partial state for supported recovery; it never deletes,
recreates or stops a VM to make a later attempt pass. Success reports only the
actual `getConnection().enrollment` owner observation for subsequent independent
administrative adoption. It creates no Desktop application, customer activation
checkpoint, root configuration receipt, model selection or account grant, and
does not claim restored employee identity, application readiness or continuity.

Managed application bootstrap admits the canonical baseline's inherited private
ACLs only beneath its held, protected application root. The root and every used
directory and file retain their original native identity and security descriptor;
files remain single-link, read-only held and matched to baseline sizes and hashes
through startup. Descendants still require the original guest owner and allow
only that SID and SYSTEM. Native owner, restore receipt, signer and other private
resources retain their separate protected-ACL requirements.

The managed restore transport seals only a fixed payload or signer slot that was
absent during preparation and copied successfully in that same bound operation.
It holds the protected native owner record, stage ancestry and copied file,
checks owner, single link, canonical path, exact size and source digest, then
protects an equivalent SID/SYSTEM DACL and reads it back through the same handle.
No inherited permission is broadened. Existing unprotected partial files remain
denied by preparation; restore and signer consumers keep their protected-ACL checks.

The restore stager derives the required `desktopReleaseChannel` plan metadata
from the exact hash-admitted registry row: the `canary` tag selects canary;
otherwise the existing tags select stable. Preparation plans and restore requests
accept no channel, URL or destination path. This preference grants no authority.
After verified restoration, a fixed preference phase holds the native owner,
completion proof, protected shared profile and canonical ancestry. It creates
only `public-release-channel.json` with the matching Desktop package URL, using
CREATE_NEW and a protected SID/SYSTEM ACL with same-handle byte readback. A valid
matching existing record is held without rewriting; unknown, mismatched or unsafe
records are preserved and deny startup. A missing record with a running Desktop
also denies. This phase completes before sign-in policy or startup effects; the
bootstrap phase reopens and retains the matching preference through launch and
refuses to recreate it. Launchers clear an inherited `AGLIT_PUBLIC_RELEASE_URL`
override so the shared profile preference controls the first updater check.
Host preferences remain separate and untouched; preference configuration alone
does not prove a live updater selection, download or adoption.

After the factory returns its actual enrolled owner and the separate native
VBox adoption writer succeeds, run
`scripts/deploy/stage-managed-windows-employee-restore-request.ps1` as that same
runtime user elevated, with only `-RequestPath`, `-RequestSha256` and
`-RegistryPath`. The existing closed restore request schema supplies the exact
adopted binding and one supported retained-source metadata variant. The script
holds the actual protected enrollment and retired record, private current and
sealed provisioning bytes, reviewed registry/RSA identity, schema and recovery
metadata, original host/SID/DNS and exact retired Hyper-V UUID absence. It takes
the existing one-byte maintenance lock and rejects a conflicting qualification;
the new running VBox guest is preserved. It creates only the fixed protected
`managed/employee-restores/<operationId>` seed directory, copies the exact
registry, and publishes the exact request last, with CREATE_NEW and held native
identity/security and full byte readback. Existing or partial output is retained
and blocks replay. No source backup, guest, account, native owner, payload or
completion receipt is changed. Continue with the existing bootstrap's
`-StageManagedVBoxEmployeeRestore`, then apply its returned plan selector through
`-ManagedVBoxEmployeeRestore`. Only that existing stager performs full retained
file/image verification and payload construction; seed staging proves neither
restoration nor live key possession, sealed owner contents or readiness.

The retained backup proof readers account for old Windows PowerShell writers
that emitted one leading UTF8 BOM. Only the fixed retired-backup JSON metadata
slots opt in: raw bytes remain natively held and hashed, and any supplied source
pin matches the original raw digest before one BOM is removed in memory. The
original files and hashes are unchanged. Auxiliary proofs without an external
digest keep their existing native private byte-custody checks; this normalization
creates no new authority. Duplicate keys, invalid UTF8 and a second BOM deny.
Request, native enrollment, current state, registry, schema, assets and generated
plan JSON stay BOM strict.
