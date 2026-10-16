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

Existing managed Hyper-V enrollment currently proves host/VM inventory only. It
contains no authenticated guest transport binding. This bridge therefore does
not manufacture a managed Hyper-V lease from a device ID, fingerprint or
vmconnect launch. That route remains unavailable until native enrollment can
admit an existing guest administrative transport and prove the registered guest
key. It must preserve the original VM, identity and host assignment.

Native PowerShell/stdin behavior, installation on Windows Home, Console native
connection wiring and browser stream/input behavior require actual device
qualification. HTTP/WebSocket support alone does not prove WebRTC ICE works
through VirtualBox NAT; use the shared product's supported stream path, never a
parallel host computer-control implementation.
