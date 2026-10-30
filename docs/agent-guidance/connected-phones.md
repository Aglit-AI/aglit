# Registering connected phones

Use the existing **Agent Settings → Equipment → Phones** flow. Connect a phone
by USB, approve the host's USB/accessory request and the phone's trust/debugging
request when presented, then select **Add device**. In a chat's computer viewer,
choose the registered phone from the device menu to view, tap, swipe and type.
Anywhere Access uses the same registration and existing computer/chat access.
The phone viewer keeps fullscreen, Screenshot, Keyboard, Home, Lock and volume
controls available in embedded and fullscreen views. Android also offers Back.
Keyboard text and hardware buttons use the same authorized phone input path.

USB access is a general Host/OS capability. It is not an employee preference or a
separate phone-access switch. The Mac App Store Host declares
`com.apple.security.device.usb`; inherited helpers retain sandbox inheritance.
Packaging checks that the signed Host actually carries the USB entitlement.
The existing Windows Store Host runs as a full-trust desktop package and keeps
its normal OS USB/driver authorization. Registration chooses the target phone;
it neither changes OS permissions nor replaces them.

```mermaid
flowchart LR
  USB[Host/OS USB authorization] --> Registration[Existing Add device flow]
  Registration --> Assignment[Phone assigned to original employee computer]
  Assignment --> Viewer[Authorized chat or Anywhere Access viewer]
```

The runtime discovers only endpoints provisioned in private configuration or
registered on the computer's original physical host. The registration API accepts
only a discovered device ID; it never accepts a bridge URL, native identity,
command or installation path. Existing registered phones remain available without
an additional app-level consent migration. Native transport data stays private.

- **iPhone:** the sandboxed Mac Host provisions the existing bridge's private
  host-only address and credential into its enrolled guest on setup/reconnect.
  The private `host-phone-bridge.json` is mode 0600 and bound to the original
  installation, physical host, VM and enrollment. Desktop reads it when admitting
  phone requests and control runtimes; renderer requests cannot supply or replace it. Existing managed
  deployments can still configure `AGLIT_HOST_IOS_DEVICE_BRIDGE_URL` and
  `AGLIT_HOST_IOS_BRIDGE_TOKEN`, or use their unique registered bridge. Only trusted phones are offered.
  Interactive control still requires the bridge's qualified development tooling.
- **Android:** use the existing approved private connection to the original
  host's ADB server, configured through `AGLIT_ANDROID_ADB_HOST` (`host:port`,
  default port 5037), or that host's unique registered ADB endpoint. The runtime
  needs its admitted Android platform-tools client; `AGLIT_ANDROID_ADB_PATH`
  supports existing nonstandard installations. Unauthorized, offline and emulator
  entries are excluded. Do not expose ADB to the public network. Continuous video
  additionally requires the existing configured scrcpy server artifact.

Each platform reports connection/setup problems separately, so an unavailable
phone bridge does not block registration through the other platform. USB device
access is distinct from removable-volume file permission; the latter cannot
establish phone capture or input permission. See Apple's [USB entitlement](https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.security.device.usb)
and [accessory approval](https://support.apple.com/en-us/102282) documentation.

The entitlement is one prerequisite, not a complete iPhone backend. Verify the
original signed Host/guest's discovery, a real phone frame and harmless visible
input, including reconnect and actual OS denial, before claiming physical/store
acceptance. Local service/renderer checks do not establish that result or App
Review acceptance.

For source development, keep the hidden phone publisher on its generation's
guest API origin, which already serves Vite assets. Its raw capture requests need
the original main-frame SDK authorization. A renderer-server HTTP 200 containing
HTML is not a phone frame, and a separate API origin can fail browser preflight.
Verify the actual publisher URL, decoded dimensions, advancing frames and visible
phone input before treating source compilation or registration as completion.
Give native H.264 its bounded first-frame startup window before starting the
screenshot fallback. Racing a cached screenshot against native capture can abort
a healthy encoder before its first decoded frame. Verify native source selection
and the negotiated viewer codec separately; encoded bytes on the host alone do
not prove browser decoding or a live, controllable phone picture.
Explicit canvas `requestFrame()` publishing needs its own frame-rate limit;
the `captureStream()` fallback rate does not bound those canvas copies or encodes.
Include sustained playback and reconnect in the original sandbox VM acceptance.
