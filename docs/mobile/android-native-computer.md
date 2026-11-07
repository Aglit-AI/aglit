# Android native computer

Android runs packaged ARM64 Bash and Node.js directly on Android's Linux kernel.
It does not boot QEMU, Debian, a guest kernel or a disk image. The existing
`MobileLinuxModule` name and computer request protocol remain transport adapters
for the canonical mobile tools, approvals and browser integration.

PRoot supplies familiar `/home/mobile`, `/tmp`, `/usr` and Termux-prefix path
aliases. It translates paths and traces native processes; it does not emulate a
CPU. This is organizational workspace separation, not a security sandbox:
commands have the Android app UID and its filesystem/network permissions.
Do not describe separate employee directories as a credential boundary.

```mermaid
flowchart LR
  UI[Terminal / Files / agent tools] --> Approval[Existing tool admission and approval]
  Approval --> Native[Native computer capability]
  Native --> Files[Per-computer home and temporary directories]
  Native --> Processes[Native Bash / Node process groups]
  Processes --> Server[Project HTTP server on port 8000]
  Server --> Preview[Cookie-authenticated native preview]
  Preview --> Browser[Existing owned browser tab]
```

## Files, processes and deletion

Each native account/computer binding selects
`no_backup/OnDeviceNative/computers/<account-hash>/<mobile-computer-id>/`.
Its `home` and `tmp` folders map to `/home/mobile` and `/tmp` for commands and
file tools. npm's cache and global prefix are inside that computer's home.
Packaged tools and libraries are shared across computers; provider setup remains
owned by the existing native provider service.

Commands retain bounded output, polling and cancellation. Foreground commands
keep the existing ten-minute execution bound. A Bash completion receipt lets
background commands return while their native process groups remain tracked;
for example, `node server.cjs >/tmp/server.log 2>&1 &`. Deletion stops those groups
before removing the computer’s folders. The first implementation remains
command-oriented with closed stdin, rather than a fully interactive PTY.
Conventional local port 8000 is mapped to a different loopback port for each
computer. Other ports keep native behavior; use port 8000 for the existing preview.
The browser maps `http://localhost:8000` and saved VM preview addresses to this
computer’s owned bridge. The browser origin and HttpOnly capability cookie are
still issued by the native adapter. The proxy checks the cookie before forwarding and removes it before
sending the request to project code. It does not expose a command HTTP endpoint.

The existing employee deletion flow retires tool/session access, then stops the
computer's tracked groups, closes its preview and recursively removes its exact
home/temporary tree without following symbolic links. Browser profiles, saved
records and notifications continue through their existing deletion owners.
Other computers and the shared immutable installation inputs are retained.
As with the rest of this backend, process tracking is not adversarial isolation;
commands that intentionally escape their tracked groups are outside that model.

## Native build inputs

`packages/mobile-app/native/android-computer/runtime.lock.json` pins the official
Termux package versions, URLs, sizes and SHA256 values. Preparation verifies each
archive and the ARM64 ELF dependency closure, and compiles the small launcher and
port adapter with the configured Android NDK. Executables are packaged in the APK
and run from Android's extracted native library directory. No native executable
is downloaded onto the phone. Runtime package license texts are retained.

```sh
python3 scripts/mobile/prepare-android-computer.py \
  --build-dir "$HOME/.aglit-ai/pipelines/mobile-native-computer" \
  --ndk "$ANDROID_HOME/ndk/27.1.12297006"
```

Gradle prepares these inputs by default. Override their output root with
`-PAGLIT_ANDROID_COMPUTER_ROOT=/absolute/path`; explicitly disable the backend
with `-PaglitNativeComputerEnabled=false` to use the existing just-bash fallback.
The admitted executable closure is ARM64 only; other APK ABIs retain just-bash. The development app keeps its
existing `ai.aglit.mobile.linuxdev` identity so native accounts and saved work
survive an APK update. Native dependency changes require rebuilding the APK;
ordinary mobile JavaScript uses the existing Metro/HMR loop.

This is an Android/Bionic runtime, not a general Debian installation. Bash,
Node and pure-JavaScript npm packages are the intended baseline. Linux/glibc
binaries and native npm addons require Android-compatible builds. Mobile
background lifetime remains governed by Android and the existing execution lease.
Native packaging alone does not establish production/store qualification.

## Transition from the development VM

The native backend uses its own workspace import marker, so an old VM-import flag
does not suppress importing the saved just-bash workspace. It does not convert
QCOW2 disks. Export project files from the existing VM-enabled development app
before upgrading and restore them into the corresponding native workspace.
Existing development VM disks are preserved for recovery until their owner has
verified the export. They are not inputs to the new Android build.
