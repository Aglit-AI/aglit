---
name: aglit-development-validation
description: Build and validate changes in aglit-ai using focused checks, lean VM workflows, and existing authenticated product surfaces.
---

Use this skill for work in the aglit-ai repository. Read [the task guidance](references/guidance.md) when this topic applies. Repository paths in that reference resolve from the aglit-ai repository root, not the skill directory. Keep universal shared-workspace rules in AGENTS.md in force.

For missing development settings or a fresh checkout, read [development configuration](references/development-configuration.md). Use the managed-device setup skill for the Squad Google account and credential recovery.

Keep reusable executable helpers under the appropriate `scripts/` directory and authored reference material under `docs/`. Keep temporary task files and generated output in the owning session or outside-Git task workspace. Store acceptance evidence and handoff context in the canonical task/chat; do not create loose proof, evidence, handoff, `.agle*`, or agent-named artifacts in the repository root.

On the managed VM, the repository is /Users/admin/Projects/aglit-ai (SSH: agle.tailnet.ts.net). Resolve current device registration when targeting other devices; this host is a source checkout, not a universal rollout target.

Builds and deploys require Allen’s explicit request in the current conversation. He generally uses his MacBook Air for those operations; that location hint does not authorize agents to start them. See the explicit-request section in the guidance.

## Shared installer resource admission

For Windows installer acquisition, qualify the official Microsoft connector's
response shape against its current first-party download renderer: x64 media uses
`DownloadType` 1 or `IsoX64`. A Sentinel rejection is a browser-download fallback,
not permission to bypass vendor controls. Ordinary Windows customer setup permits
OS-private unencrypted records when DPAPI is unavailable, as explicitly requested
by Allen. This does not prove encryption or end-to-end guest readiness. Use hidden,
bounded local renderer captures when the user requires background validation.
When Electron reports encryption unavailable, use the same-user native DPAPI
diagnostic before attributing the failure to Electron or its launch context.
An interactive, unpackaged scheduled launch can still reproduce an account-level
failure. A machine-scoped round trip is a diagnostic comparison only; never use
it as an account-storage fallback. A Crypto-DPAPI event must be correlated with
the exact probe before treating its master-key error as the probe's cause.
Do not reset keys, alter credential policy, or interrupt the user's Windows
session as an unattended repair. A recovered-encryption claim requires a fresh
user-scoped round trip; ordinary customer setup does not depend on that recovery.

Include `packages/chrome-extension` when creating a desktop packaging worktree.
When validating Windows Host mini computers, use one collection-owned VirtualBox
registry: its Windows COM server is shared by the native user, so per-VM
`VBOX_USER_HOME` values can select inconsistent registries after idle restart.
Keep each VM's custody, disk, enrollment and credentials separate, and verify
the exact UUID/configuration before control. Create and protect the empty VM
directory before `createvm`; vendor-created directories inherit an unprotected
ACL. Native Windows PowerShell must choose its own module paths rather than
inherit PowerShell 7's `PSModulePath`. VirtualBox generates an uppercase `.CMD`
answer file; inventory its real bytes and include it in cleanup instead of
rejecting its extension or rewriting it. An interrupted, unbooted preparation
may finish its actual media inventory, but must preserve changed metadata.
Quitting a Host with a new, interrupted or already stopped VM needs no ACPI
request. A running process or EFI log does not prove Windows installation;
require an actual guest screen, integration and native enrollment.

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
