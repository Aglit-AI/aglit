# Aglit Host Agent

Host-local VM management daemon for persistent Aglit workspaces.

This package owns the runtime-facing contract for VM lifecycle and remote-access proxy wiring.  
Use this guide for Linux/Windows/macOS VM setup, screen recording, and end-to-end WebRTC verification.

## Purpose

- Start and manage per-workspace VMs.
- Expose noVNC/runtime proxy targets for remote-access surfaces.
- Keep demo verification auditable with reproducible proof artifacts.

## VM Setup Runbook (Linux + Windows)

Source scripts:

- Linux VM scripts: `scripts/vm/linux/*`
- Windows VM scripts: `scripts/vm/windows/*`
- Windows dual launcher: `scripts/vm/windows/start-and-view-both-vms.ps1`

### Linux VM

1. Build image:
   - `cd scripts/vm/linux`
   - `bash create-image.sh`
2. Start VM:
   - `bash run-vm.sh`
3. Confirm guest is reachable:
   - SSH on forwarded port (`127.0.0.1:2222` by default)
   - VNC surface is available (`127.0.0.1:5905` by default)

### Windows VM

1. Build image:
   - `cd scripts/vm/windows`
   - `bash create-image.sh`
2. Start VM:
   - `bash run-vm.sh`
3. Normalize demo login:
   - `pwsh -File scripts/vm/windows/set-vm-login.ps1`
   - Target credentials:
     - Username: `Aglit VM`
     - Password: `REDACTED_GUEST_PASSWORD`
4. Confirm guest is reachable:
   - RDP on forwarded port (`127.0.0.1:3390` by default)
   - WinRM on forwarded port (`127.0.0.1:55985` by default)

## macOS Guest Runbook (VirtualBuddy on Apple Silicon)

Use this when the demo target is a macOS guest VM (for example `Elegant Dinosaur`) hosted by VirtualBuddy.

### Host prerequisites

On the host Mac (the machine running VirtualBuddy), keep an interactive desktop session logged in and awake.

Required host toggles:

1. `System Settings > General > Sharing`
   - Enable `Remote Management` (preferred) or `Screen Sharing`.
   - Ensure the operator account (for example `aglit`) has full control.
2. `System Settings > Privacy & Security > Accessibility`
   - Allow `Terminal` and `System Events` automation prompts.
3. `System Settings > Privacy & Security > Screen Recording`
   - Allow `Terminal` and `Screen Sharing` as needed for captures.
4. `System Settings > Privacy & Security > Automation`
   - Allow `Terminal` to control `System Events`.

### Host bootstrap commands (SSH)

Enable and refresh host remote control service:

```bash
sudo /System/Library/CoreServices/RemoteManagement/ARDAgent.app/Contents/Resources/kickstart \
  -activate -configure -access -on -users aglit -privs -all -restart -agent -menu
```

If Screen Sharing keeps returning `not permitted`, hard reset the service:

```bash
sudo /System/Library/CoreServices/RemoteManagement/ARDAgent.app/Contents/Resources/kickstart \
  -deactivate -stop
sudo /System/Library/CoreServices/RemoteManagement/ARDAgent.app/Contents/Resources/kickstart \
  -activate -configure -access -on -users aglit -privs -all -restart -agent -menu
```

Then in host UI, toggle `Remote Management` OFF/ON once.

### VirtualBuddy state checks (SSH)

List VM windows:

```bash
osascript -e 'tell application "System Events" to tell process "VirtualBuddy" to get name of every window'
```

Confirm VM artifacts:

```bash
ls -la ~/Library/Application\ Support/VirtualBuddy
plutil -p ~/Library/Application\ Support/VirtualBuddy/<VM>.vbvm/.vbdata/Metadata.plist
```

### First-boot setup flow (macOS guest)

For a fresh guest, complete Setup Assistant with deterministic defaults:

1. Transfer data: select `Set up as new` / `Not now`.
2. Language/privacy/license: continue with defaults and accept.
3. Account creation: create local operator account.
4. Apple ID: choose `Sign In Later` for faster test setup.
5. Final steps (Siri/FileVault/etc.): choose minimal/default path to desktop.

### Known failure modes and fixes (macOS guest path)

1. `Connection failed ... not permitted` in Screen Sharing:
   - Re-run `kickstart` commands above.
   - Toggle Remote Management in host System Settings.
2. `could not create image from display` from SSH `screencapture`:
   - Host is missing a usable WindowServer/session permission path.
   - Use Screen Sharing + interactive capture path instead.
3. VirtualBuddy setup windows linger:
   - Close `Virtual Machine Setup` overlays and keep only the target VM window active.
4. Multiple VM/setup windows produce split-state confusion:
   - Standardize on one VM window (for example `Elegant Dinosaur`) before app/device checks.

## Screen Recording + Visual Debug

### Linux guest

- Preferred: record inside the guest desktop session.
- Fallback: capture via VNC viewer session while reproducing the issue.

### Windows guest

- Preferred: launch and observe via RDP/VMConnect from an interactive desktop session.
- If host-level screenshot capture is black, treat that as a host-session rendering issue and capture inside the guest instead.

### macOS guest (VirtualBuddy)

- Preferred: drive the guest through host Screen Sharing and capture proof from the same active VM window.
- If SSH-only `screencapture` fails, treat this as host display/session limitation; continue using interactive Screen Sharing capture.
- Ensure only one active VM window is used for proof to avoid mismatched device/session evidence.

### Required capture set for debugging

- VM desktop screenshot showing app state.
- Browser screenshot of remote-access page showing stream state.
- Timestamped before/after captures around any deploy/fix.

## Remote Access WebRTC E2E Verification

Goal: verify `aglit.aglit.ai/remote-access/workspaces` renders a live stream (not a loading loop or disconnected state).

URL shape:

`https://aglit.aglit.ai/remote-access/workspaces?workspaceId=<workspaceId>&deviceId=<deviceId>&surface=chat&mode=chat`

### Pass criteria (must all be true)

1. Address bar contains intended `workspaceId` and `deviceId`.
2. Live remote video surface is visible.
3. Stream is interactive (not static black/loading/error panel).
4. Screenshot proof captured from the same tab/session.

### Fail criteria

- `loading conversations` loop.
- `no live stream`.
- `We could not connect to any desktop device.`
- Auth/verification page with no stream bootstrap.

## Probe Script (Headless Evidence)

Use:

`TARGET_URL="<remote-workspace-url>" node scripts/remote-workspace-webrtc-probe.mjs`

Expected success indicators:

- `videoExists: true`
- Non-null video geometry / connected state

Failure indicators:

- `videoExists: false`
- No post-interaction stream bootstrap network activity

## Demo Device/Tunnel Invariants

- Linux and Windows VMs must each have a distinct `deviceId`.
- Device registration should come from the desktop app runtime (do not hard-rewrite at runtime).
- Demo metadata can tag VM identity, but tunnel/device registration remains app-driven.

## Troubleshooting Ladder

1. Same-session recovery:
   - Refresh/retry in the same tab and VM session.
2. Visible-tool fallback:
   - Use browser/desktop control to recover while keeping the same proof surface.
3. Structured failure:
   - Return clear error plus screenshots/probe output and current device/tunnel mapping state.

## Operational Notes

- Do not mark Linux or Windows verified until WebRTC is visibly connected for each platform device.
- Always capture pre-fix and post-fix evidence when changing tunnel/device behavior.
- Prefer deterministic scripts over ad-hoc manual steps so the runbook remains reproducible.
