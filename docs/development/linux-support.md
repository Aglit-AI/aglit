# Linux support

Goal: install and use Aglit on Linux (x64 and ARM64, glibc, X11 first) with
the same `curl … | sh` installer, CLI and Desktop runtime as on macOS.

Status as of 2026-12-21: the installer, CLI, runtime install, Desktop start,
X11 capture and input, autostart and the self-hosted server were checked in a
Debian 13 ARM64 XFCE VM on Mike (QEMU, `scripts/vm/linux/preview.py`).
Linux CLI and runtime packages are **not published to npm yet**. Until the
`<channel>-linux-<arch>` tag exists, `install.sh` asks the registry for it first
and stops with "Aglit for Linux is not available yet" before downloading Node.
Remove that check, and restore Linux in the unsupported-platform message, when
the tags are published.

## How the Linux runtime is made

The Desktop app's code (`app.asar`) is platform-neutral, and every native
module it loads is an N-API prebuild or a platform package with a Linux
sibling on npm. So the Linux runtime is assembled from the published Mac
Staging runtime instead of a second full build:

`packages/desktop-app/scripts/linux/linux-runtime.cjs`

- `from-npm --source <commit> --arch arm64|x64 --output <new dir>` downloads
  the exact Mac Staging CLI version derived from the commit and its Git
  history. This keeps both CPU builds on the same source even if the Staging
  tag advances. The builder checks the company publisher, npm integrity,
  runtime descriptor, part and archive digests, and packaged build identity
  before assembling the Linux app.
- `assemble --resources <Mac .app/Contents/Resources> --arch … --output …`:
  1. official Electron for Linux at the Mac build's Electron version, checked
     against Electron's `SHASUMS256.txt`; the binary is renamed to the
     environment's product name (Desktop startup requires that name);
  2. swaps platform packages for their Linux builds at the parent's pinned
     version (claude-code, codex, ffmpeg, sharp/libvips, node-pty, wrtc,
     clipboard), copies `prebuilds/linux-<arch>` for better-sqlite3,
     classic-level and audio-capture, the qwen-code ripgrep, and
     `cloudflared-linux-<arch>` (GitHub release asset digest);
  3. removes every remaining Mach-O file and `.app`/`.framework` bundle and
     records them as `unported` in the receipt;
  4. rewrites the `app.asar` header so new unpacked files are listed;
  5. writes `<output>/<id>/{Aglit.<env>-<version>-linux-<arch>.zip,
     built-package-receipt.json, operation.json}` — the same local build
     capsule shape `aglit install --build <receipt>` reads.

The registered build also checks the Electron and cloudflared archive hashes
against the release pins in `linux-runtime.cjs`. Update the pins for both CPUs
when changing either dependency. The builder checks the ELF architecture of
both executables and records the input archive hashes in the build receipt.

The Pipeline lane `linux` in `packages/cli/.aglit/pipelines.yaml` runs
`from-npm` for ARM64 then x64 on Mike. It is `manualApproval` (parked) and
only writes local archives under
`~/.aglit-ai/pipelines/release-artifacts/linux-desktop/`. Approve it after the
Mac lane's Publish CLI for the same commit.

## Area survey

| Area | State | Notes / approach |
| --- | --- | --- |
| `install.sh` | Done | Accepts Linux x64/ARM64 (glibc; musl refused). Pinned Node 22.23.5 `linux-x64`/`linux-arm64` sha256 (from nodejs.org `SHASUMS256.txt`), `sha256sum -c`. Root `${XDG_DATA_HOME:-~/.local/share}/Aglit CLI/<channel>`. Tag `<channel>-linux-<arch>`. Warns about Wayland and missing `xdotool`/`wmctrl`/`xrandr`. |
| CLI platform tags | Done | `environment.runtimePlatforms` adds `linux-x64`, `linux-arm64`; runtime coordinates, update tag patterns, bootstrap gate, install-issue reporting (`LINUX`). |
| Runtime install | Done | `installation.cjs`: Linux runtime in `~/.config/<root>/runtime/<productName>`. Linux has no OS code signature, so the extracted tree is pinned by `treeSha256` at install and re-hashed before each launch (as for unsigned Windows). `aglit ui` refuses without `DISPLAY`/`WAYLAND_DISPLAY`. |
| Local builds | Done | `updates.cjs localLinuxBuildBundle`: `aglit install --build <built-package-receipt.json>` for capsules under `~/.aglit-ai/pipelines/release-artifacts/.package-operations-desktop-app/`. |
| Runtime stop/update | Done | Running-runtime detection reads `/proc/*/exe`. |
| Autostart | Done | XDG autostart entry `~/.config/autostart/<label>.desktop` with an `X-Aglit-Startup` marker; unrelated files are never overwritten. Chosen over `systemd --user` because the graphical session provides `DISPLAY`/D-Bus. |
| Capture | Works (X11) | Electron `desktopCapturer` on X11; `window-recording-service.ts` falls back to gnome-screenshot/scrot/ImageMagick `import`. |
| Input / windows | Works (X11) | `LinuxDesktopAutomation.ts`: `xdotool`, `wmctrl`, `xrandr`. Install them from the distro. |
| Accessibility tree | Gap | No AT-SPI reader yet; agents use screenshots + coordinates. Approach: AT-SPI over D-Bus in a later change. |
| Wayland | Gap | xdotool cannot inject input and capture needs the portal (PipeWire). Run an X11 session (or XWayland apps only). Approach: xdg-desktop-portal ScreenCast + RemoteDesktop. |
| Tray | Untested | Electron tray needs an AppIndicator/StatusNotifier host (GNOME needs the extension). |
| Browser extension | Untested | `packages/chrome-extension` already writes native-messaging manifests under `~/.config/<browser>/NativeMessagingHosts`; needs a run with Chrome/Chromium on Linux. |
| Unported binaries | Gap | Removed from the Linux runtime (see receipt `unported`): Mac-only helpers in `dist-electron` (XPC/SDK client, permission helpers), the `open-computer-use` macOS app (its package already ships `dist/linux/<arch>` builds), `remote-desktop-turn`, `cli-proxy-api`, Codex Computer Use app, customer-vendor-bootstrap, project SMB, store VM engine, `gl`. Features that need them (remote desktop TURN helper, project SMB mounts, VM hosting, Codex Computer Use) are unavailable on Linux until each gets a Linux build. Local model runtime (Python bundle) is also macOS-only today. |
| Process identity | Fixed in source | Linux `ps -o comm=` truncates to 15 characters; the scheduler owner check and provider occurrence lookup now read `/proc/<pid>/exe` on Linux. Takes effect in Linux runtimes assembled from a Mac build that includes the fix. |
| Pipeline runners | Partial | Lane builds archives on Mike (Mac host). A native Linux runner is not needed for assembly; it would be needed for Linux-only binaries above. |
| `packages/server` | Works | `@aglit-ai/server` refuses only win32; `workerd` has `linux-arm64`/`linux-64` builds. Started on Linux ARM64 with Node 24: `/health` 200, `/auth/providers` answers. |
| tsidp (`aglit server init local`) | Supported | `server-tsidp.cjs` pins darwin/linux/freebsd arm64/x64 releases. Wizard runs on Linux; Tailscale enrollment itself not exercised. |
| npm publication | Not wired | `scripts/deploy/npm-package-release.cjs` requires the shared CLI manifest `os` to be exactly `["darwin","win32"]` and maps only mac/win; `npm-runtime-contract.cjs`, `scan-npm-runtime.py`, `npm-desktop-runtime.schema.json` and `public_vendor_provenance.py` know only darwin/win32. Publishing needs: Linux runtime descriptor + parts (`X-runtime.linux-<arch>.environment-<env>`), `staging-linux-<arch>` CLI tags with a Linux runtime pin, and `"linux"` in `packages/cli/package.json` `os` at the same time as the release script change. |
| Install URL | Ready | `packages/server/src/worker.ts` serves `/install.sh` from the `staging-darwin-arm64` CLI; the script is platform-neutral, so Linux works once a CLI with the new script is published. |

## Known costs and limits

- The tree hash runs over the whole runtime (~1.5 GB) before each launch, which adds start time.
- Electron's Chromium sandbox needs unprivileged user namespaces; Ubuntu 24.04+
  AppArmor restricts them for unconfined binaries. If Desktop exits at start
  with a sandbox error, an AppArmor profile for the runtime is the fix (not
  `--no-sandbox`).
- sharp logs that Electron's Linux build may be incompatible with its
  prebuilt binaries; image operations were not exercised yet.
- x64 is checked statically only: the `from-npm` x64 archive for
  `c3ff87b09f32` (698 MB) holds 53 x86-64 ELF files, no Mach-O, and only
  harmless extras (classic-level Android prebuilds, open-computer-use's
  bundled `linux/arm64` build). The end-to-end run was on ARM64.

## Verification run (2026-12-21, Mike, Debian 13 ARM64 VM, X11/XFCE)

1. `sh install.sh staging`: Node 22.23.5 linux-arm64 downloaded and checksum
   verified; then `[AGLIT-RELEASE-FAILED]` because no `staging-linux-arm64`
   CLI is published (expected).
2. Linux runtime assembled from the installed Staging app 5.0.26665
   (`c3ff87b09f32`), Electron 43.4.1 linux-arm64; `aglit install --build`
   installed it and pinned the tree hash; `aglit status` reported it.
3. `aglit ui`: first start failed in the scheduler owner check (`ps comm`
   truncation, fixed above); with the fix patched into the test bundle Desktop
   started headless, `aglit status` showed `running: true` and its loopback
   API ports listened.
4. `aglit init`: account server prompt, terms notice and the
   Google/Apple/Microsoft/Email sign-in choice appeared.
5. X11: an Electron window from the installed runtime was captured with
   `desktopCapturer` (button red), clicked with `xdotool`, captured again
   (button green; page saw the click at the expected screen point).
6. Autostart enable wrote a valid (`desktop-file-validate`) XDG entry; disable
   removed it.
7. `aglit server init local` wizard wrote its profile on Linux. The server
   runtime (`packages/server/dist` with `miniflare@4.20260721.0`, Node 24.24.0)
   started: `/health` 200. `aglit server start local --runtime-bin` reached
   the runtime, which rejected `--open-orange` because the checked-in `dist`
   predates that option (stale build, not a Linux issue).

## Next steps

1. Wire Linux into npm publication (release script, runtime contract, scans,
   CLI `os`), then publish Staging Linux CLIs from the `linux` lane.
2. Native Linux builds for the unported helpers that matter first
   (remote-desktop TURN helper, project SMB/sync).
3. AT-SPI accessibility reader; Wayland portal capture and input.
4. Linux x64 end-to-end check on a real x64 host.
