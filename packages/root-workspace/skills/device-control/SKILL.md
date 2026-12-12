---
name: device-control
description: Register and control phones, simulators and devices such as printers or drones through the shared viewer; connect a vendor app or localhost UI and declare its supported inputs and buttons.
---


## Sign in and control an existing phone

Use the matching installed CLI (`aglit-dev`, `aglit-staging`, or `aglit`) and inspect its `--help`. Run its documented `console` command to complete the normal account/device verification using the account signed into Computer Use. Follow the newly opened Console handoff tab with `p1_browser_use`; verify the authenticated account and original device. Do not invent an `aglit login` command or copy credentials between profiles.

Open the Console Devices page, select the exact assigned physical phone, and expand its viewer before input. Use `p1_browser_use` for the visible viewer controls and supported device actions. Verify a live image and the selected identity before clicking or typing. Keep work scoped to the exact background tab. Neither legacy `p1_iphone` nor `p1_android`, including installed aliases, is an execution fallback. Native capture and input adapters remain behind the registered viewer.

## CLI device registration

Run on the original computer hosting the phone, simulator/emulator or control app. Select the matching installed profile: `aglit-dev` for source Dev, `aglit-staging` for Staging, or `aglit` for production. Check `--help` first; both the CLI and its running Computer Use runtime must support these commands. An older runtime must be updated through its normal owner-controlled updater, not replaced with another identity.

```sh
aglit-staging devices discover --json
aglit-staging devices register '<deviceId from discovery>' --json
aglit-staging devices attached --json
```

`discover` returns local candidate devices, current attachments and connection/setup guidance. Copy the candidate's registered `deviceId` exactly; do not pass an employee ID, raw iOS UDID or ADB serial. `register DEVICE_ID` and `attach DEVICE_ID` are aliases for canonical `p1_employee attach_device`. They support discovered physical iPhones/iPads, Android phones, iOS simulators and Android emulators. `attached` reads persisted assignments for the original employee. `devices list` continues to list enrolled computers for SSH; it is not peripheral discovery.

For iOS, preserve existing USB pairing/Trust and developer/input-driver setup. Simulators require installed Xcode/runtime and the exact input companion configuration described below. Android requires an already-authorized ADB connection and the exact discovered emulator/AVD identity. Registration does not create/boot a simulator, install drivers, reserve input, enable remote access or bypass OS authorization. Refresh discovery and reattach the same ID after input setup, then verify the actual Console viewer and declared inputs.

To forget an explicitly attached peripheral, run `aglit-staging devices detach '<deviceId>' --json`, then read `devices attached` again. This does not delete native simulator definitions, erase a phone or remove the primary computer. Never replay a timed-out mutation before inspecting its outcome.

For a printer or other app-backed peripheral:

```sh
aglit-staging devices interfaces --json
aglit-staging devices register --file /absolute/path/registration.json --json
aglit-staging devices attached --json
```

The JSON file contains exactly `device_key`, `display_name`, `kind` (`printer` or `peripheral`), `app_id`, `window_id` and `control_interface`, using the registration example in this skill. Use fresh exact app/window IDs returned by `interfaces`, a stable logical key and only verified supported events. The file must be a regular JSON file of at most 32 KiB; it contains no credentials, employee routing or raw device endpoints. These commands use the same generated `p1_employee` validation and original-host registration service as Equipment settings. For cross-computer work, first use the supported authenticated SSH connection to the exact registered computer, then run that computer's matching CLI. There is no cross-host registration flag.


## Device discovery and control

Read the installed schema, then use `p1_employee` with `action: list_devices` to list the authenticated employee roster and each employee's registered devices. An employee ID, native serial, simulator UDID or localhost port only selects a target; none grants access. Keep the original employee, host and registration together. Use the existing private tunnel, trusted-device verification and revocation. Do not enroll a replacement identity or invent credentials to work around an error.

In the employee's Agent Settings → Equipment, use Phone or existing simulator for native devices, or expand Register another device to register a live control interface for another peripheral as described below. Both UI flows use the same p1_employee service on the original control host. Registration does not boot a simulator or reserve input. In a chat, use the Assigned device menu to switch the existing viewer between the computer and a registered device. Offline devices must be started on their original host before viewing. A screenshot-capable simulator can remain view-only until input is configured.

Control phones and simulators through the authenticated Console browser viewer for the exact registered device. The standalone p1_iphone and p1_android agent tools are retired. Use the installed Aglit CLI for its documented setup, status and Console launch commands; discover supported commands with --help. Do not invent phone CLI input commands or add desktop device-switching logic. Keep native phone capture and input behind the existing registered viewer transport. Devices declare supported desktop events: click, drag, scroll, type and key; toolbar buttons declare their label, icon and key event. The same UI dispatches those events to the existing backend. Unsupported inputs stay unavailable. Current viewer pinch zooms the image locally; it does not provide native multitouch.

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


## Open an employee’s device full screen

In a chat or task, use the root-relative path below with verified, URL-encoded identifiers. Use the configured Console origin only for a direct browser launch or a link outside the app.

```text
/chats?employeeId=<employeeId>&deviceId=<deviceId>&desktopFullscreen=1
```

Use the employee row’s `employee_id` in the path and the exact assigned device ID from `p1_employee list_devices` in the query. Omit `deviceId` to open the employee's default computer. `desktopFullscreen=1` expands the selected viewer. The link uses the current account’s normal sign-in, workspace access, tunnel, and device trust.

On desktop, run `aglit console --employee EMPLOYEE_ID` to open the employee’s device view. Add `--device DEVICE_ID` for a specific assigned device. On a mobile mini computer, use its Browser tool to navigate directly to the same URL on the configured Console origin. A request to open an employee or see their screen should use this device view.

Confirm the page title, employee, and selected device, then wait for the expanded viewer to show a live image. Focus the live surface and send clicks, typing, and scrolling through its remote controls. Use the displayed device actions for supported phone or peripheral controls. If the target or image cannot be verified, report the observed state before sending input. Capture the page title and actual viewer image when reporting what is on screen.

## Register another device's control interface

Use a device's existing visual control surface, rather than looking for a vendor-specific Aglit tool. A printer, drone or other peripheral can use its vendor desktop app. A localhost web UI can also be opened in a dedicated native browser window. First connect or pair the real device through that UI and verify its selected device and live status. An installed app, responsive port or camera thumbnail alone does not establish that connection. If the device only exposes an API, create a minimal localhost UI with a full-screen video/status view and the needed controls, then open it in its own dedicated native browser window. Map typing, clicks and scrolling through the shared desktop events; map custom buttons to verified key-press events that the UI handles. Keep the device API and its existing authentication behind that local UI. This window adapter registers the visible window, not the raw endpoint.

Read the installed p1_employee schema, then:

1. Call action=list_devices and reuse an existing logical registration when it already represents the intended device.
2. Open the intended control UI on its authorized original host, then call action=list_device_interfaces. It returns interfaces with app_id, window_id, display_name and control_interface. Select the exact live app and window; do not substitute a full desktop, an arbitrary URL, or a window from another host. window_id is the exact numeric native window ID returned as a string.
3. Call action=register_device with a stable device_key, a recognizable display_name, kind=printer or peripheral, the returned app_id/window_id, and the chosen control_interface. The registration uses the current authenticated employee and private control host. Agent Settings → Equipment → Register another device invokes this same action. This does not require assigning that employee a laptop.
4. Confirm the returned inventory and a fresh list_devices read both contain the device. Select it in Assigned device, expand the view, and verify live video plus the declared inputs and each custom button through the actual UI. Re-register the same device_key after an app relaunch or window replacement; preserve the logical identity rather than creating duplicates. Detach the exact registration when it is no longer wanted.

The control_interface contains inputs and actions. These are the existing desktop event names; include only supported, verified inputs. For example, send this Bambu registration request to p1_employee after replacing both app/window placeholders with the exact fresh values from list_device_interfaces. Keep the same device_key when updating this logical device:

```json
{
  "action": "register_device",
  "device_key": "bambu-printer-control",
  "display_name": "Bambu Studio (printer control)",
  "kind": "printer",
  "app_id": "<exact app_id from list_device_interfaces>",
  "window_id": "<exact window_id from list_device_interfaces>",
  "control_interface": {
    "inputs": [
      "focus", "move", "mouseDown", "mouseUp", "mouseDrag",
      "click", "drag", "scroll", "type", "key", "clipboard"
    ],
    "actions": []
  }
}
```

The generic app adapter does not implement native gesture, fileDrop or held-key events. An action is {id, label, icon, event}; its event is a type=key press with the app's verified key and optional modifiers (shift, control, option, command) or repeat. keyEvent, when supplied, is press. The UI's click sends that event through the same input queue; do not invent a second command or vendor action endpoint. Available icons are home, back, power, volume-up, volume-down, camera, play, pause, stop, refresh, settings and custom. An icon supplies presentation only: a power icon does not implement device power. Leave actions empty when no suitable app shortcut has been verified.

For Bambu, use the already paired Bambu Studio window from list_device_interfaces (native app_id com.bambulab.bambu-studio), a stable device_key such as bambu-printer-control, display_name Bambu Studio (printer control), and kind=printer. Verify the printer selected in Studio and its live status/camera; there is no special native Bambu tool to install. Do not advertise printer power, motion, heat or print buttons unless their actual event mapping is implemented and authorized. If a print is already active, qualify this registration with status/camera checks and preserve the job.

This window adapter reuses the authenticated app capture, exact-window input, private tunnel and revocation. It does not proxy an untrusted standalone URL or grant access because an endpoint is localhost. Keep existing OS authentication, pairing and device trust intact; registration neither supplies credentials nor broadens them.

## Employee identity when registering a device

Use the exact employee ID returned by the authenticated employee roster and keep it with that employee's registered device ID. Employee IDs are persistent, unique principals; a shared assistant template such as root-agent is not a new employee identity. Never substitute a template ID, display name or physical computer ID for an employee ID, and never manufacture an ID to get past authorization. If an older runtime exposes only a shared template ID, complete its supported identity migration before treating it as per-employee acceptance.

A new public ID alone is insufficient. Existing chat ownership, device assignments and native account bindings must remain attached to the same employee through the verified migration, preserving session and device IDs. Use the normal authorized Console for the actual employee/device. A local assistant inventory or a successful registration response does not prove that the employee can see and control that device in Console.
