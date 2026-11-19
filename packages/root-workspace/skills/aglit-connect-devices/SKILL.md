---
name: aglit-connect-devices
description: Set up, connect and repair Aglit computer and browser control. Use for Mac or Windows enrollment, CLI readiness, missing desktop or browser permissions, phones or simulators, and vendor-app or localhost device interfaces. Requires a compatible authenticated runtime.
---

# Connect to your devices with Aglit

Distinguish the **controller**, the **original control host**, the **employee**, and the **registered device**. Enrolling the controller does not enroll another computer. A phone or simulator is attached to an existing control host; an arbitrary peripheral can expose its controls through a vendor app or localhost UI.

## Choose the workflow

- For first-time installation, missing permissions or repair of an enrolled computer, start with [setup readiness](references/setup-readiness.md). Verify desktop control and a connected browser before claiming setup is complete.

- For computer enrollment, automatic browser login with `aglit console`, WebRTC UI control, or private SSH between Macs, read [the connection guide](references/connection-guide.md). Check installed help and runtime compatibility; source Dev validation does not establish availability in an older npm release.
- For physical phones, existing or new simulators, or registering a printer/drone/other device, read [the device integration guide](references/device-integration.md). It includes discovery, input setup, the shared interface, registration examples, and viewer URLs.
- For an existing registration, reuse its exact employee/device identity instead of enrolling a duplicate.
- For GitHub access from a synced project, follow [Git on a newly enrolled device](references/connection-guide.md#git-on-a-newly-enrolled-device).
- For CLI access settings, saved agent prompts, employee discovery, task reads, and cross-device task messages, read [CLI management](references/cli-management.md). Use the current installation’s help and existing authorized channels.

Computer installer support and peripheral adapter support are separate. The documented computer installer targets Apple silicon macOS and Windows x64 with a compatible Desktop release. iOS/Android peripherals run through their supported original host adapters; this does not establish standalone phone or arbitrary IoT runtime enrollment.

## Check the available tools

This plugin supplies instructions, not a transport or MCP endpoint. Use only the authenticated tools actually available for the selected host. Read the installed `p1_employee` schema before using its device actions. When those actions are absent, check the compatible runtime version or use the existing Console Equipment flow; do not invent equivalent CLI commands, raw endpoints, or credentials.

If a terminal is in a cloud sandbox, do not install Aglit there and call it the user's computer. Use an existing authorized host connection or explain the target-side step.

## Complete and verify

Use the existing private tunnel, device trust, and revocation. Preserve native sign-in, USB trust, OS permissions, other tasks' sessions, and active equipment jobs. A localhost address or device ID selects a target; it grants no authority.

Expand the selected device before input. Verify the intended live surface and a harmless declared action with visible readback. Report discovery, registration, live viewing, input, and hardware actions separately. A visible interface, icon, or camera thumbnail does not prove its controls work. If only viewing succeeds, say so.
