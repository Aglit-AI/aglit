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
