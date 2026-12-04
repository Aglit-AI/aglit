# Registering connected phones

Use **Agent Settings → Equipment → Phones and simulators**. Connect a phone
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
  On recent iOS versions, qualify the bridge's developer client with
  pymobiledevice3 11.20.0 or newer. Older clients can reach the USB tunnel while
  the phone refuses the advertised developer service on subsequent connections.
  The installer reads `PYMOBILEDEVICE3_BIN` to select the client. Verify several
  exact-device reads on the same tunnel before changing the serving bridge.
  [Upstream RSD fix](https://github.com/doronz88/pymobiledevice3/releases/tag/v11.20.0)
- **Android:** use the existing approved private connection to the original
  host's ADB server, configured through `AGLIT_ANDROID_ADB_HOST` (`host:port`,
  default port 5037), or that host's unique registered ADB endpoint. The runtime
  needs its admitted Android platform-tools client; `AGLIT_ANDROID_ADB_PATH`
  supports existing nonstandard installations. Unauthorized and offline entries
  are excluded. An already configured, connected Android emulator can use the same
  Add device flow. Discovery requires both an emulator serial and `ro.kernel.qemu=1`,
  then reads the existing AVD name. Its public descriptor retains `kind: phone` and
  `platform: android`, with explicit `runtime.kind: android_emulator`, `nativeId`,
  `avdName` and original `hostDeviceId`. Private ADB routing must match those fields;
  capture and input recheck the AVD identity before use.
  For an emulator on the original physical host, the VM's ADB endpoint can
  be a loopback SSH forward to a dedicated host ADB server. Check that this
  server lists only the demo emulator before attaching it. Read the AVD name
  through the selected ADB transport with `shell getprop ro.boot.qemu.avd_name`.
  The `adb emu` console command resolves locally on the client.
  The serial and AVD name identify the configured runtime, not an immutable VM
  instance: recreating an AVD under the same name cannot be detected by these
  checks. The identity read and subsequent ADB action are separate operations;
  host lifecycle changes must remain excluded during an authorized control lease.
  Discovery and these checks alone do not provide instance attestation.
  The client cannot supply
  these fields or change the original host. Registration does not create or start
  an emulator, install a runtime, or grant additional access. Desktop VMs are
  not supported by this registration path. Virtual discovery/control
  evidence does not establish physical-device or Store acceptance.
  Do not expose ADB to the public network. Continuous video
  additionally requires the existing configured scrcpy server artifact.

- **iOS simulators:** the same authenticated original-host bridge exposes existing
  available iOS runtimes through `GET /simulators`. Both booted and shutdown
  devices can be registered; shutdown devices appear offline. Descriptors retain
  `kind: phone` or `tablet`, `platform: ios`, and `runtime.kind: ios_simulator`
  with the exact simulator UDID, runtime identifier and original host identity.
  Registration and discovery never boot, install, clone or create a runtime.
  Capture rechecks the exact booted simulator before using `simctl io screenshot`.
  Input additionally needs the host's existing idb executable selected by
  `AGLIT_IOS_SIMULATOR_IDB_PATH` and `AGLIT_IOS_SIMULATOR_COMPANIONS`, a private
  JSON map from uppercase simulator UDID to its already running companion on a
  private Unix socket or `127.0.0.1:port`. No companion is started implicitly.
  The bridge checks companion UDID, simulator type and booted state before
  sending input and maps captured pixels to the companion's logical screen points. Without that
  configuration the simulator advertises viewing only. Existing bridges need
  the updated bridge runtime and its `host-ios-simulators.js` module; older
  bridges retain physical discovery without claiming simulator support.
  A simulator-only bridge can serve an enrolled VM through the original
  host-only interface. Configure the guest address and exact allowed simulator
  UDIDs, and use the same private token in the host process and the binding
  provisioned for the original guest. Confirm that the guest inventory
  excludes other host simulators and physically attached devices.

For agent inventory use `p1_employee` with `{"action":"list_devices"}`. Supply
`employee_id` from the authenticated roster to filter one employee, or omit it
for self and visible teammates. Each result includes the employee's primary
computer and assigned physical/virtual device descriptors, capabilities and
last-observed availability. It does not discover unregistered hardware on peers,
start runtimes, reserve input, or grant access. Refresh **Phones and simulators**
on the owning employee to discover and register existing targets first.

```mermaid
flowchart LR
  Host[Original host discovery] --> Registration[Employee device assignment]
  Registration --> Inventory[Employee list_devices]
  Registration --> Viewer[Authorized device viewer]
  Viewer --> Bridge[Existing authenticated bridge]
  Bridge --> Target[Exact physical device or existing simulator]
```

Source compilation and schema checks do not establish installed-host, simulator
input or physical-device acceptance. Qualify capture and harmless input on the
original authorized host before reporting live completion.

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
