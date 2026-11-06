---
name: aglit-device-control
description: Integrate or control physical devices, simulators and emulators through the shared desktop WebRTC event contract and existing device transports. Use for device controls, custom toolbar actions/icons and missing keyboard, touch or scrolling support.
---

Use `packages/types/src/device-control.ts` as the shared command and action contract. `DeviceControlEvent` is the existing desktop WebRTC message without routing. A device declares supported inputs and actions (ID, label, icon and key event); do not add an enabled flag or a second UI command vocabulary.

Reuse the existing WebRTC viewer, input queue, session binding and authenticated localhost/device proxy. `device-control-events.ts` maps click, drag, scroll, type, key and supported gesture events to native handlers. Both p1_iphone and Android use it. Keep provisioning, credentials, original native identity and assignment admission in the existing transports; a localhost address never grants authority.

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
