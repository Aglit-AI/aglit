---
name: device-control
description: Discover an employee's registered physical phones, iOS simulators and Android emulators, prepare simulator keyboard input, and control supported devices through the existing shared viewer.
---

Read the installed schema, then use `p1_employee` with `action: list_devices` to list the authenticated employee roster and each employee's registered devices. An employee ID, native serial, simulator UDID or localhost port only selects a target; none grants access. Keep the original employee, host and registration together. Use the existing private tunnel, trusted-device verification and revocation. Do not enroll a replacement identity or invent credentials to work around an error.

In the employee's Agent Settings → Equipment, use Phones and simulators to discover and register existing devices on that employee's original host. Registration does not boot a simulator or reserve input. In a chat, use the Assigned device menu to switch the existing viewer between the computer and a registered device. Offline devices must be started on their original host before viewing. A screenshot-capable simulator can remain view-only until input is configured.

Use the installed native tool only when its schema supports the selected target. Do not pass a simulator UDID to a physical-iPhone-only selector. Otherwise use the registered viewer. Devices declare supported desktop events: click, drag, scroll, type and key; toolbar buttons declare their label, icon and key event. The same UI dispatches those events to the existing backend. Unsupported inputs stay unavailable. Current viewer pinch zooms the image locally; it does not provide native multitouch.

For simulator setup or creation:

- First inspect existing runtimes, boot state, ownership, memory and disk. Reuse an idle configured device. If creation is necessary and authorized, use an already-installed runtime and record the resulting exact UDID/AVD identity. Creation never authorizes downloading another runtime or taking over another task.
- iOS screenshots from simctl do not provide typing. The existing host bridge needs an installed idb client and an explicitly configured companion for the exact uppercase UDID: `AGLIT_IOS_SIMULATOR_IDB_PATH` and `AGLIT_IOS_SIMULATOR_COMPANIONS`. Keep the companion on its Unix socket or existing loopback transport; verify its described UDID, runtime and geometry. Update a shared bridge only after its current owner releases it.
- When using Simulator.app keyboard input, check Connect Hardware Keyboard and Send Keyboard Input to Device. When using idb, verify native HID text/key delivery directly; a GUI keyboard preference is not evidence that the bridge can type. A simulator diagnostic app using Keychain also needs its actual simulator app/Keychain entitlements; re-signing alone may not embed missing entitlement sections.
- Android requires the original authorized ADB serial and verified AVD identity. Do not substitute an arbitrary emulator port or reset accounts.
- After configuring input, refresh/re-register the same device to persist its current capabilities. Verify settled visible readback of spaces/punctuation, Backspace, Enter, Tab, tap, drag/scroll and declared hardware buttons. Do not retry a timed-out input without inspecting its outcome.
- Release the reservation and stop only the companion/runtime started for this task. Preserve shared accounts, data, physical-phone ownership and other active sessions.

When an installed action or skill is missing, report the serving runtime generation and observed schema. A repository edit or registered-device badge does not prove that generation adopted it.

On a source-development Mac with existing simulators and no installed Host bridge, `node packages/desktop-app/scripts/iphone/install-host-ios-device-bridge.js --simulators-only` installs the existing authenticated bridge on loopback without USB capture, Appium, physical-phone prewarming or a watchdog. Set `DEVELOPER_DIR` to the installed Xcode. It refuses to overwrite an existing bridge; refresh discovery and attach the exact available devices afterward. Keyboard input still requires the exact idb companion configuration above.

Use `p1_employee` actions `discover_devices`, `attach_device` (`device_id`) and `detach_device` (`device_id`) for the current original employee's peripheral registry. Discovery and UI share the same service and return connection setup guidance. Detach only forgets an explicitly attached peripheral; it never deletes a simulator, changes phone trust or removes the primary computer. Do not treat an offline definition as a running simulator, or registration as input-driver setup. Purge disposable native simulator definitions only after verifying original-host identity, inactivity, reservations and installed-app ownership; then explicitly detach their stale registry entries.

For an isolated source Computer Use Mac, simulator input can run locally behind the same admitted registered-device API without restarting a shared physical iPhone bridge. Reserve and boot the exact idle simulator first, then run:

```sh
node packages/desktop-app/scripts/iphone/setup-source-simulator-input.cjs \
  --udid '<EXACT-UPPERCASE-UDID>' \
  --developer-dir '<INSTALLED-XCODE>/Contents/Developer' \
  --idb '<INSTALLED-IDB-CLIENT>' \
  --companion '<INSTALLED-IDB-COMPANION>'
```

This verifies the original physical Mac and the described simulator/runtime, starts or reuses its private Unix-socket companion, and records only local tool paths and native IDs in `~/.aglit-ai/ios-simulator-input/config.json`. It does not boot/create devices, install dependencies, grant trust, open a TCP listener, or restart the USB bridge. By default the companion exits when the simulator stops or after 30 idle minutes; rerun setup after it exits. For an explicitly retained simulator pool, pass --while-booted to keep this existing companion alive only while the exact simulator remains booted. This does not create a new service, boot loop or scheduler, and never changes another owner's companion lifetime. Refresh `discover_devices` and `attach_device` for the same registration to persist input capabilities. Only verified original-host source profiles use this adapter; installed/managed guests retain their existing bridge. Preserve reservation and headroom checks. Keep the physical phone owner untouched.

On the original native computer, Android discovery automatically probes the existing loopback ADB server when platform tools are installed. It does not start/restart ADB, enable remote listening, or bypass the phone's USB authorization. Explicit bridge configuration and saved endpoints retain priority. Attach the exact discovered serial. For continuous registered video, run the explicit original-user setup once:

```sh
node packages/desktop-app/scripts/android/install-video-server.cjs
```

This installs a pinned official scrcpy server with a verified size and SHA-256 under the original user's private ~/.aglit-ai/tools/scrcpy/<version>/scrcpy-server. The shared adapter validates that artifact before use. Existing explicit AGLIT_ANDROID_SCRCPY_SERVER_PATH and AGLIT_ANDROID_SCRCPY_SERVER_VERSION configuration still takes priority; partial explicit configuration fails. This setup does not launch a scrcpy window, change phone trust, expose ADB, or restart shared services. Verify actual Assigned device playback and controls; discovery alone is not acceptance.


To open a selected employee and device full screen, use the configured console base injected in this runtime's system instructions, then append:

```text
/employees/<nativeRuntimeId>/chats?agentId=<agentId>&registeredDeviceId=<deviceId>&desktopFullscreen=1
```

Use the authenticated native runtime view URL injected in this agent's system instructions for its current employee, then add the exact registered-device ID from p1_employee list_devices. URL-encode IDs. The legacy /employees/ path parameter is a native runtime ID, not list_devices employee_id. For another laptop-backed employee, list_devices device_id supplies that native route ID. With no primary laptop, retain the already authenticated employee/runtime URL or a backend-provided control link; never derive a native route from a peripheral serial, agent ID or missing laptop. Do not hard-code an Aglit production domain, use a local API port as the console domain, or place credentials, tokens, access codes or device transport addresses in the link. The same relative convention works on the already-authorized local Dev app. For the local root landing page, use /?agentId=<agentId>&registeredDeviceId=<deviceId>&desktopFullscreen=1.

These links use the normal Aglit UI, sign-in, workspace membership, existing private tunnel, device trust and revocation. They grant no authority and do not create a chat turn, boot a simulator, or enroll a device. Unknown, unavailable or unassigned devices must fail visibly; never open another device as a fallback. An employee can have no primary laptop and still have explicitly assigned devices. Private control-host routing remains required behind each adapter.

Collapsed device views show only device selection and expansion. Expand before clicking, typing, scrolling or invoking declared actions. Phone buttons come from their shared capability contract; app-backed peripherals use the same exact-window desktop events. Bambu Studio (printer control) is the vendor app control surface on its original host, not a claim that installing the app discovers a physical printer. Verify its selected paired printer and live status before sending any device-specific command.
