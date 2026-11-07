# Development environment identity

Verify the current shell before selecting a checkout, SSH destination or device.
Run `hostname`, `scutil --get ComputerName` and `id -un` on macOS. Use the current
working directory and `git rev-parse --show-toplevel` to establish source ownership.
If remote access is needed, verify the current registered device and its original
physical host before connecting. A checkout path or hostname is not authorization.

## Agle: verified October 31, 2026

- The current local macOS environment is **Agle**, hostname `Agle-2.local`.
- The local account is `allen`; `/Users/allen` does not imply this is a different
  employee device or an external controller.
- The Git source checkout is `/Users/allen/Projects/monorepo`. Reuse the active
  task checkout when one exists; do not switch a shared checkout's branch.
- `/Users/allen/Projects/aglit-ai` is the Codex workspace/instruction mirror in
  this setup. It has no Git metadata. Its name alone does not make it the source
  checkout to edit, commit or run.
- Older instructions describing `/Users/admin/Projects/aglit-ai` at
  `agle.tailnet.ts.net` refer to the previous managed guest setup. Do not use
  that address as the default way to reach the current shell or interpret its
  failure as proof that the current Agle environment is offline.

These are verified discovery hints, not permanent bindings. Recheck local
identity, source checkout and current registration each session. Do not remap a
registered hostname, move an employee device, copy an identity or grant access to
make an older command work.

## Selecting a development path

Lucas is a retired historical target, not an available development device. Do not
reuse its old Console URLs, employee IDs or offline registrations for validation.
Discover currently running local Dev devices through the existing authenticated
inventory, verify the selected registration against its original physical host,
OS user, active profile, listener and source revision, then use an available
compatible device. Historical QA records and editable employee names are not
current device assignments. One unavailable entry does not block testing on
another authorized local Dev device. Reuse an existing suitable Dev profile;
do not create extra profiles merely to match an old employee name.

Use the existing local task checkout when already running on Agle. Allen authorizes
simulator and emulator testing across all devices, including employee devices and
their original physical hosts; see AGENTS.md's simulator authorization and shared
resource budget. Use an existing authenticated connection, verify ownership and
headroom, and prefer an idle compatible runtime. Physical-device-only checks still
require an authorized real phone.

On Agle, Xcode was found at `/Users/allen/Applications/Xcode.app` while
`xcode-select -p` selected Command Line Tools. Check installed application metadata
(`mdfind 'kMDItemCFBundleIdentifier == "com.apple.dt.Xcode"'`) before concluding
Xcode is absent or asking the user to locate it. Use a per-command
`DEVELOPER_DIR=/Users/allen/Applications/Xcode.app/Contents/Developer` to select it
without changing the global developer directory. Simulator use follows AGENTS.md's
cross-device authorization and resource limits.

Simulator command-line availability is separate from `Simulator.app` GUI
availability. This Agle installation exposes `simctl` but did not include the GUI
application. Boot/install receipts do not establish interactive UI acceptance.
If an app quits before Metro receives a bundle request, inspect only that task's
native crash report. The legacy AppDelegate at this checkpoint traps in UIKit's
scene-lifecycle check on iOS 27 before JavaScript; handle scene adoption as an explicit native change before claiming native
UI acceptance. A simulator-specific result does not qualify physical-phone startup; keep the
original crash evidence and identify the exact runtime used for any comparison.

Direct Desktop API development uses the supported isolated `(Dev)` profile and
private localhost SDK authorization described in
[development and validation](development-and-validation.md#standalone-source-sdk-authorization).
Neither a source checkout nor a healthy API listener proves model access, native
tool operation or UI acceptance.
