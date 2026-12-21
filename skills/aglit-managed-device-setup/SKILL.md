---
name: aglit-managed-device-setup
description: Use when bootstrapping, hardening, or repairing Aglit managed devices or managed hosts, including Tailscale/SSH reachability, keep-awake power policy, host/guest separation, managed-device identity material, and first-run setup before rollout.
---

# Aglit Managed Device Setup

Use this skill for device setup and development access. Use the platform rollout skill for deployment.

## Development fleet

Local source development is authorized on Agle, Eglit, Milly, Iris, Mike and
Brian, using separate development profiles on their original physical hosts.
Preserve the existing demo/employee accounts and access lists. Miki and Joe are
the published Demo Hosts and installer canaries. Joe also builds Windows releases in its isolated native Pipeline profile. Keep development Hosts and dev services off the canaries and their guests.

Locate the actual prepared source before declaring a device unprepared. Mike's
active source session used a separate checkout while his primary checkout lacked
the current entry. Iris's registered development package identified a prepared
checkout outside `Projects/monorepo`. Inspect the owning process's cwd, the
registered development package's `InstallLocation`, and that repository's Git
worktree list. Preserve existing active owners and dirty work.

Verify the actual native capacity check and original guest filesystem separately.
A signed shell and passing source compilation do not prove VM onboarding or a
working source handoff. Keep capacity, account, renderer/backend reload, native
tools and audio failures explicit per device.

After refreshing source, run the direct Mac launcher with `--compile-only`;
installed convenience wrappers must forward their arguments. Bundle shared setup
contracts from workspace source rather than relying on a prior `dist` build.
Native or source-loader changes since the installed development shell require
one refreshed signed shell. Preserve that compatibility check and the original
profile; ordinary JavaScript edits continue to reuse the compatible shell.

On Windows, an SSH administrator session can activate the registered source app
with an elevated token. Use the existing Limited interactive-user workflow and
verify native context admission; preserve UAC and PowerShell execution policy.
Identify the original VM engine and profile before choosing a resume command.
An enrolled guest with no configured model account or saved model is not ready
for inference, even when the source shell launches and exits successfully.

Original Windows Host source requests must come from its interactive session;
an SSH session can leave a request unacknowledged. Use a bounded Limited
interactive task, retain its response and diagnostic, and remove the owned task
after settlement. `response-pending` is not source readiness. If the renderer's
closed snapshot rejects hardlinked authored inputs, diagnose the exact files.
Only replace proven byte-identical inputs with independent files while preserving
their full ACL, owner, group and bytes, retaining recovery copies and verifying
Git remains clean. Do not weaken the single-link guard or purge pnpm caches.

Keep Windows source paths short. Iris's nested mini-computer profile produced a
294-character Codex worker path: PowerShell listed the file but `-File` could not
open it. The worker must execute its verified closed program without resolving
that long filename, and its temporary download must fit the native path limit.
A successful download is not dependency readiness: the vendor's moving URL can
serve bytes that fail the pinned size/hash checks. Preserve those checks and
report the pin mismatch separately from path or login failures. A pre-extracted
scoped CLI is reusable only after matching its contract size, full SHA-256 and
valid OpenAI signature; never copy account data from another device. Create the
exclusive login directory through the private-directory helper rather than
pre-creating it with `mkdtemp`. Keep the CLI environment isolated, and let the
Host open only its validated official OAuth URL. Iris verified browser sign-in,
model discovery and saved settings this way; original-VM inference remains a
separate acceptance gate.

## Squad development access

Mike, Agle and Eglit use `allen@aglit.ai` for development.
Preserve existing `allen@aglit.ai` sessions. Employee aliases are not login
accounts. Keep Squad credentials off Demo devices and Demo credentials off Squad devices.

1. Resolve the registered employee, guest and workspace. Check the existing
   repair task before starting another rollout or provisioning action.
2. Use `p1_passwords` with website `google` and username
   `allen@aglit.ai` on that device. Never print the password.
   Recover the matching Google login/consent flow while preserving other sessions.
3. For missing credentials or OS credential-store failures, use the existing scoped
   account-secret helper and [machine authentication](references/machine-authentication.md).
   Verify the runtime installed the selected account and can actually log in.
4. Install only selected [development settings](../aglit-development-validation/references/development-configuration.md).
   Verify a short command, disposable file write/read and the required
   authenticated development operation; record exact failures per device.

For synchronization complaints, compare the supervisor active generation and
build-info commit, installed workspace agent version/prompt and development
checkout separately. A public deploy or successful target does not prove
fleet completion. Keep failed targets open.

For authorized binary credential recovery, preserve bytes through every transfer.
Google Cloud CLI secret access formats stdout as UTF-8 and can corrupt a keystore;
use `--out-file` or decode `payload.data` from base64. Validate the restored key
with its native consumer (for example, Java `keytool` for Android), then verify
the Keychain backup by readback. Matching copies alone do not prove usability.
Keep the original recovery source until native validation succeeds; deleting
cloud credentials requires its own explicit authorization.

## Setup Contract

For authorized Apple silicon Mac development provisioning, use
`provisioning_UDID` from `system_profiler SPHardwareDataType -json`, not
`IOPlatformUUID` ([Apple’s registration guidance](https://developer.apple.com/help/account/devices/register-a-single-device)).
Reuse the existing signing key, wait for the exact registered device to become
`ENABLED`, and bind its development profile to that provisioning UDID. Verify
the signed Host actually starts its source session on that Mac; a valid signature
alone does not prove device admission.

- Treat `deviceId` as the stable managed desktop identity.
- Follow the registered `runtimeTarget`. Native Windows devices use the logged-in host account; guest-backed devices keep runtime work inside their registered guest.
- Validate managed remote access on the registered runtime, including a native host when `runtimeTarget` is `host`.
- Demo-only hosts/VMs receive built artifacts and minimum runtime configuration. Engineering devices receive authorized source and scoped development credentials; production signing/deployment credentials remain with Agle.
- The public device alias endpoint is the user-facing route. Raw Cloudflare or quick-tunnel hostnames are replaceable transport metadata and are debug evidence only.

## Tailscale And SSH

- Verify the host is online with `tailscale status` before debugging app or guest runtime behavior.
- For managed macOS hosts, non-`allens-*` Tailscale devices usually use SSH user `aglit`; `allens-*` devices use the normal personal/admin account for that host.
- Enable and verify Remote Login or Tailscale SSH before depending on remote setup:
  - `ssh <user>@<host>.<tailnet>.ts.net 'hostname; whoami'`
  - `tailscale ssh <user>@<host> 'hostname; whoami'`
- If SSH is refused while Tailscale shows the host online, the host is reachable but not accepting SSH. Use an existing interactive/recovery path to enable Remote Login or Tailscale SSH before continuing.
- After changing network, firewall, virtualization, or power settings, verify both `tailscale status` and a real SSH command.
- Restrict inbound SSH on managed Macs to trusted controller devices where possible. Prefer Tailscale SSH ACLs; otherwise use host-side `sshd` allowlists or firewall rules only after confirming a recovery path exists.

## Host Wi-Fi Automatic Reconnect

Every physical managed host that uses Wi-Fi must be configured to automatically reconnect to the managed network before rollout. Do this on the physical host, not only inside the VM/guest. Re-check it after any Wi-Fi repair because manual reconnects can leave a profile in manual mode.

### Windows

Use this for Windows hosts such as `iris`:

```powershell
netsh wlan show profiles
netsh wlan set profileparameter name="Aglit Labs Device Farm" connectionmode=auto
netsh wlan show profile name="Aglit Labs Device Farm"
```

The verification output must include:

```text
Connection mode    : Connect automatically
```

If `netsh wlan show interfaces` returns `Access is denied` because Windows location privacy is disabled, profile inspection and `connectionmode=auto` still work. Do not accept `Connect manually` on a managed host.

### Linux

Use this on NetworkManager-based Linux hosts:

```bash
nmcli connection show
sudo nmcli connection modify "Aglit Labs Device Farm" connection.autoconnect yes connection.autoconnect-retries -1
sudo nmcli radio wifi on
nmcli -f NAME,TYPE,AUTOCONNECT,AUTOCONNECT-RETRIES,DEVICE connection show "Aglit Labs Device Farm"
```

The verification output must show `AUTOCONNECT` as `yes`. If the host uses a different connection name than the SSID, modify the saved connection name from `nmcli connection show`, not the raw SSID.

### macOS

Use this on physical macOS hosts. First identify the Wi-Fi service/device and confirm the managed SSID is preferred:

```bash
networksetup -listallhardwareports
networksetup -listpreferredwirelessnetworks en0
networksetup -getairportnetwork en0
```

If the managed SSID is missing from the preferred list, join it or install the managed Wi-Fi profile before rollout. For fleet setup, prefer an MDM or configuration profile with the Wi-Fi payload `AutoJoin` set to `true`; this is the durable way to enforce reconnect behavior across macOS releases. For hands-on setup, open System Settings > Wi-Fi > Details for the managed network and enable `Auto-Join`.

After configuring, verify the host is still reachable:

```bash
tailscale status
ssh <user>@<host>.<tailnet>.ts.net 'hostname; networksetup -getairportnetwork en0'
```

## macOS Keep-Awake

Use this on physical macOS hosts that must stay reachable for remote work.

1. Verify current state:

```bash
pmset -g custom
pmset -g assertions
```

2. Configure persistent power settings when the user/account has permission:

```bash
sudo pmset -a sleep 0 disksleep 0 powernap 0
sudo pmset -a displaysleep 0
sudo pmset -a womp 1
```

3. On physical hosts, install boot-time lid-sleep protection through the host
   bootstrap after enrolling Tailscale and verifying SSH:

```bash
pnpm run bootstrap:managed-mac-host
bash scripts/deploy/bootstrap-managed-mac-host.sh --check
```

This configures `pmset -a disablesleep 1` and the root-owned system LaunchDaemon
`ai.aglit.managed-host.keep-awake` running `/usr/bin/caffeinate -ims` before GUI
login. Idle `sleep 0` and a login-user agent alone did not keep Milly awake after
an unattended closed-lid upgrade. On Brian, the system job and sleep override
survived a closed-lid normal reboot; LAN SSH and Screen Sharing returned before
login, while GUI Tailscale, CRD and the original VM returned after Mac sign-in.
Do not claim this policy unlocks FileVault or guarantees unattended application
recovery. Keep AC attached, preserve a verified existing recovery route, and
validate one physical host at a time before another restart.

The host bootstrap also installs `ai.aglit.managed-host.wake-recovery`: a
root-owned boot/15-minute job reasserting the sleep override and maintaining
owned one-shot `wakeorpoweron` events covering the next two hours. It preserves
other wake events and repeating schedules, and enables start-on-login for the
existing enrolled Tailscale GUI variant. On Milly, native scheduling and policy
readback passed; closed-lid OS-installer wake remains unproven. GUI sign-in and
FileVault can still prevent remote applications from returning. If the user
explicitly authorizes concurrent disruptive upgrades during an onsite window,
that overrides the default sequential rollout; keep the working jump host last.
Read softwareupdate output even when it exits zero: Mike's insufficient-space
refusal returned zero and did not initiate an upgrade.

4. An existing login-user LaunchAgent may retain additional display/user-session
   assertions. It supplements the system boot job:

```bash
mkdir -p ~/Library/LaunchAgents
cat > ~/Library/LaunchAgents/com.aglit.keep-awake.plist <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.aglit.keep-awake</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/bin/caffeinate</string>
    <string>-dimsu</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>/tmp/aglit-caffeinate.log</string>
  <key>StandardErrorPath</key>
  <string>/tmp/aglit-caffeinate.err</string>
</dict>
</plist>
PLIST
launchctl bootout "gui/$(id -u)" ~/Library/LaunchAgents/com.aglit.keep-awake.plist 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" ~/Library/LaunchAgents/com.aglit.keep-awake.plist
launchctl kickstart -k "gui/$(id -u)/com.aglit.keep-awake"
```

If no GUI domain is available, a background process is only a temporary
session-level fallback, not boot-time protection:

```bash
nohup caffeinate -dimsu >/tmp/aglit-caffeinate.log 2>&1 &
pgrep -fl caffeinate
```

5. Re-check `pmset -g assertions` and the host bootstrap's `--check`. If the machine still sleeps with the lid closed, inspect `pmset -g log`, charger negotiation, and clamshell/external-power state before changing broader settings. `IOPMrootDomain.SleepDisabled` is the override readback; `AppleClamshellCausesSleep` can remain true. After reboot, verify the new boot time, sleep override, system job, real SSH, GUI login state and original VM identity. Do not change automatic login, FileVault, Tailscale identity or permissions merely to make a reboot test pass.

For Screen Sharing sign-in, automated keystrokes can drop capitals or symbols.
After a rejected automated credential submission, stop and hand that exact field
to the user; do not repeat entries until macOS imposes an account lockout.

## Windows Keep-Awake

Use this on physical Windows hosts that must stay reachable for remote work.

- Set sleep timeout to never on AC and battery.
- Set display timeout to never on AC and battery when user-visible validation needs the desktop.
- Disable hibernation.
- Set Wi-Fi power saving to maximum performance.
- Set the managed Wi-Fi profile to connect automatically with `netsh wlan set profileparameter name="<ssid>" connectionmode=auto`.
- Ensure `Tailscale` and `sshd` services start at boot and restart on failure.
- Create or verify a keep-awake scheduled task that runs under the host user and asserts continuous execution-state flags.
- After reboot/login, verify the scheduled task, `powercfg /a`, `tailscale status`, and a real `ssh aglit@<host>.tail...` connection.

## Guest Runtime Setup

For native Windows setup, run `pnpm run bootstrap:managed-windows -- --device-id <device-id> --wifi-profile <saved-profile-name>`. This configures the existing Windows installation directly and requires a seeded identity and working SSH. Install the complete packaged app separately; bootstrap does not claim app readiness.

- macOS managed guests run under the host's `~/Projects/aglit-mac` Tart image tree.
- Use the existing bootstrap for an installed OS guest, followed by a full managed app deploy and first-run account/permission setup. Captured images are optional recovery artifacts.
- Windows managed guests run under the host's `~/Projects/aglit-win` VM image tree.
- Before guest debugging, verify the VM exists on the SSH host, start it if needed, then inspect the app inside the guest.
- macOS runtime private key path: `~/Library/Application Support/Aglit AI/app-rsa-key.pem`.
- Windows runtime private key path: `%APPDATA%\\Aglit AI\\app-rsa-key.pem`.
- Registry public key/fingerprint, local managed private key, and runtime app private key must match. Regenerate with `scripts/deploy/seed-managed-device-identities.mjs` and redeploy if they diverge.

## Verification

- Bootstrap completion requires current authenticated Console proof on the assigned device: correct team/identity, advancing live video, a harmless remote click that visibly changes the desktop, typing into a disposable field, and working video/clicks/typing after disconnecting and reconnecting the viewer. Verify a real model response and read-only tool as well. Record results in the canonical task/chat. Service health, moving cursor, transport acknowledgements, and historical screenshots do not satisfy this gate. Keep bootstrap incomplete when any check fails or cannot be performed.
- On Windows, launch the desktop app with a Limited interactive user token. Elevated Electron can fail Windows Graphics Capture with E_ACCESSDENIED. Do not elevate the capture process to repair input, disable UAC/firewall protections, or silently replay unacknowledged clicks/keystrokes. For a specific OS permission prompt already authorized by the human, use the actual native control to select that authorized choice without asking again. This includes an explicitly authorized Windows Security firewall prompt on the assigned device. Inspect the exact prompt and verify the visible result; an unavailable input channel remains a blocker. This authorization does not approve Aglit task/tool requests or replace their native approval records. Recheck both video and input after a repair.
- Host reachable in `tailscale status`.
- SSH command works from the intended controller.
- Physical host Wi-Fi profile is configured for automatic reconnect and verified with the platform-specific command above.
- Keep-awake policy survives logout/reboot where applicable.
- VM/guest exists and accepts the platform-specific management path.
- Runtime private key is present at the expected guest path.
- Stable alias route reaches the device after app start; if stale transport errors occur, wait 60 seconds for auto-recovery and retry once before debugging registration/watchdog behavior.

## Fast Access Updates

- Grant a user/email pattern on a managed device without restarting desktop:
  `pnpm --filter @aglit-ai/desktop-app run deploy:managed:access:add-email -- --managed-device <deviceId> --email <allen@aglit.ai>`
- Also grant on all managed workspaces attached to that device:
  `pnpm --filter @aglit-ai/desktop-app run deploy:managed:access:add-email -- --managed-device <deviceId> --email <allen@aglit.ai> --include-workspaces`

After setup, use `aglit-managed-mac-rollout`, `aglit-managed-windows-rollout`, or `aglit-remote-qa` for deployment and user-facing validation.

## Native Codex control readiness

Managed Mac bootstrap and both fast/full deploy paths must grant the verified OpenAI app/helper identities after installation, then install the shared permission helper using `--install-native-consent-helper-source` with that release's base64-encoded `managed-macos-tcc.py`. Its fixed runtime path is `/Library/Application Support/Aglit AI/managed/native-capture-consent.py`; the directories and file must be root-owned, non-symlinks, and not writable by group/other. Downloadable VM setup must use the same helper before starting native controls.

Verify access as the runtime user too. A private SSH umask can leave the root-owned parent directories at `0700`; installation succeeds but native controls report the helper missing. The shared installer grants directory traversal while retaining existing read restrictions and root-only write access. Repair through that installer, then repeat the actual native operation.

TCC readback alone is insufficient: an already-running native helper can retain stale permission state, and macOS can show a separate screen/audio consent on first capture. Bootstrap refreshes only verified pre-grant helpers. The managed native adapter runs the bounded `--watch-native-capture-prompts --max-wait-seconds 35` handler during an already-approved tool request, then cancels and awaits it. The handler verifies signed identities and existing capture grants, resolves only the exact native consent, and never changes TCC grants or restarts apps during a tool call. Do not leave a permission watcher running or reset grants to manufacture acceptance.

Verify desktop control and extension browser control separately with original visible proof. Mike's native desktop worked through the Aglit model proxy while the extension returned `Codex auth token is unavailable` from the bundled OpenAI runtime. Model inference credentials do not automatically authenticate plugin service requests. Browser acceptance requires a supported native authentication path or the authenticated device relay plus an actual successful extension operation; enabled-extension metadata is not acceptance.

An isolated outer `CODEX_HOME` does not establish a credential-free browser run. Inspect the preinstalled plugin's allowlisted MCP environment paths too: Agle's successful October 11 benchmark plugin explicitly set `CODEX_HOME=/Users/admin/.codex`, where a ChatGPT credential file predated the experiment. Check credential presence and auth method without printing tokens. Prove managed device-relay acceptance on a guest without a native credential file, using a fresh browser runtime and original screenshot evidence. Never seed dummy identities or synthetic site-policy responses to make that check pass.

## Aglit docs

Before starting, skim [AGENTS.md](../../AGENTS.md) (map + hard rules) and the
[docs topic map](../../docs/README.md). Find this skill's topic in
[docs/INDEX.md](../../docs/INDEX.md) and check [memories](../../docs/agent-guidance/memories.md)
for known pitfalls. Add new durable findings to memories, not to AGENTS.md.
