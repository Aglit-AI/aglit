# Fresh OS setup

Install the OS, run the existing bootstrap, then deploy the full app. R2 VM
images are optional backups; routine bootstrap does not restore or replace a VM.

## macOS

First enroll the **physical host** in Tailscale and verify Remote Login with a
real SSH command from the intended controller. On that physical Mac, run
`pnpm run bootstrap:managed-mac-host` (or
`sudo /bin/bash scripts/deploy/bootstrap-managed-mac-host.sh`). This installs
the system `ai.aglit.managed-host.keep-awake` LaunchDaemon running Apple's
`caffeinate -ims` and enables `pmset -a disablesleep 1`, so lid sleep protection
starts before GUI login. Re-running preserves an already-running job.
`bash scripts/deploy/bootstrap-managed-mac-host.sh --check` verifies the settings
without changing them. This step does not install or re-enroll Tailscale.

The bootstrap also installs the system `ai.aglit.managed-host.wake-recovery`
job. At boot and every 15 minutes it reasserts the sleep override and adds
owned `wakeorpoweron` events on half-hour boundaries covering the next two
hours. Existing events and repeating schedules are preserved. These hardware
wake requests are a best-effort recovery aid during an upgrade; they do not
prove that firmware or an OS installer will wake a closed-lid laptop. The
existing Tailscale app's start-on-login preference is enabled for the setup
account without changing its enrollment or app variant.

Keep the host on AC power and verify the original LAN recovery route before a
restart. The power policy does not unlock FileVault or sign in to macOS. GUI
Tailscale, Chrome Remote Desktop and user-owned VM launchers may still wait for
login. Test one host at a time, checking the new OS/boot, SSH, original VM identity
and actual remote access before restarting the next host. Preserve the existing
VPN identity, login security and original VM; no automatic reboot is performed.
When the user authorizes concurrent upgrades during an onsite maintenance
window, keep the working access/jump host until the other installers have
started and arrange a sign-in/recovery fallback. An installer exit code of zero
can accompany an insufficient-space refusal; read its output and verify the
new OS/build after reboot before reporting success.

1. Install macOS into the host's Tart VM. Complete first login as `admin`, enable
   Remote Login and verify guest SSH from the host with its authorized key.
   Bootstrap currently expects guest user `admin` and noninteractive sudo. Keep
   the host's verified remote access and Tart installation available.
2. Register the host/VM and seed its managed device identity using the existing
   registry workflow. For an unregistered guest, infrastructure-only bootstrap
   accepts `--ssh-host <user@host> --vm-name <name> --skip-app-install`.
3. Run `pnpm run bootstrap:managed-mac -- --host-id <host>`. This uses the existing
   guest, configures sizing/power/display, installs Chrome and the BlackHole 2ch
   microphone cable if missing, seeds a
   missing registered runtime identity, and configures the model proxy. An
   existing different key is preserved and rejected, never overwritten.
4. Run the existing full managed app deploy for that device. Do not start with
   a fast delta on a machine that has no baseline app. Complete first-run macOS
   permissions, Chrome extension enablement and required account sign-ins;
   verify runtime health, browser connection and stable device alias.

BlackHole belongs inside the remote macOS guest. The viewer computer and the
physical Tart host do not need it. Both managed guest bootstrap and the customer
Host's existing mini-computer app setup use one pinned official installer:
SHA-256, Developer ID Installer identity and Gatekeeper approval are checked
before installation; the installed driver must pass its publisher signature
check. An existing signed driver is reused without changing its version. Other
BlackHole variants are preserved for explicit review.

Managed bootstrap uses its existing guest noninteractive sudo grant. Customer
setup opens Apple's Installer inside the mini computer if administrator approval
is needed. Finish that guest prompt, save guest work and restart when requested;
setup never restarts CoreAudio or the guest to force driver activation. Default
audio devices stay unchanged. In a remote calling app, select **BlackHole 2ch** as
its microphone so it receives the viewer's forwarded microphone. Driver setup
alone does not prove either audio direction; verify actual playback and recorded
microphone input through the product. Narrow recovery modes do not install it.

An installed driver bundle alone is not activation proof. Setup retries retain
the restart guidance until CoreAudio enumerates BlackHole 2ch; they do not
reinstall the driver or restart active guest work. An older existing guest can
still be missing this prerequisite even when its Desktop app has updated.

Desktop also checks this prerequisite when its local window starts inside a Mac
VM, including existing installations. It runs the same verified guest installer
in the background, writes a versioned installation receipt in its own profile,
and explains any administrator approval or restart still needed. Chats remain
available if audio setup fails. This runs inside Desktop, never Host reconnect;
it does not replace the VM or rerun guest browser/computer-tool bootstrap.

```mermaid
flowchart LR
  Setup[Host app or managed guest bootstrap] --> Guest[Verify selected macOS guest]
  Guest --> Present{Signed 2ch driver present?}
  Present -->|Yes| Reuse[Reuse installed driver]
  Present -->|No| Verify[Verify pinned official package]
  Verify --> Sudo{Existing guest sudo grant?}
  Sudo -->|Yes| Install[Install inside guest]
  Sudo -->|No, customer setup| Prompt[Open guest administrator installer]
  Install --> Restart[Save work and restart guest when needed]
  Prompt --> Restart
  Reuse --> Proof[Verify both media directions]
  Restart --> Proof
```

## Windows

1. Install Windows and complete first login with the runtime account. Enable
   OpenSSH Server, authorize the controller's public key, and verify SSH over
   Tailscale. Register the device with `runtimeTarget: "host"` and seed its
   managed identity through the existing registry workflow.
2. Run `pnpm run bootstrap:managed-windows -- --device-id <device-id> --wifi-profile <saved-profile-name>`.
   Bootstrap runs directly on Windows,
   configures power and service recovery, verifies Wi-Fi automatic reconnect,
   seeds the registered identity, and installs Chrome if absent. The MSI must
   have a valid Google signature. An existing different identity is preserved
   and rejected. No OS replacement or automatic restart is performed.
3. Install a complete packaged native Windows app for that device. A fresh
   installation requires its executable, supporting DLLs and resources; a
   runtime delta alone is insufficient. Complete first
   browser launch/extension enablement and required account sign-ins, then
   verify app health, live browser connection and stable device alias. Existing
   deploy readiness checks still apply; missing prerequisites fail explicitly.

```mermaid
flowchart LR
  OS[Manual OS install and first login] --> B[Existing bootstrap scripts]
  B --> D[Full managed app deploy]
  D --> V[First-run permissions and browser checks]
```

`pnpm run restore:managed-mac -- --target-host <host>` preserves the old explicit
captured-image recovery flow. It intentionally replaces the target VM. The
`@aglit-ai/host-app` restore commands remain available for other captured recoveries.

Before deleting the retained R2 images, prove this sequence on a spare fresh VM
for each platform. Script tests are useful evidence but do not prove first-run
OS permissions, guest authentication or a live browser extension connection.
Never reset a serving employee VM to obtain that evidence.

## Default GitHub CLI

Normal managed Mac and Linux guest setup, native Windows setup, and Windows guest
setup install `gh` and verify
`gh --version`, including source-free guests. Existing installations are reused.
Mac uses Homebrew when available or a checksum-verified official CLI archive
prepared on the host (no guest Python prerequisite);
Windows uses the checksum-verified official MSI; Linux uses its distribution package
and also includes `gh` in cloud-init. Installation does not provision GitHub credentials
or run login. Narrow permission/browser/model-proxy recovery modes do not install tools.

Background jobs must declare their tool PATH explicitly; macOS launchd does not inherit
an interactive shell's Homebrew PATH. The merged-worktree cleaner installer includes
Homebrew and system binary directories so Git's existing `gh` credential helper works.
