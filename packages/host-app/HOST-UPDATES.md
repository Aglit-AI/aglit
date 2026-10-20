# Managed host controller update handoff

An administratively adopted existing VM can detach its host controller for an
installer update. A qualified factory Mac uses a separate authenticated continuation of its original
native Tart guardian. Older factory Hosts without that protocol remain an explicit
automatic-apply hold; their running VM must not be stopped to install an update.

The native main publishes `managed-update-owner.json` exclusively in its existing
protected `Aglit Customer Host` profile (`~/Library/Application Support` on macOS,
`%APPDATA%` on Windows). The closed descriptor/request/acknowledgement contract is
[schema/host-update-handoff.schema.json](schema/host-update-handoff.schema.json).
The descriptor contains a random 256-bit capability, installed source revision,
canonical installed executable, native main PID/owner and fresh instance ID.
It is a private native installer artifact, never renderer state or a public route.
A descriptor, claimed PID or source revision alone never authenticates a process.

On macOS, the endpoint is `owner.sock` in an exclusively created private
`/private/tmp/aglit-host-update-*` directory (0700), with socket mode 0600. On
Windows, a native PowerShell/.NET broker owns a random local named pipe with a
protected current-user/SYSTEM ACL, first-instance admission, rejection of remote
clients and an impersonated client SID check. Its descriptor additionally binds
`broker.pid`, the canonical native `powershell.exe`, and native creation ticks.
No new Node, Python or developer tool installation is required for native
installer clients; the app owns its existing Electron runtime and OS facilities.

Before sending the capability, the installer must independently verify the
original live main's UID/SID, canonical executable and installed source. Windows
clients additionally verify the actual named-pipe server PID, broker executable,
owner, creation ticks and native parent PID equal to the verified main PID. Check
the private descriptor's regular-file/owner/link custody and canonical protected
profile. Windows descriptor files inherit the protected profile's effective
user/SYSTEM-only DACL; file inheritance itself need not be disabled.

Native requests are newline-delimited JSON, bounded to 4096 bytes. The only action
is `prepare-update`, bound to capability, original installed source, instance ID
and a fresh request ID. Unknown/duplicate fields and invalid values reject before
side effects. Read capability only through protected native file/pipe input;
never place it in argv, environment variables, command logs, URLs or receipts.

The main blocks new viewer opens, disconnects its own local viewer/proxy, awaits
its exact original SSH child settlement, and closes the local setup server. On
Windows, only controller-owned `vmconnect.exe` children are eligible for graceful
`CloseMainWindow`, after native owner/executable/parent/creation-time verification
and bounded `WaitForExit`. A busy or unverifiable viewer blocks the update; there
is no process-name kill, forced termination, VM stop or runtime replacement.
Ordinary Quit retains its existing behavior, separate from this update operation.

Only after actual native quiescence does the endpoint return the closed
`quiescent` acknowledgement with matching instance/source/request IDs and main
PID. The server retires the private capability/record and endpoint and requests a
clean app exit. The installer must still observe the original process exit before
replacing bytes. No acknowledgement, failed cleanup, expired transport or a busy
process grants permission to kill the app. Preserve the existing installation and
VM and report that update cannot proceed.

```mermaid
sequenceDiagram
  participant I as Native installer
  participant H as Adopted host controller
  participant V as Original managed VM
  I->>H: Verify native process, private descriptor and endpoint
  I->>H: prepare-update with private capability and original binding
  H->>H: Detach owned viewer/proxy and await native connections
  Note over V: VM/runtime/identity/work remain running and unchanged
  H-->>I: Bound quiescent acknowledgement
  H->>H: Retire capability and exit cleanly
  I->>I: Verify original process exit before replacement
```

This is source implementation. Native Windows pipe/ACL/viewer behavior and macOS
socket/SSH settlement, installer coordination and preservation of live VM work
remain device acceptance requirements. No install or deployment is authorized by
this document itself.

## Managed component commands

`pnpm run build:managed` builds the existing `managed-existing-vm` flavor using
this package's compiler and native installer tools. It excludes fresh-customer
VM baselines, factory bundles and restore resources. It requires existing normal
signing inputs: `APPLE_NOTARY_PROFILE` on Mac; Windows publisher subject and
certificate thumbprint through `AGLIT_CUSTOMER_WINDOWS_PUBLISHER_SUBJECT` and
`AGLIT_CUSTOMER_WINDOWS_CERTIFICATE_THUMBPRINT`. A repeated build at the same
committed source/version reuses its retained installer after checking its hash.
No package version is changed and no public artifact is uploaded.

`pnpm run deploy:managed -- --device-id <registered-id>` installs the built
artifact locally on that device's original physical host. `--manifest <absolute
path>` selects an existing prebuilt manifest with its adjacent installer,
allowing build outputs to be transferred to an identical committed checkout.
Windows deployment also requires the existing independent publisher pins.
The existing native installer checks the registered device/key fingerprint,
original physical enrollment and preserved VM before admitting the installation.
There is no SSH transport or new enrollment in this command.

The native installation receipt proves installed source/signature and preserved
VM/enrollment. It explicitly does not prove running Desktop or model-account
health. Mac installation does not launch the new host app; running host/viewer
acceptance remains a separate real product/device check. Default `build` and
`deploy` retain the full customer artifact commands.


## Explicit current-customer Windows updates

The native installer has a separate `-CurrentCustomer` mode for an already
configured, idle native VirtualBox customer installation. Transfer the exact same-source
scripts/deploy/current-customer-host-preservation.ps1 beside
scripts/deploy/install-shared-host-controller.ps1; the explicit mode dot-sources
that fixed sibling. Copying the installer alone does not enable this stage. This mode
requires a full-customer installer and the actual running Host with its
current-customer update capability. Existing signed artifacts require independent
publisher pins; existing explicit unsigned-user-accepted artifacts require
-AllowUnsignedWindows and an actual NotSigned NSIS installer, exactly as in the
base installer. The Electron executable may retain its valid vendor signature;
invalid executable signatures are rejected. Invalid signatures and implicit unsigned admission remain rejected. It
does not use stale administrative Hyper-V enrollment as current VBox authority
or change or delete that enrollment. Default managed installation is unchanged.

The main-owned setup reader reserves the update, rejects pending sign-in/resource
transactions and native qualification ownership, and verifies the original
SID/hardware/installation/VM, settled configuration and guest evidence across
owned-viewer detach. The private native pipe retains source/PID/owner/request
binding and actual child settlement. The installer rechecks the fixed native
profile, owner/configuration/journal digests, original disk file identity and exact
VM power state before and after replacement. Guest disk contents, timestamps and
size may change during normal running work; they are not frozen or hashed.

The receipt reports installation and native custody preservation. It leaves
Desktop/model validation false; `guestPreservationSha256` records the actual
pre-install guest evidence across detach, and subsequent running acceptance must
independently observe the new app and original guest. No VM start/stop, new
enrollment, account copy, permission grant or forced Host termination is added.
The private owner is published during fresh startup; each authenticated request
runs strict current-custody inspection. An unfinished or busy setup refuses the
request and may accept a later request after completion without restarting.
Qualification retains its existing cleanup and acceptance path.

This is source-only implementation pending independent review and native
acceptance. Older installed Hosts without this explicit mode remain blocked.

Successful explicit current-customer installation atomically writes the fixed
private APPDATA/Aglit Customer Host/package-installation-receipt.json after all
checks. Its closed aglit-customer-host-package-provenance-v1 record contains the
actual installation receipt, installed entry/executable and manifest SHA-256
digests, and completedAt. It inherits the existing native profile custody; no ACL,
grant or profile is created. Failure preserves the previous receipt. A collector
must join those digests to actual installed bytes, current native ownership and
the original VM/installation; the record alone is not running acceptance.

The temporary current-customer provenance file is created with the actual runtime SID as owner and a protected SID+SYSTEM full-control DACL at CREATE_NEW. It uses the existing native build-custody creation primitive; no inherited default-token owner or later ACL repair is accepted. Existing destination validation and atomic replacement still preserve the prior receipt on failure.

Current-customer VBox inspection uses only the fixed signed Oracle showvminfo command. Its owned child collects at most 64 KiB stdout and 4 KiB stderr as raw bytes; exit and both EOFs share a ten-second deadline. Success requires the same PID/birth, exit zero, empty stderr and strict UTF-8 stdout. Timeout cleanup targets only that retained query child and requires actual closure; it never signals a VM or server.

## Public GitHub releases and update downloads

The standard package build uses the existing native customer producer once.
Deploy sends the exact retained native artifacts to the shared public GitHub
publisher in deploy mode; success means the specific publication completed and
the public bytes passed its size/hash checks. CI/CD uses the shared monotonic
version derived from source history. Manual builds retain the package version.
Windows unsigned-user-accepted policy must be explicitly selected at both build
and deploy; it is retained with source/version/platform and all three native
asset hashes in the private package build receipt.

The native Host polls public GitHub download/CDN metadata every five minutes,
starting at launch. Only a missing per-platform latest receipt falls back to a
bounded public release inventory. Closed receipts and exact updater metadata
bind every download to its immutable version tag, source and SHA-256/SHA-512/size.
No Console/private authorization headers or tokens are sent to GitHub or its CDN.

Newer native installers are downloaded under the existing private Host profile
in public-host-updates/vVERSION (or public-host-updates-canary), with their public
inspection receipt. Every five-minute check also attempts an automatic install
when the physical Host has been idle for at least one minute, its native
request/stream/voice transports are idle, and setup/current-native custody is
settled. Busy Hosts retain the verified download and retry on the next check.
The Mini computer menu distinguishes pending, installing and unavailable states.

The signed/sealed Host resources carry the exact existing neutral native
installer scripts. A same-user worker copies only those public scripts into the
private cache, derives the existing installer manifest from the verified public
receipt, and invokes that installer against the original installation root.
The Mac path selects the original adopted enrollment or explicit factory continuation; the Windows path selects
the original adopted Hyper-V mode or explicit current-customer VBox mode.
Windows unsigned-user-accepted policy remains explicit in the public receipt;
signed Windows releases retain their exact publisher pins. No private native
capability is passed in argv or copied: the installer reads it in place.

The existing native owner rechecks idle transports and reserves them before
detaching owned connections. The installer requires the real private handshake,
original process exit, signature/source/hash admission and preserved VM/profile
custody before replacing bytes. It never forces a process or VM reset. The Mac
worker reopens the verified installed app; the existing Windows installer retains
its normal run-after-finish behavior. Both keep the selected public channel.
Installer exit zero is installation evidence; a subsequent actual new app
entry/source/version is required before archiving its launch intent. Neither
a downloaded receipt nor spawning a worker is reported as running acceptance.

A private public-host-update-application.json intent is written before launch.
Uncertain/failed handoffs retain that exact worker/result path and prevent
automatic replay, including replacement by a newer release. Inspect the
original native outcome before recovery. An intent is archived only when the
actual running entry matches its target source/version and its installer
finished successfully.

Qualified factory Mac Hosts use `--current-factory` with the same signed customer
installer. The actual live Host reserves idle transports, observes the original
guest's boot/owner/config/root agent/current serving generation through its existing
SSH and native SDK, then arms its original native guardian for the exact next
signed Host source/version and original installation path. The guardian keeps the
same unreaped Tart child, config PIDLock and original media identities. Active
guest disk content/size may change normally. It owns/drains Tart stdout from birth;
VNC credentials remain only in memory/private pipes, never discovery files.

The installer admits the candidate before requesting the private handoff. It
requires actual Host/connection closure and the live signed guardian's fixed
native preservation proof before and after replacing the application. Held FDs
follow original resources only into its private `previous.app` directory. That
original retained bundle is still native custody and must not be deleted while
its guardian owns the VM, including across later Host updates.

The replacement Host spawns a real fixed continuation helper. Its actual signed
image/parent PID/birth/UID/source/version/path must be admitted by the live
original guardian. It uses the original retained catalog and VNC helper for their
bootstrap/VM provenance, verifies the same boot and actual native VNC endpoint,
and reads the existing guest's owner/config/root agent/current native generation.
It does not install a baseline, copy an account, configure/re-enroll, reboot or
reset a guest. The guest Desktop can advance independently through its native
public updater; its serving source need not equal the factory catalog source.

Only after real viewer/guest admission does a private accepted lease complete
the handoff. Normal native owner/lease monitoring resumes and may arm the next
release: there is one unresolved handoff at a time, not one update for the VM's
lifetime. Invalid/disconnected staged claims retain a visible native hold; they
cannot fall through ordinary VM-stop cleanup. A held guardian has no update
expiry that stops Tart. No receipt or saved PID can recreate that authority.

Old installed guardians need a qualified first installation with this protocol;
replacing a binary does not upgrade the guardian already running in memory.
Source type/behavior checks do not prove native replacement or viewer acceptance.
Those remain first-artifact/device checks by the admitted producer owners.
Native installers require existing installation permissions; this path creates
no grants, profiles, device enrollment, migration or direct-device Pipeline flow.

```mermaid
sequenceDiagram
  participant Poll as Five-minute Host check
  participant Native as Original native owner
  participant Installer as Same-user installer worker
  Poll->>Poll: Verify pinned receipt and cached bytes
  alt Busy or unsupported native lifetime
    Poll->>Poll: Retain pending download
  else Idle, supported original installation
    Poll->>Installer: Persist intent and launch fixed native installer
    Installer->>Native: Authenticate original prepare-update
    Native->>Native: Reserve idle transports and settle owned children
    Native-->>Installer: Real quiescent acknowledgement, then clean exit
    Installer->>Installer: Preserve VM/profile and install admitted bytes
    Installer->>Native: Start installed Host
  end
```
