# Linux on the mobile computer

Status: development-only integration; normal builds still use just-bash.
The existing mobile computer now has an optional iOS guest adapter, asynchronous
file tools and Linux command execution. Its existing Browser icon opens the
owned phone-loopback forward to guest port 8000. The real app compiled, bundled
and development-signed on the original VM with a local SDK26 compatibility
fallback. On the original physical iPhone, the existing Lucas computer's Browser
icon opened the actual shared Aglit console at `http://127.0.0.1:18976/`.
The console currently displays **This employee is unavailable**; authenticated
API/employee sessions and inference remain unverified. This establishes local
frontend serving and navigation, rather than a complete on-phone Aglit backend.

`scripts/mobile/prepare-linux-preview.py` stages a separate development-signed
copy of the real app with a pinned evaluation core and firmware. It refuses
non-development provisioning profiles. Normal builds do not bundle that core
or enable `AGLIT_LINUX_PREVIEW`. The development seed is installed at
`Documents/LinuxBootstrap/debian.qcow2`; first open copies it into a private,
backup-excluded account/computer directory. The adapter accepts QCOW2 v3 without
encryption, backing files or external data files. It does not mount native app
or provider directories. One guest may run per app process; switching owners or
recovering a failed guest currently requires an app restart.

The native host offers **Open computer** before AI-provider setup is complete.
Manual Terminal, Files and Browser use remains inside the authenticated computer;
AI turns still require their existing provider setup. Browser startup checks the
owned loopback HTTP server through the native adapter, independently of the guest command channel, allowing
up to six minutes for the current development image's cold boot.

Owned HTTP navigation uses a native preview method that validates the live
Linux handle, tab scope and exact loopback origin before loading the page. The
general Vitre MCP navigator retains its HTTPS-only policy. Navigation delegates
continue to check every destination; browser click/input approvals are unchanged.
Development lifecycle stages are capped to 80 entries in the app cache, without
account/provider/command data. Guest serial boot diagnostics use a separate cache
file; neither diagnostic redirects the app process's stdin/stdout.

For each new `RCT_EXTERN_METHOD`, verify its matching Swift `@objc` selector in
the compiled app and exercise the actual phone call. A declaration can compile
while its implementation is missing, leaving the JavaScript promise pending.

Build the actual shared `packages/desktop-app` console renderer with
`node scripts/mobile/build-linux-console-preview.mjs /absolute/new-output`.
The `packages/web-app` root bundle renders the marketing page and is not the
console acceptance target. The helper builds only the browser entry, disables
the checker, and injects routing configuration with `authReady: false`, without
user/device IDs or tokens. It does not package Electron. The helper copies the
available public application icons alongside the compiled console assets.

`scripts/mobile/linux-preview-server.cjs` serves those files inside the guest.
Its fixed `/__aglit-prod` proxy uses the remote production backend and retains
authentication; it is not an on-phone Public API implementation. The server
rejects foreign Host headers. API WebSockets/HMR and a full authenticated journey
are not qualified.
Provision a fresh development image with
`scripts/mobile/install-linux-preview.sh agent.py linux-preview-server.cjs dist-app`
inside the guest. It requires the existing `mobile` user, Python 3 and
`/usr/local/bin/node`; it enables the two services without starting a control
agent outside the actual app's private virtio transport.

## Android Linux development integration

Android has an opt-in `MobileLinuxModule` implementing the shared v2 container
protocol, persistent backup-excluded disk, native-only handles and exact-origin
browser previews. It uses the same unprivileged guest agent and container broker
as iOS; provider credentials and native storage stay outside Linux. Preview
readiness has a separate worker so it cannot block commands or cancellation.
Normal builds retain their fallback until release acceptance is qualified.

Direct Terminal actions use the same persisted tool-approval records and shared
product approval dialog as chat tools. A native-owned local action session binds
approval to the exact input, employee, device and tool execution; rejection,
expiration or host invalidation cancels the action. No raw Android alert or
implicit approval substitutes for that dialog. Capability opening runs separately
from serialized guest command I/O so a cold boot cannot block reopening the UI.

```mermaid
flowchart LR
  App[Existing mobile tools] --> Native[Android private Linux capability]
  Native --> QEMU[Packaged ARM64 QEMU]
  QEMU --> Broker[Shared virtio container broker]
  Broker --> Worker[Unprivileged per-computer Bash / Node / files]
  Worker --> Preview[Project server on guest port 8000]
  Preview --> Browser[Native cookie-bound loopback preview]
```

`native/linux/android-runtime.lock.json` pins official Termux package versions,
URLs and SHA256 values. `scripts/mobile/prepare-android-linux.py` verifies them,
resolves the actual ELF dependency closure and stages generated inputs outside
source. QEMU is an extracted APK native executable; its versioned libraries and
firmware are packaged assets. No native executable is downloaded on the phone.
Use `--build-dir`, `--linux-image` and `--image-sha256` with an admitted standalone
QCOW2 v3 image, plus `--kernel`, `--kernel-sha256`, `--initrd` and
`--initrd-sha256` from that image. Android boots the verified ARM64 kernel and
initramfs directly rather than waiting for firmware/GRUB. Their hashes select
versioned private cache files and are checked before execution. The preparer rejects backing/external or encrypted image files.
QEMU GPL source-offer obligations and full native provenance require separate
production release qualification; local preparation does not establish it.

Provision a fresh sufficiently sized Debian ARM64 guest with
`scripts/mobile/provision-linux-container-image.sh`, reviewed same-source inputs
for the shared installer/guest scripts, and the pinned Node 24.22.2 Linux archive.
Include `configure-linux-appliance.sh` with those inputs. It uses QEMU DNS
without a separate resolver daemon and omits interactive login/time services;
D-Bus, machined and native container namespaces remain enabled. Retain the
base-image checksum and guest-source hashes alongside the generated image.
The recipe locks root, removes SSH host keys and disables serial login.

New containers share the immutable template `/usr` through a read-only bind
mount. Each employee keeps its own configuration, home, temporary files and other
writable directories in a private user/mount/PID/network namespace. Package
installs under the employee home remain persistent. Existing admitted full roots
keep their previous layout.

First creation prepares the small private root in a staging directory and admits
it only after success. One interrupted staging tree is preserved as
`rootfs.interrupted` before rebuilding from the original template. An existing
admitted root is never replaced; a second interrupted copy requires recovery.
The private configuration copy is bounded to three minutes.

Android also supplies the shared desktop viewer with a foreground-only native
view-render stream and JPEG snapshots. It captures the registered mini-computer
subtree, with a maximum 1024-pixel dimension, three frames per second and at most
two owned streams. Track registration and disposal use the pinned React Native
WebRTC module; backgrounding or detaching the view ends capture.
Do not provision inside the phone or host operating system.

Build using `-PaglitLinuxEnabled=true`; `-PAGLIT_ANDROID_LINUX_ROOT=/absolute/input/root` selects the
prepared inputs. Linux debug builds use `ai.aglit.mobile.linuxdev`, preserving
the production installation. `scripts/mobile/android-linux-dev.init.gradle`
reuses the existing public Firebase options for this isolated development package;
it creates no cloud app and does not qualify Google/provider sign-in. Preserve
native engine source/ABI/cache verification rather than bypassing its guards.

Acceptance requires actual app terminal execution, file readback after restart,
a project HTTP server rendered in the native browser, cancellation, employee
isolation and rejection of foreign/expired preview capabilities. Compilation or
standalone QEMU execution alone does not establish app acceptance.

## Architecture to ship

Keep the existing React Native desktop, Terminal, Files, editor and native browser.
Use one ARM64 Linux guest implementation on both iOS and Android, with small
platform adapters for the emulator lifecycle, sandbox storage and native sockets.
Keep the existing native Codex agent and account/provider credentials outside the
guest. The agent's existing tool capability invokes the guest backend.

```mermaid
flowchart TB
  UI[Existing mobile Terminal, Files and Browser controls] --> Tools[Owned native computer capability]
  Tools --> Adapter[iOS / Android lifecycle and socket adapter]
  Adapter --> QEMU[Interpreter QEMU ARM64, no JIT required]
  QEMU --> Linux[Persistent ARM64 Linux disk]
  Linux --> Agent[Shared unprivileged guest agent]
  Agent --> Shell[Bash, subprocesses and package managers]
  Agent --> Files[Real guest project filesystem]
  Linux --> Web[Guest development server]
  Web --> Forward[Explicit guest port forwarding to phone loopback]
  Forward --> Browser[Native browser local web preview]
```

The guest channel is newline-delimited JSON over a **private virtio serial
channel**, named `ai.aglit.control`. It is not a public HTTP route, and guest
messages/ids never authorize native actions. `native/linux/guest/protocol.json`
defines request shapes; `agent.py` rejects unknown fields before side effects.
The same guest code can also run with `--stdio` for an explicit development shell.
The agent opens its channel, drops to the guest's `mobile` account, then executes
Bash in isolated process groups. Commands can spawn real Linux subprocesses.
This first backend is command-oriented (stdin is closed), not an interactive PTY;
TTY input/resize and persistent shell environment still need implementation.
Polling bounds output; cancellation targets the originally created process group.
The editor reads/writes the guest filesystem directly, avoiding a JSON mirror of
node_modules or the existing 2 MiB workspace cap. Individual editor files remain
bounded to 256K characters. File tools are limited to /home/mobile and /tmp.

The first production image needs a `mobile` account, Python 3.11+, Bash, and the
root-owned guest agent. It must not mount the app sandbox or provider home. A
native owner binds the channel to the authenticated computer/account before
exposing any tool closure. Raw IDs, browser URLs and WebView messages cannot open
or switch a guest. The guest process/file operations are unprivileged; image
provisioning and any explicit package-manager elevation need a separate owned
flow, not root execution of every terminal command.

## What the physical iPhone established

The real `ai.aglit.mobile` development build, using native source `4702c64624`,
was installed in place on the original iPhone 14 Pro (iOS 26.5.2), preserving its
account, existing Lucas registry entry and guest disk. Actual product checks:

- **This Phone → Lucas → Open computer → Browser** opened the local console.
  A fresh tab and minimizing/reopening through the existing Browser icon were
  exercised, with the final default URL inspected as `http://127.0.0.1:18976/`.
- The existing Terminal executed Bash as uid **1000**, with Node **24.22.1**.
  It installed a hash-verified console bundle into the same guest web project;
  the guest web server returned HTTP 200 for the actual console HTML/assets.
- The local page rendered the real console header, employee selector, chat,
  tasks and account controls. Its employee connection remained unavailable;
  no successful authentication, remote employee operation or inference is claimed.
- Cold startup took minutes in the current development image. These checks
  do not establish a release memory/performance budget.
- Original-resolution phone screenshots were captured and inspected in the
  originating task. Temporary transfer listeners and USB forwards were stopped.

An isolated evaluation app ran Debian 12 ARM64 using UTM SE 5.0.8's interpreter
core on an iPhone 14 Pro with iOS 26.5.2. One virtual CPU and 768 MiB guest RAM:

- Bash subprocesses and persistent Linux filesystem work.
- Node 24.22.1, npm 11.19.1 and an npm-installed package work.
- Native ARM64 esbuild compiled a TypeScript input in approximately 0.53 seconds.
- HTTPS requests succeeded. A guest HTTP server on port 8000 was forwarded to
  phone loopback port 18976 and opened in the evaluation app's WKWebView.
- The app used roughly 650–784 MiB resident memory in those observations. A cold
  Node invocation took approximately 5.8 seconds; the npm/esbuild setup took
  approximately 91 seconds. These are observations from one device, not budgets
  established across supported hardware.
- The new shared guest backend was also exercised through its explicit stdio
  development channel on this phone: uid 1000 execution, Node child_process, cwd
  return, file read/list/write, stale-save rejection, unknown-field rejection with
  no created file, and cancellation of a running process group. The iOS adapter
  now uses virtio transport; real-app Terminal execution is established above,
  while connected cancellation/editor qualification remains open.
- A built frontend also returned HTTP 200 in the evaluation guest. The actual
  console rendering and existing Browser-icon evidence come from the real-app
  checks above, rather than that earlier HTTP-only check.
- The full Aglit Public API and complete agent turn have not been qualified inside
  this guest. The real app was upgraded in place for development, preserving data.

Current workerd exposed a QEMU TCTI bug: reversed strict/inclusive vector
comparisons mishandle equality. `CMLT` applied to two zero lanes produced all ones.
Rust result conversion then discarded a valid worker handle and later dereferenced
0x8. The upstream source fix is [utmapp/qemu #14](https://github.com/utmapp/qemu/pull/14).
That repository has an inherited mirror-lockdown workflow; submission is not
maintainer acceptance. A rebuilt fixed core has not yet been exercised.

For the exact Linux ARM64 workerd 1.20261027.1 binary used in the experiment,
`scripts/mobile/patch-workerd-tcti.py SOURCE NEW_OUTPUT` creates a separate binary
with an equivalent scalar selection at the affected conversion. It checks the
complete input digest, original instructions and complete output digest, and
refuses to overwrite an existing output. This diagnostic variant served both the
minimal and Node-compatible Worker on the phone. It does **not** fix the emulator
for other binaries/instructions and must not become a generic release patch.

## Remaining native integration

1. Rebuild and qualify the fixed interpreter core from pinned source for both
   iOS and Android ABIs. Reconcile the core and dependency licenses and source
   distribution before bundling: [QEMU is GPLv2](https://www.qemu.org/docs/master/about/license.html).
   Copying frameworks from an unrelated signed app is evaluation evidence, not
   a reproducible release input.
2. Complete native adapters that own serial/QMP sockets and image handles. Do not copy
   the evaluation app's process-global stdin/stdout redirection or chdir: those
   interfere with the native Codex harness in the same process. Do not allow an
   embedded QEMU fatal error to call exit on the Aglit process. Verify clean
   shutdown, restart, memory reclamation and account switching on the original
   phone before selecting this backend by default.
3. Keep one admitted guest active until QEMU global state/reinitialization and
   ownership are resolved. Store disks per authenticated account/computer, exclude
   them from backups, and provision/migrate existing workspace files once with
   recovery preserved. Do not dual-write two authoritative filesystems.
4. Qualify the connected terminal execution/cancellation, asynchronous file access
   and cached tool activity previews. Verify progressive output and persistent cwd.
   Add PTY input/resize for interactive terminal programs. Keep the existing
   generated runtime API contracts and receipt/approval path.
5. Admit explicit guest ports through QMP, bind each forward to 127.0.0.1, and
   release them with their guest owner. The browser may visit only forwards owned
   by its computer. Do not broadly allow localhost: that exposes unrelated app
   control endpoints. Confirm redirects, WebSockets/HMR, stop/restart and account
   switching. The prototype additionally admits only its live native guest's
   exact HTTP loopback origin; unrelated localhost endpoints remain denied.
6. Exercise the same terminal/editor/browser journey on a physical Android device.
   Native Codex and Vitre currently have iOS-specific boundaries; a common Linux
   guest alone does not establish Android product parity.

## Desktop apps, native apps and background execution

| Workload | Expected path | Evidence/limit |
| --- | --- | --- |
| Local web development | Linux server plus phone-native browser preview | Basic HTTP preview demonstrated; HMR and full Aglit journey remain |
| Linux ARM64 Electron | Linux display server plus a displayed/input-enabled guest desktop | Electron publishes Linux ARM64; this guest GUI path has not been run |
| Chromium in Linux | Same guest display path | GUI performance and memory unmeasured; native WebView is the lean first path |
| React Native / Expo JS editing | Linux tools plus web preview or a separately connected native target | Does not create an iOS simulator on the phone |
| Native Android builds | Linux toolchain and SDK with compatible host binaries | SDK tooling/ABI, build resources and installation need separate qualification |
| Native iOS/macOS builds | Xcode on a Mac through a separate owned development computer | ARM64 Linux does not execute macOS Xcode or provide an iOS simulator |
| Windows/macOS app binaries | A matching OS/runtime or a remote computer | Linux ARM64 is not a macOS/Windows compatibility layer |

[Electron's supported platforms](https://github.com/electron/electron#platform-support)
include Linux ARM64, not native iOS or Android. A clickable app button could launch
an installed Linux app and focus its guest display, but a native mobile button
alone does not implement that display/input transport. Do not label the native
browser as Chrome or promise Electron performance without actually running it.

Foreground execution is the common baseline. iOS normally suspends background
apps; finite background tasks cannot provide an always-on dev server. Newer
[iOS continued-processing tasks](https://developer.apple.com/videos/play/wwdc2025/227/)
can extend eligible user-started work but do not guarantee unrestricted lifetime
or availability on older iOS. Android has different foreground-service lifecycle
requirements. Preserve the existing native execution leases and surface pause/
resume accurately; measure memory pressure and disk recovery before release.
