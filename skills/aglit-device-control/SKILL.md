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
