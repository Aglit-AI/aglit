---
name: aglit-device-control
description: Integrate physical devices, simulators and app-backed peripherals with the shared desktop WebRTC interface. Use for registration, device controls, custom toolbar actions/icons and keyboard, touch or scrolling support.
---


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


## Adapter development

Use `packages/types/src/device-control.ts` as the shared command and action contract. `DeviceControlEvent` is the existing desktop WebRTC message without routing. A device declares supported inputs and actions (ID, label, icon and key event); do not add an enabled flag or a second UI command vocabulary.

Reuse the existing WebRTC viewer, input queue, session binding and authenticated localhost/device proxy. `device-control-events.ts` maps click, drag, scroll, type, key and supported gesture events to native handlers. The registered iOS and Android adapters use it behind the shared browser viewer. The standalone p1_iphone and p1_android agent tools are retired; do not add desktop device-switching logic as a replacement. Keep provisioning, credentials, original native identity and assignment admission in the existing transports; a localhost address never grants authority.

For an adapter, implement handlers for declared events and leave unsupported commands rejected. Buttons invoke their declared event through the existing viewer keyboard dispatcher; platform mapping belongs in the adapter, not toolbar onClick conditionals. Preserve text exactly, coordinate-space conversion, explicit scroll origin, pointer sequence ownership and orientation checks. Capture/video remain the existing transports. Never replay a timed-out mutation.

Before simulator QA, inventory existing runtimes and verify the selected host, ownership and headroom. Current iOS input requires an explicitly configured idb companion (`AGLIT_IOS_SIMULATOR_IDB_PATH` and uppercase-UDID `AGLIT_IOS_SIMULATOR_COMPANIONS` mapping); simctl screenshots alone do not provide typing. Android needs an exact authorized ADB serial and verified AVD identity. Follow current repository policy for creation/download authorization. Verify real text with spaces/punctuation, Backspace, Enter, Tab, tap, drag/scroll and declared hardware buttons, with bounded settled readback. Preserve accounts and shared physical-phone ownership.

The viewer's current pinch gesture zooms its image locally. It is not native-device multitouch; do not advertise it as native pinch support. Add a native gesture only through the shared event contract and an implemented, verified backend mapping.

For the agent-facing discovery and simulator setup procedure, read the packaged [device control skill](../../packages/root-workspace/skills/device-control/SKILL.md). That catalog entry is what installed root agents discover; the repository AGENTS link alone does not publish a runtime skill.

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

This verifies the original physical Mac and the described simulator/runtime, starts or reuses its private Unix-socket companion, and records only local tool paths and native IDs in `~/.aglit-ai/ios-simulator-input/config.json`. It does not boot/create devices, install dependencies, grant trust, open a TCP listener, or restart the USB bridge. The companion exits when the simulator stops or after 30 idle minutes; rerun setup after it exits. Refresh `discover_devices` and `attach_device` for the same registration to persist input capabilities. Only verified original-host source profiles use this adapter; installed/managed guests retain their existing bridge. Preserve reservation and headroom checks. Keep the physical phone owner untouched.

Original native Android discovery can reuse an already-authorized loopback ADB server when platform tools are installed. It never starts ADB or enables network listening. Continuous video can use the explicitly installed pinned artifact from node packages/desktop-app/scripts/android/install-video-server.cjs; explicit encoder environment configuration remains authoritative. Follow the packaged device-control skill for setup and actual viewer verification.


For arbitrary devices, use p1_employee list_device_interfaces to choose an exact live native app/window and inspect its declared control interface. register_device takes a stable device_key, display_name, kind (printer or peripheral), app_id, window_id and control_interface. Read back inventory; re-register the same logical key when its control window changes. Equipment → Register another device invokes this same service and authorization; Phone or existing simulator remains the selector for native devices.

Use an existing vendor app, or create a full-screen localhost video/status UI with controls and open it in a dedicated native browser window. Register that exact window through the existing app capture/input transport; a raw endpoint is not an admitted URL proxy. appControlInterface declares the supported desktop events; custom buttons send verified key-press events through the shared dispatcher. Native gesture, fileDrop and held-key events remain unsupported. An icon does not implement its corresponding action.

For Bambu, use Studio's existing paired printer view, register its live com.bambulab.bambu-studio window as Bambu Studio (printer control), and verify status/camera while preserving any active print. There is no special native Bambu tool to install. The packaged device-control skill contains the full registration procedure, interface example and action icons; preserve its simulator setup, authenticated URL and expand-before-input guidance.


## Protected iPhone XCTest approval

On iOS 27 and later the bridge taps, swipes, types ASCII, presses buttons and takes screenshots through CoreDevice, which never asks for the passcode. Work from screenshots and coordinates. XCTest is still needed for `source`, selector taps, `set-value`, `pinch`, `set-orientation`, landscape coordinates and non-ASCII typing: those fail with an explanation unless the request sets `allowXctest`, and that request can show the passcode prompt, so set it only when someone can approve it on the phone.

When iOS asks for its passcode to enable XCTest UI Automation, use the original USB Mac’s existing protected bootstrap: `node packages/desktop-app/scripts/iphone/host-ios-device-client.js authorize-xctest <exact-udid>`. Supply the owner-provided four- or six-digit numeric device passcode through protected stdin only; never put it in argv, a shell history, ordinary tool arguments, logs or a repository. Read the exact-device retained credential instructions first. A Mac/Remote Desktop PIN is not an iPhone credential without the owner’s explicit confirmation.

This is the credential-entry exception, not a second app-control transport. The helper verifies the owner-controlled original loopback bridge, trusted exact USB device and a fresh native screen. On-device English text must identify **Enter iPhone Passcode / XCTest / Enable UI Automation** before any HID input. It clears only that verified secure field, rechecks it, submits once without Return, and verifies the original driver through a real read. Images/OCR and credentials stay in memory. Unknown/localized prompts, unsupported passcodes and uncertain input fail closed; never retry a timed-out key or bypass the OS approval. Stop task-owned recordings before entering credentials. After approval, return to the authenticated Console browser viewer for the exact registered phone and actual voice testing. No new listener, device identity, persistent permission or shared bridge restart is required.

## Aglit docs

Before starting, skim [AGENTS.md](../../AGENTS.md) (map + hard rules) and the
[docs topic map](../../docs/README.md). Find this skill's topic in
[docs/INDEX.md](../../docs/INDEX.md) and check memories (kept on our computers)
for known pitfalls. Add new durable findings to memories, not to AGENTS.md.
