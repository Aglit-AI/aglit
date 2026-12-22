# Computer Use setup and completion

Use the same `aglit init` flow for an installed Desktop and an explicitly selected
isolated source profile. Starting Electron or loading a renderer only establishes
that the app launched. Setup completion requires a saved name, a selected and
available model connection, the required screen/input permissions, and a
signed-in, enrolled and connected Anywhere Access device.

Setup always signs in and requests Anywhere Access; there is no local-only
ending and no question to decline. `--anywhere-access` is still accepted, and
with it a pending approval is a nonzero exit. The native
Desktop settings window owns OS authentication. Interactive setup waits for that
approval and checks the connection. Unattended `--json` setup reports
`setup.complete: false` and the required local action while approval is pending;
the exit status is nonzero only with `--anywhere-access`. It never supplies an OS credential or enables access through
a settings write. Rerun the same command after approval; saved account and model
configuration are reused and revalidated.

The final setup result includes `setup.scope`, `setup.modelConnectionId` and
`setup.endToEndAcceptance`. Readback is configuration acceptance. A real model
request, viewer action and bidirectional project sync still need their respective
runtime checks. Browser control is not part of completion: when the Chrome
extension does not connect, init reports `browser.connected: false` with
`aglit browser setup` as the next action and still finishes.

## Screen Control permission ownership

The approved native permission architecture is defined in
[Screen Control permission identity](screen-control-identity.md). One stable
Aglit Screen Control app per environment owns both capture and input; production
has no environment suffix. Keep this contract when changing native setup,
packaging, helper signing or CLI updates. The migration and installed-device
acceptance must be verified separately from source configuration.

## Native helpers in source development

Each original isolated `Aglit Computer Use` root can retain a private
`native-helpers.json` beside its existing `installation.json`. This is current
launch configuration, not a profile converter or an identity import. For example:

```json
{
  "screenCapture": "/absolute/reviewed/output/screen-capture-helper.app/Contents/MacOS/screen-capture-helper"
}
```

Keep the file private to the original OS account. Optional `windowsInput` and
`computerUseBundle` values select the corresponding existing native components;
the latter is only for runtimes that still use the pinned Codex helper. These
paths contain no account credentials. Explicit launch environment settings take
precedence. The source launcher, reused dev stack and native environment bootstrap
read the same file. Production profiles continue to use their published bundle.

On macOS the launcher accepts the configured screen helper only after canonical
path, Aglit publisher signature and OS-owner-authentication capability checks. If
no explicit helper is configured, it considers only this generation's or this
source's signed output. It does not search another application's installation,
download a replacement, or substitute an unsigned helper. An incompatible helper
stops startup before selecting the source app entry and reports the required
configuration. OS authentication still occurs separately for every protected
Anywhere Access change.

## Fleet validation

Keep authoring in Agle's canonical checkout. Other original devices consume a
reviewed source revision or a bounded validation change set. Preserve existing
profiles, accounts, enrolled identities, active work and pending approvals. Do not
copy a working device's identity or credentials to repair another device.

For each device, verify its original hardware/user, source root, native listener,
selected generation and renderer. Read persisted setup through that profile's
owner-authenticated native control. Record missing permissions, account sign-in,
helper incompatibility, access disabled and native startup failure separately.
A passing source check or a healthy Agle connection does not qualify the fleet.
