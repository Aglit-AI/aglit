# Connected phones in Anywhere Access

In **Agent settings → Devices → Phones**, turn on **Allow phone access**, connect
and authorize a phone on the computer's original physical host, then select
**Add phone**. In a chat's computer viewer, choose the phone from the device menu
to view its screen, tap, swipe, type and use its supported device buttons.
The existing computer/chat authorization still applies. Only the authenticated
original computer owner can change the setting or attach a phone.

Phone access defaults to off, including for existing phone registrations.
Disabling it preserves attachments, removes phones from the authorized stream
inventory and revokes phone signaling sessions. Re-enabling restores the same
attachments; an old video reader cannot regain access. The computer stream and
other peripherals remain available. A removed selected phone stays unavailable
until the viewer explicitly selects another device.

```mermaid
flowchart LR
  Viewer[Authorized Anywhere Access viewer] --> Runtime[Original employee runtime]
  Runtime --> Consent[Current owner opt-in and assigned phone]
  Consent --> Bridge[Provisioned private connection to original host]
  Bridge --> Phone[Trusted physical phone]
```

## Host prerequisites

The runtime discovers only host endpoints already provisioned in its private
configuration or the original host's registered phone connections. The public
settings API never accepts a host, port, bridge URL, native identifier, command
or installation path. Enabling access does not install developer tooling, change
phone trust, start an emulator or expose a host service to the public network.

- **iPhone:** provision the existing physical-host iPhone bridge and the trusted
  phone's required development/control tooling. The runtime uses
  `AGLIT_HOST_IOS_DEVICE_BRIDGE_URL` and its existing
  `AGLIT_HOST_IOS_BRIDGE_TOKEN` when configured. Otherwise it uses the unique
  registered bridge on this original host. Only phones reported as trusted are
  offered. Discovery alone does not prove capture or input readiness.
- **Android:** provision Android platform tools in the runtime and its approved
  private connection to the physical host's ADB server. The runtime uses
  `AGLIT_ANDROID_ADB_HOST` (`host:port`, default port 5037) or the unique original
  host endpoint from registered Android devices. Use `AGLIT_ANDROID_ADB_PATH`
  when the admitted client is outside the normal installed paths. The phone must
  enable USB debugging and authorize the original computer. Unauthorized,
  offline and emulator entries are excluded. Do not expose an unauthenticated
  ADB server to the public network. Continuous video additionally needs the
  existing configured scrcpy server artifact; screenshot capture is separate.

Each platform reports ready, unavailable or unconfigured separately. Failure of
one platform does not hide the other platform's phones. Native transport data
stays on the runtime; the viewer receives device descriptors and bounded setup
guidance only. Runtime assignment, current consent and signaling binding are
checked before phone input; capture also checks consent after its native work.
Video readers subscribe to committed preference changes and release the
subscription with their signaling lease.

## Store boundary and acceptance

This feature reuses the store Host's existing network transport and the
runtime's phone adapters. It does not add an unsandboxed helper, grant USB
entitlements or bypass either store's rules. A Mac App Store installation still
needs a separately qualified phone backend; the current iPhone development
bridge is not established as a self-contained Mac App Store capability. Windows
full-trust packaging likewise does not install or authorize a phone backend.

Verify discovery, a real phone frame and a harmless visible input action through
the original signed Host and guest before claiming physical-device acceptance.
Also verify disable during viewing and after reconnect, along with continued
computer access. Local service/renderer checks do not establish native phone
control, installed store behavior or App Review acceptance.
