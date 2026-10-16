# Windows guest product UI bridge

The host owns the VM connection, not another chat/tasks/browser UI. The primary
Console webview can consume this scoped native connection; the same guest-served
web UI remains a local fallback. Native vmconnect or VirtualBox display windows
are not a substitute for the product frontend.

`CustomerWindowsGuestRuntime.getConnection().openProductUi()` returns a
main-process-only `{url, token, detach}` handle. Electron main must inject the
`x-aglit-local-guest-token` header only for that exact loopback origin, including
WebSocket requests. Do not send this handle, its token or the guest SDK credential
through renderer IPC. A public Console integration must explicitly bind its
native connection to this handle rather than broaden the origin header filter.

One existing authenticated VirtualBox guestcontrol session runs a fixed byte
relay to guest `127.0.0.1:49117`. Assets, API calls, HTTP streams and WebSockets
share this process through bounded channels. There is no host TCP forward that
other applications could use to reach the guest API without the proxy capability,
no new network adapter rule, host share, SSH permission or remote-login grant.
The guest Node executable must match the independently admitted guest release
descriptor. Native startup proves the original VirtualBox hardware identity,
guest SID and exact local owner revision before reading the existing SDK token.
The relay checks that same owner marker before opening each channel and every
five seconds during long-lived streams. The authority expires after 15 minutes.

The proxy strips caller-provided SDK credentials and inserts the existing guest
owner token only on routes marked SDK-secured by the generated authoritative
route policy. Unknown and remote-access routes retain the guest's own auth
boundary. Health and registry IDs never grant access.

`detach()` revokes the capability, destroys proxy connections and waits for the
owned guest relay process to exit. It does not stop the VM, guest desktop,
supervisor or tasks. Failed process settlement remains an error. Private DPAPI
guest password files are retired after the ready handshake, not retained for the
viewer's lifetime.

Existing managed Hyper-V enrollment without `transport` proves host/VM inventory
only and remains unavailable for product UI connections. The native administrator
can explicitly enroll an **existing** pinned SSH or PowerShell Direct transport
with `packages/host-app/scripts/managed/enroll-windows-hyperv.ps1`. No transport is
inferred from a device ID, fingerprint, app health or vmconnect launch.

Both transports pin the original guest SID/hardware identity, the existing guest
Node path/hash and the registry's actual RSA public key. Existing SSH requires
runtime-owned private identity/known-hosts files with pinned hashes, a pinned host
key alias and an address reported by the original native Hyper-V VM adapter.
The installer does not create an SSH key, authorized_keys entry or network rule.

PowerShell Direct uses the host's existing native administrative boundary, with
no guest network dependency. Run `protect-windows-guest-credential.ps1` as the
existing controller runtime user. It securely prompts for the assigned guest
credential (or accepts explicitly selected private stdin), proves the original
VM's guest SID, then writes a runtime-user/SYSTEM-only DPAPI CurrentUser record.
Entropy binds physical host, native VM GUID, device and runtime SID. The
administrator then pins that record's SHA in the protected enrollment. No
password enters arguments, environment variables, receipts or renderer state.
Existing native Hyper-V/PowerShell Direct privileges remain required; these
scripts do not grant them.

Extending an existing protected enrollment requires
`-ExpectedEnrollmentSha256 <reviewed-current-hash>`. Original host, VM, runtime
SID, device and registered key must match; the prior record is retained and the
replacement is atomic. Existing VM disks, profiles, accounts and lifetime remain
untouched. This also revokes any active connection bound to the previous record.

`openCustomerManagedWindowsProductUi(assertConsent)` opens the same main-only
connection handle after native consent and fresh protected enrollment checks.
The one existing SSH/PowerShell Direct session launches a fixed relay and signs a
fresh challenge with the existing guest device key before the host admits its
SDK token. PowerShell Direct uses streaming process blocks and bounded polling
within one session, rather than a remote process per request. Any missing binding,
changed key, failed signature, revoked record or unsettled relay fails closed.

Native PowerShell/stdin behavior, installation on Windows Home, Console native
connection wiring and browser stream/input behavior require actual device
qualification. HTTP/WebSocket support alone does not prove WebRTC ICE works
through VirtualBox NAT; use the shared product's supported stream path, never a
parallel host computer-control implementation.
