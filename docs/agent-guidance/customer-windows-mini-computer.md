# Windows mini computer without a Pro upgrade

The customer path uses the free VirtualBox 7.2 **base package** with its Windows
native API execution engine, rather than the Hyper-V management feature. The
native eligibility probe checks Windows 11 x64, Windows Hypervisor Platform
availability and hardware/hypervisor state, with a fixed System32-only
`WHvGetCapability` query before admitting an active native VM engine. It does not require a Professional
SKU. The Mac result remains Apple Silicon plus Tart. Windows ARM and older Windows
releases are not enabled by this implementation.

[Microsoft distinguishes WHP from VM management](https://learn.microsoft.com/en-us/virtualization/api/).
[Oracle documents the native API execution engine and TPM 2.0](https://docs.oracle.com/en/virtualization/virtualbox/7.2/user/vboxmanage.html).
The [base package uses GPLv3](https://github.com/VirtualBox/virtualbox/blob/main/doc/License-gpl-3.0.html).
Do not install the optional, separately licensed Extension Pack. The customer
backend disables VRDP, USB passthrough, shared clipboard, drag and drop, host
folders and network forwarding. Its native VM window does not need VRDP.

QEMU with WHPX was considered, but [current upstream QEMU explicitly excludes TPM
emulation on Windows](https://github.com/qemu/qemu/blob/master/meson.build).
It is therefore not a suitable drop-in Windows 11 guest backend. Do not bypass
Windows guest TPM/Secure Boot checks, pass the physical TPM to the guest, or
promise that a WHP checkbox alone replaces an entire VM monitor.

## Native integration

`inspectCustomerHostPlatform()` returns Windows eligibility with
`vmEngine: 'virtualbox-whp'` and a preparation state. `supported: true` means
hardware/OS eligibility; it does not mean VirtualBox or the guest is installed.
Preparation distinguishes firmware virtualization, Windows feature enablement,
restart and ready. `openCustomerWindowsFeatures()` opens the OS-owned feature UI
after native consent. It does not enable features, elevate silently or reboot.

`CustomerWindowsGuestCustody` is main-process only. Construct it with the native
customer profile, runtime assertion, exact-VM native consent and a native Windows
media selection/download callback. The callback supplies an expected SHA-256 from
trusted release metadata; neither paths nor hashes come from arbitrary renderer
IPC. Windows installation media must be legitimate and the user must have the
appropriate guest OS entitlement; avoiding a host Pro upgrade does not provide a
guest Windows license.

The backend exposes `create()`, `inspect()`, `open()` and `stop()`. It verifies a
system-installed Oracle-signed VBoxManage 7.2 executable. Each subprocess uses a
separate private `VBOX_USER_HOME`, a restricted environment and bounded output/
time. Native Windows SID plus a physical machine fingerprint bind the durable
record. These fields grant no Aglit backend account or remote access.

Creation preserves all pre-existing VM records and disks. It verifies and
privately copies the selected ISO, reserves copy space plus 64 GiB for the guest,
creates a new dynamic 128-GiB VDI, enables emulated TPM 2.0, UEFI with Microsoft
signature enrollment and Secure Boot, and forces the native API execution
engine. NAT has no host forwarding. Start/stop recheck the enrolled VM UUID,
canonical files, isolated configuration, exact media and forbidden host-sharing
boundaries. Stop requests guest ACPI shutdown; it does not forcibly power off.

```mermaid
flowchart LR
  User[Local Windows user] --> Probe[Native capability check]
  Probe --> Consent[Native setup consent]
  Consent --> Custody[Private SID and host-bound VM]
  Custody --> Setup[Windows installer and first-run setup]
  Setup --> Guest[Same shared Aglit guest installer]
  Guest --> Accounts[Selected provider account import]
  Accounts --> Optional[Optional Aglit sign-in and Anywhere Access]
```

## Acceptance and remaining integration

On the trusted `allens-windows` builder, the implemented fixed read-only probe
returned Windows 11 build 26200, client OS, Windows Hypervisor Platform **disabled**,
a running Windows hypervisor, WHP not yet usable, and **no VirtualBox
installation**. No feature,
installer, driver, reboot, VM or host policy was changed. Node syntax checks and
Windows PowerShell parser checks cover the new source only; they do not establish
VM boot or native control readiness.

This backend is not yet connected to the desktop customer IPC. Its `setup` state
means a VM is created and can open the normal Windows installer/OOBE, never that
Windows is installed, authenticated or an employee can control apps. Root must
finish the consent UI and verified engine/media acquisition, then the guest
installation and same Aglit payload/bootstrap/account-import handoff. The native
VirtualBox window must subsequently be integrated into the desktop viewing
experience. Fresh Windows Home acceptance, engine installation/UAC, requested
feature restart, guest Secure Boot/TPM, model OAuth, Chrome extension permissions
and optional Anywhere Access remain actual product gates. Installer success
must not be inferred from command exit or documentation.

Creation failures leave a `creating` record and private files for explicit
recovery; they never overwrite or silently adopt another VM. Existing Joe's
Hyper-V VM stays on its original physical host and original registry. No managed
app payload fork, Hyper-V migration, account cloning or physical-host substitution
is part of this change.

## Windows package and setup composition

The Windows package/profile selector now admits the normal `Aglit AI.exe` beside
its own canonical `resources` and reviewed customer entry marker. Native Windows
ACLs, not POSIX mode bits, establish its private customer profile. New profiles
receive only the current OS user and SYSTEM access; existing profiles are checked
without permission repair. Managed guest environments still bypass the customer
host entry. The marker grants no account or VM authority, including in unsigned
Windows builds.

`createCustomerWindowsSetup()` is the main-process integration factory. It exposes
`getState`, `prepareWindows`, `installEngine`, `openWindowsDownload`, `createVm`,
`openVm`, `stopVm`, `cancel`, optional native `detectAccounts` and
`importSelectedProviders`. The root-owned first-party IPC dispatcher must
mount these operations with its existing frame/window and closed-input checks.
`getState` retains existing VM records even when an engine/feature is unavailable;
it does not quietly present another existing computer as a fresh install.

Engine acquisition pins Oracle base package **7.2.20 revision 175154**, its official
HTTPS URL and SHA-256 from
[Oracle's published manifest](https://download.virtualbox.org/virtualbox/7.2.20/SHA256SUMS).
Downloads reject redirects, enforce length/byte limits and deadlines, write unique
private temporary files, check Authenticode and Oracle publisher identity, then
provide only a verified path to the native installer launcher. Failed owned
partials are removed. The vendor's visible installer owns UAC and driver prompts;
launching it is not a success receipt. Extension Pack acquisition is absent.

Windows media uses a native ISO picker and the pinned Microsoft **26H2 English x64**
digest from [Microsoft's download verification table](https://www.microsoft.com/en-us/software-download/windows11).
The normal Microsoft download page opens for obtaining that file. Other language
or release files are rejected until their publisher metadata is reviewed and
added; user-supplied hash values and arbitrary download URLs cannot authorize
media. An expiring browser download URL is not hardcoded or synthesized. There is
no install of Microsoft's host-upgrade assistant, no host-disk media mount, no
Windows requirement bypass and no automatic license acceptance.

`electron-builder.windows-customer.config.cjs` prepares per-user one-click NSIS
and shared ZIP artifacts with the same production app identity, ASAR/runtime,
package hooks and fleet-key exclusions. The Aglit package is unsigned, matching
the user's signing decision; Oracle's installer signature remains mandatory.
This config refuses inherited signing secrets and refuses to package until the
root native Windows setup factory is actually mounted. Mac packaging/signing is
unchanged. This wrapper has syntax validation, not a completed Windows package or
release acceptance receipt. Root's public installer metadata/publishing contract
still needs Windows integration before any public download can be offered.

The pinned Oracle installer was downloaded for signature inspection on the trusted
Windows builder, without execution. Actual SHA-256 matched the publisher manifest,
Authenticode status was `Valid`, size was 178,192,488 bytes, and the publisher was
Oracle America, Inc. The publisher check accepts that exact organization (plus
legacy Oracle Corporation), rather than incorrectly requiring the older name.
The inspected installer was removed after verification. This proves artifact
verification only, not engine installation or VM operation.

`createCustomerWindowsAccounts()` supplies an independent native Windows DPAPI
account path. It detects metadata only at the current OS user's fixed Codex,
Claude Code, Grok and Gemini default files. Explicit native consent plus actual
enrolled-guest custody is required for reading selected OAuth credentials.
Normalization rejects API keys and exports only the admitted provider OAuth
fields. Imports are encrypted with Electron's native `safeStorage` (Windows
DPAPI) in private SID/host/VM-bound records. Private `credential()` is for native
inference or guest-copy composition only; exposing it on renderer IPC or changing
the protected HTTP account API is forbidden. The guest-custody callback must
verify a real enrolled guest, not only an existing VM UUID. No such ready receipt
is manufactured here. Windows Credential Manager/custom-provider homes and
actual guest import/runtime consumers remain unimplemented acceptance gates.

Native Windows ACL guards were also executed against a newly created empty
task-owned temporary directory: creation and existing-directory recheck passed,
the native owner matched and inherited access was protected. That temporary
directory was removed; no existing customer or employee profile was changed.

## Native unattended enrollment and live guest authority

The next native factory checkpoint generates a fresh guest-only password, encrypts
it through native Windows DPAPI, and passes a short-lived private password file
to Oracle's documented unattended/guestcontrol interfaces. No password or model
credential is placed in argv, console output, the renderer, a public API, or a
repository file. Actual Windows-license consent is a separate native setup step.
Verified matching Guest Additions are part of the official unattended install;
there is no Windows requirement bypass, physical TPM passthrough, or borrowed
employee profile. The new VM has its own explicit hardware UUID and requires an
actual kernel VirtualBox model and SID/UUID proof before enrollment.

The private Windows guest marker has a distinct Windows discriminator and genuine
`guestSid` plus `guestHardwareId`; it never pretends to be a Darwin UID or backend
OAuth principal. The SDK adapter reads the native guest's private SDK credential
inside that guest and sends only fixed localhost authorize/config/session requests.
SDK tokens never leave the guest. Parent API integration owns the shared
configured-agent receipt and conversation/task lifecycle authorization.

`getConnection()` and `assertEnrolledVm()` are private native composition APIs,
not renderer inputs. The public setup state separates `guestPower` from runtime
readiness. Running Windows alone means `starting`, never completed Aglit/AI/browser
activation. Configuration-only success remains `installed`; actual runtime/tool
proof is still needed before `ready`.

Read-only preflight verified Joe's original physical Windows host as
`MacBookPro16,1`, Windows build 26300, about 32 GiB RAM with 16.4 GiB available,
a running hypervisor and Windows Hypervisor Platform disabled. Existing key/helper
access worked without password exposure. No feature, reboot, engine install or
VM change was made. Its existing Hyper-V guest is preserved. The current Console
viewer represents that existing guest; it is not proof of host download/installer
interaction. Original-host interactive access remains an actual acceptance gate.


The packaged answer and post-install templates are authored and SHA-256 pinned.
Oracle's default Windows answer template is deliberately excluded because it
disables Windows 11 hardware checks and configures persistent automatic login.
The Aglit template keeps all Windows requirements, omits OOBE skip flags, and
requests a single fresh-VM login only after native consent. The pinned post-install
script immediately disables automatic login and removes its Winlogon password
before installing signature-verified Guest Additions. This also handles
[Microsoft's documented LogonCount off-by-one issue](https://learn.microsoft.com/en-us/windows-hardware/customize/desktop/unattend/microsoft-windows-shell-setup-autologon-logoncount).
Temporary answer-media cleanup and actual fresh guest execution still require
validation; the template change alone is not an installation success receipt.


Enrollment now requires the live Windows 11 guest's TPM 2.0 and Secure Boot,
not just VM configuration flags. It verifies that the one-time Winlogon login
password is absent and automatic login is disabled, removes only recognized
generated cached answers inside that exact guest, and retires credential-bearing
auxiliary media using the original private UUID/hash ledger. Foreign or modified
files are preserved and block enrollment. Media are detached/unregistered before
owned staging files are removed; original Windows and verified Additions ISOs
remain. The enrollment revision is persisted before writing its marker so an
interrupted cleanup retains the same native identity. These cleanup programs have
Windows parser validation; actual VirtualBox cleanup/guest acceptance remains
unverified until the fresh setup runs.

The private connection can copy selected provider OAuth records to that guest's
fixed native CLI locations. Copies have SID/VM/hash receipts and preserve existing
foreign profiles. The shared application bootstrap transfers only the installed
Aglit software tree with a file hash manifest, installs publisher-verified Chrome,
and requests a Limited InteractiveToken desktop task rather than launching the
UI with guestcontrol's elevated service token. It reports `installed` with an
explicit unverified runtime handoff. Extension permission, native SDK readiness,
model authorization and real browser control still need product proof.

## Guest-owned Windows model transport

`startCustomerWindowsGuestModels({profile, storage, fleetPublicKeys, codexCliPath,
nodePath, geminiWorkerPath})` is mounted by native guest main after app/storage
initialization and before API/provider startup. It returns `null` when no native
model selection exists, otherwise a private model environment and `close()`.
Session authorization is deferred until requests, using the guest's private SDK
and genuine `local_installation_id`/session result. Nothing forwards host loopback
or accepts a renderer's claimed account/role as a grant.

Native `prepareGuest(connection, signal)` precedes the shared application start.
It copies explicitly selected accounts and invokes the private
`connection.configureModelWorker({provider, accountId, model}, signal)` for Codex,
Grok or Gemini. That closed file binds the native SID, exact VM, enrollment
revision and real provider-copy receipt. Claude Code keeps its own CLI harness;
its copied default account is not relabeled as Codex transport.

Windows inference has an independent native SID/ACL custody implementation and
DPAPI-encrypted RSA signer, excluding fleet public keys. Codex/Grok dispatch keeps
the existing signed local session-grant boundary. A held in-memory Windows home
proof callback admits only this guest's known private temporary account leases;
there is no environment/JSON callback registration and Mac behavior is unchanged.
Gemini uses the existing pure content translator and fixed bundled SDK worker,
with private native Windows directories and isolated native user-home environment.
The worker does not initialize Gemini's agent/tools or silently enable Cloud
billing. Genuine provider rejection remains rejection. Token refresh is retained
in the exact guest-owned account and private copy receipt.

These programs have bounded syntax and native PowerShell parser evidence. Actual
inference, stream behavior, refresh and native browser control remain unverified.
A selected/copied account or listening local worker is not model readiness.

## Official Windows native browser application path

OpenAI's current [Windows deployment guide](https://learn.chatgpt.com/docs/enterprise/windows-deployment)
provides a Store-signed x64 MSIX and offline license, using Windows Appx
provisioning or its documented Store installer. It does not provide a standalone
MSI/non-Store EXE. The official x64 artifact is
`https://persistent.oaistatic.com/codex-app-prod/ChatGPT-x64.msix`, paired with
`https://persistent.oaistatic.com/codex-app-prod/ChatGPT-License.xml`.

The [official browser extension guide](https://learn.chatgpt.com/docs/chrome-extension)
requires the native app's Computer Use settings, browser plugin installation,
actual extension-store permissions, and a browser showing Manage. Bundled CLI or
Chrome installation alone does not establish the native app/plugin/MCP transport.
Windows vendor application acquisition, package trust verification and native
plugin/extension admission still need implementation and actual guest proof.

Retry now uses a fixed VM-bound DPAPI account index, so each provider keeps its
original native account reference. Existing guest accounts are reused only when
their exact SID/VM/provider/account receipt and current hash still match; tokens
rotated by the guest worker are preserved instead of replaced by a stale host
copy. Software copy reserves an exact source/version/manifest receipt, verifies
all existing files, and fills only missing approved files. Foreign/modified
payloads block retry. Every model constructor/startup stage is enclosed in an
owned-resource cleanup scope.

The guest model worker additionally returns held `assertBrowserGuestSession`
and `resolveBrowserClient` capabilities. Native main registers them before API
startup with the core browser resolver; no environment/JSON registration grants
browser authority. The selection can contain a separately approved Codex browser
account, verified against its genuine private copy receipt. Aura identity/site
requests use that account and authenticated SDK sessions; the bridge keeps exact
bound session/affinity headers and a private delegation token inside the guest.
Actual vendor permission rejection is preserved.

Windows native app bootstrap opens only the officially documented Store product
`9PLM9XGG6VKS` when its OS-registered OpenAI package is missing. It uses the logged-in
guest's Limited InteractiveToken desktop, then blocks completion until the real
`OpenAI.Codex` package reports `SignatureKind=Store`. Retry launches that genuine
package's actual registered app entry. Store installation, app account setup,
plugin/extension expansion and permissions still require real guest interaction;
they are not inferred from opening Store or from the Chrome/CLI receipt.

Exact Codex 0.159.2 Windows x64 package ownership was inspected on the trusted
builder from official registry artifacts, verifying both SHA-512 integrities.
The launcher SHA-256 matches the reviewed resolver and the alias is
`npm:@openai/codex@0.159.2-win32-x64`; the native binary is
`vendor/x86_64-pc-windows-msvc/bin/codex.exe`. The isolated launcher produced
`codex-cli 0.159.2` without inference/account access. PowerShell's process object
did not provide an exit-code value; final packaged native preflight still needs
normal captured exit status. Temporary public package files were removed.

Private registered helper access also confirmed original Joe's physical model
and C: storage: MacBookPro16,1, 164,230,959,104 bytes free out of 349,285,904,384.
No host mutation occurred. Its existing Hyper-V guest stays in place.

### Native guest sign-in choice and retry

By Allen's explicit shared-password policy, NEW Windows customer mini computers use username `admin` and password `admin`. Native main retains the credential in the original user's CurrentUser DPAPI provisioning record. This is a fresh-guest product default, not a password lookup or authorization grant for employee VMs or physical hosts. The user does not supply a host or guest password. The existing native app-bootstrap consent explains automatic opening and the fact that anyone with access to the mini computer's window can use it; cancellation occurs before configuring sign-in. Automatic sign-in is limited to this exact newly enrolled guest and stores its password through Windows LSA private data, never the Winlogon plaintext password value. Windows UAC, feature preparation, licensing and app permission controls remain native. If the guest OS rejects this password under its installed policy, setup must report the failure; it must not weaken Windows password policy. This path does not configure physical-host sign-in or adopt an existing employee VM.

Existing explicit guest-password settings are preserved. An interrupted password change still recovers its protected pending transition by verifying only the known original/new credential against the enrolled guest SID and hardware UUID; it is not replaced with a new automatic choice. The retained native password helper uses a masked Windows CredUI prompt and never accepts passwords through renderer IPC, HTTP, arguments, logs or recording. Fresh setup does not invoke that helper or ask for an additional sign-in choice.

Trusted allens-windows verification parsed both new PowerShell programs and compiled both public CredUI/LSA interop types: two parsed, two compiled, zero errors. No prompt, LSA write, password change, automatic-login setting, reboot, or new VM was executed. Actual native UI, privilege, restart, and interactive desktop recovery remain acceptance gates.

Claude-primary setup can now mount the native browser authorization worker alongside the genuine Claude CLI harness. It verifies the copied Claude account and explicitly selected Codex browser account in the enrolled guest. The worker returns no model proxy environment for Claude and rejects every model endpoint. This does not claim that the Claude vendor CLI or Codex Store plugin has been installed or that an AI browser action works; those require the real packaged guest run.

Windows Claude credentials are installed at the exact guest `profile/claude/.credentials.json` consumed by `PathManager.getClaudeConfigDir()` and the existing adapter's `CLAUDE_CONFIG_DIR`. The native worker verifies that same receipt-bound file. Default host `~/.claude/.credentials.json` remains an explicitly selected import source, not the guest runtime destination. No historical default-home file is adopted or deleted.

### Claude CLI refresh custody

The Windows Claude browser-only worker does not consume the primary Claude account for inference or browser authorization. It therefore no longer reads or hashes that unrelated credential on startup. Its native guest owner, real SDK session, separately selected Codex copy receipt/current credential hash, upstream browser authority, and rejection of model endpoints remain unchanged. Claude inference continues through the sealed vendor CLI with `CLAUDE_CONFIG_DIR` equal to the guest's private `profile/claude`.

Fresh Claude imports use a closed `customer-windows-claude-import-v1` audit at the fixed profile slot. `initialSha256` records only the original import; it is not a current provider identity or authorization grant. Once that audit exists, retry preserves the vendor-owned credential file rather than reseeding stale host tokens. Exact native SID/VM/reference/slot, protected private parent, actual file-handle owner/DACL, single link, and absence of reparse attributes are required. Vendor atomic replacement may inherit only the same SID/SYSTEM private ACL from that protected parent. Missing or foreign audits/files fail. A legacy current-hash receipt migrates only while its current bytes still match the pinned hash; changed legacy credentials require explicit native repair. No current Claude credential is returned to the host or renderer.

The combined public PowerShell program parsed with zero errors and its native handle/ACL interop type compiled on allens-windows. Node syntax checks passed. The source is a follow-up to the frozen `8a69939e05674ab9a206b7be0c130490ac385a3e` candidate, not part of that artifact; actual vendor refresh/reboot/retry remains an end-to-end gate. That candidate's actual packaged Claude path is `resources/app.asar.unpacked/node_modules/@anthropic-ai/claude-code/bin/claude.exe`, SHA-256 `c49a05922a787c33478067a5164002932235f6611948523b55ae1fbdb303ac1f`. Its isolated `--version` exited zero and reported `2.1.241 (Claude Code)`.

### Native browser validation transport

The Windows factory exposes `readNativeReadiness('start' | 'status')` through its exclusive native operation. It uses the existing exact enrolled guestcontrol connection and fixed `/customer-guest/session-authority` route; the private SDK token is read only inside the guest. Native owner/VM assertions run before and after the RPC. No agent, session, screenshot, or proof can be supplied by the renderer.

The returned installation ID, closed state/reason, server-derived session, and validated-only timestamp/scoped screenshot URI are checked. Screenshot session and actual safe native tab ID must match the response. `validated` is historical setup evidence, not live runtime readiness or a computer access grant; this leaf never changes the mini computer to `ready`. Syntax checks passed. Actual Windows chat, vendor invocation, screenshot, cancellation and expiry proof remain product validation gates.

### Original Joe private candidate installation

The frozen `8a69939e05674ab9a206b7be0c130490ac385a3e` Windows candidate was transferred through existing SSH access to a new native-SID-owned staging directory on original Joe. Physical MacBookPro16,1, hardware identity, native user/console SID, and old production executable hash were checked before installation. The installer SHA-256 is `9b02e5ea117685a93e7b5838533896eadbb4a4a03c3e59416f49e31ecfed3e40`, size 920,313,041 bytes; its PE certificate-table offset and size are zero, consistent with the explicitly unsigned candidate.

The NSIS attempt completed and its actual Aglit-specific installed product directory was verified. Installed executable SHA-256 `32cf549455bca17d04acb82c6426fbbc40c50b19c8f139209fb3787b4bbb3a60` exactly matches the trusted builder's unpacked executable. The customer entry names source `8a69939e05674ab9a206b7be0c130490ac385a3e`, with entry SHA-256 `bc66ce20bfe5d5f73ff0fe3097a095dbb258f20d69f0939c4f26ad7badfac11e`. Installed software occupies 3,484,602,850 bytes. The validation script incorrectly assumed a different default install directory/exact display name and did not preserve NSIS exit code in its failure receipt; no exit-zero claim is made.

The old production executable hash is unchanged and original Joe-Windows-VM remains running. The installed candidate started in the verified user's actual console Session 1 using a disposable Limited InteractiveToken task; that task was removed. No host feature, RDP, firewall, driver, VM, reboot, or sign-in setting was changed. This is SSH installation/process evidence only: public Download click, visible installer, fresh customer VM, account reuse, native browser control and recording remain open. The candidate predates the reviewed Claude refresh and native readiness follow-ups, so it is not the final source artifact.

### Activation and choice guards

Windows activation now records denial/retry metadata inside its existing exact SID/physical-host/VM/enrollment-bound DPAPI provisioning record. The lock is written before provider/application bootstrap; installed metadata and optional agent ID are stored only after the actual configuration callback returns. Fresh records explicitly declare this tracking version. Old enrolled records without tracking remain unknown/locked until a legitimate owned retry establishes a checkpoint. This metadata grants no SDK, provider, browser or native-control access.

Native draft saving runs in the factory's exclusive operation. Unchanged choices can be retried without rewriting them. A fresh unconfigured running Windows guest can choose providers before activation. Existing provider/model selection remains locked; description-only changes require actual owned guest power stopped, unchanged provider/model choices, and an explicit native dialog. A failed bootstrap can retry the original choices. Provider/model replacement and worker reload are not promised by this installer path. `vm.selectionLocked` and `providerChoicesEditable` expose that restriction; the dispatcher preserves actual guest power/runtime instead of relabeling a running guest stopped. Running plus installed indicates connection availability, while browser validation stays separate historical evidence. Syntax checks passed; actual Stop/reopen/retry and model behavior remain end-to-end gates.

### Actual Windows startup profile failure and preservation

The installed 8a candidate remained in the correct console session but had no native window or listener. Fixed persisted managed/profile-override flags were absent. The exact customer profile was native-SID-owned but its DACL was inherited, not protected; its creation time matched the owned candidate launch. Early `prepareStartupProfile()` had created it with POSIX mode bits, which Windows ignores. Subsequent private profile validation correctly refused that directory. This is a concrete startup failure, not successful visible setup.

`prepareWindowsCustomerHostProfile(profile)` now creates only the exact native OS user's new customer directory through kernel `CreateDirectoryW` with a SID/SYSTEM protected security descriptor. Canonical native roaming/home paths, non-reparse ancestors, native parent owner and absence of foreign parent write grants are required. Existing damaged directories are preserved rather than adopted or repaired. The helper parsed with zero errors and its kernel interop compiled on trusted allens-windows; creation/runtime startup still requires the corrected packaged run and root's early-logging integration.

Original Joe's failed profile contained only a 490-byte `Local State` artifact whose metadata birth matched that attempt. After native identity, exact creation time/SID and artifact guards, the owned candidate and its two same-executable console children were stopped. An exclusive file-handle probe read no contents; the directory was atomically moved into the already owned private validation stage. No file contents were copied/read and no ACL was repaired. The old production executable hash is unchanged. The old 8a app remains installed and stopped; it was not relaunched to recreate the failure. A corrected candidate must establish the fresh private profile and actual visible setup before acceptance.

### Clean build identity in a sparse source authority

Windows prebuild, API/UI/Electron compilation and required input helper all passed for `5ceb535011ce2187802dd92c2d85eae7c11c82a2`. The sole tracked generator difference was the previously reviewed 57 blank-line whitespace differences in `packages/types/schema/api.openapi.yaml`; line count and all nonblank lines were identical. Those owned generated differences were restored before packaging admission. The first package exited zero (920,406,119-byte unsigned NSIS, SHA-256 `9fffa0b9e6eb8f64d5db7b9e05a91f2faf0843b455787674a2d5b0e04150b5ef`) but was rejected: its actual build-info correctly recorded `dirty: true`. It was not installed or published.

Full Git status needed the committed parent `packages/mobile-app/.gitignore` object despite materializing only mobile assets. Source exports must include all authoritative `.gitignore` and `.gitattributes` blobs as Git metadata, without materializing excluded source/media/environment content. A verified 4,379-byte supplement supplied 12 unique blobs for 14 rule paths. Actual full status then revealed the task dependency cache `.pnpm-install-store/` as untracked. That exact owned cache was preserved outside the checkout in sibling staging on the same builder/volume. Full Git status now exits zero with no tracked or untracked inputs. No dirty/clean override is used; future builds must regenerate actual compiled metadata and rebundle from the genuinely clean integrated source. Repackaging is held for the reviewed upstream resource integration rather than wasting another interim artifact.


## October 13 integrated Windows installation checkpoint

The private Windows candidate was built on the trusted Windows builder from actual source `ea55bf2fd51f40eb6578aed5ab7b032df85d80f3`. Prebuild, product compilation, the required input helper, and fresh UI/Electron rebundling passed. Its actual ASAR build information records that source, `dirty: false`, and build ID `40f69c44ad52`. All 17 Chrome extension resource files are packaged. This candidate is NSIS only; it does not include a redundant ZIP and remains unsigned by the user's decision.

- Installer: `Aglit.Customer-5.0.84-windows-x64.exe`, 920,422,871 bytes; SHA-256 `dfb60e33353a99181d2bc2212ea780e6876f7293b81678a365a39a88ee1498d9`.
- Installed executable SHA-256: `7a15b24917aaa46cf0a95e04eb884da97ef486cd1af1b418560e10e12912a1da`.
- Installed ASAR SHA-256: `1abefe0683635fbcba80656bc808c4452b31bd56bc14f922c8d72f5dc2780761`.

The same per-user installer updated the candidate on original Joe with a retained actual NSIS exit code of 0. The native registry-derived target, entry source, executable and ASAR hashes matched. The new customer profile has its real native SID owner and a protected SID/System DACL. Initialization, local service startup, UI loading and tray milestones completed without a whitelisted startup error. A read-only observer in the actual console session found one visible, non-minimized Electron frame. The validation app was subsequently stopped using exact native PID/path/creation/session/owner pins. Final readback found no candidate processes, owned listeners or temporary tasks/helpers. The installed candidate/profile remain; the original production executable and original Hyper-V VM were preserved.

Window observations must run in the app's actual native console session. SSH PowerShell ran in session 0 while the app ran in session 1, so its `Process.MainWindowHandle == 0` was an invalid window-visibility observation. A disposable limited interactive metadata observer corrected that measurement without screenshots, input, permissions or new remote access. Native window metadata is not rendered visual or end-to-end setup evidence.

PNPM's installed module metadata retained its original inside-checkout store path, causing the packaging invocation to recreate a task cache after the genuine clean stamp. The actual packaged metadata stayed clean. The exact newly owned cache was preserved outside the checkout only after terminal-job, native owner/time and no-writer checks; package hashes were unchanged and full Git status returned clean. Future task drivers must bind the supported PNPM v11 `PNPM_CONFIG_STORE_DIR` to sibling staging (the older `npm_config_*` prefix is not supported by v11; see [PNPM configuration](https://pnpm.io/configuring#environment-variables)), and verify actual clean source and packed metadata. Do not add an ignore rule or force a clean flag to hide the cache.

Remaining acceptance includes the actual Download click and visible installer recording, fresh Windows VM provisioning, account reuse, native vendor/plugin onboarding and a real AI browser action. None of those gates is inferred from installation or window presence. No host feature, VM, permission, sign-in or viewer change was made during this checkpoint. Runtime artifact source remains `ea55bf2fd51f40eb6578aed5ab7b032df85d80f3`; this evidence documentation does not advance that source.
