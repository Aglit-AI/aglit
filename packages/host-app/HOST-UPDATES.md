# Managed host controller update handoff

An administratively adopted existing VM can detach its host controller for an
installer update. Fresh customer VMs do not expose this operation: their lifetime
is still owned by the running controller, so an installer must report busy rather
than terminate the app or stop the VM.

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
in public-host-updates/vVERSION, with their public inspection receipt. The Mini
computer menu reports checking, availability and downloaded version. Downloads
do not quit the app or invoke an installer. Installation remains the existing
explicit native installer operation, including native publisher/signature,
installed source and original VM custody checks. Fresh Mac/VBox customers do
not gain a VM-preserving automatic apply path from this change. Existing
managed custody/manual updates retain their behavior. No periodic forced exit,
direct-device Pipeline rollout or per-device acceptance is added.
