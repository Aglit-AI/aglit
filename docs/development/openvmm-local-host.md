# Experimental OpenVMM Host development on Windows

This source-only path evaluates a fresh disposable Windows VM without elevating
Electron or OpenVMM. The physical host must already have usable Windows Hypervisor
Platform and the Windows hypervisor enabled. Enabling those prerequisites is a
separate administrator operation. The shipping Hyper-V integration stays separate.

Run `node packages/host-app/scripts/dev.cjs --openvmm-dev --bounded --duration-ms 3600000`.
The development compiler substitutes `dev/openvmm-custody.ts` for the Hyper-V
custody implementation and launches unpackaged Electron with the ordinary user token.
All installed guest enrollment, account handling, Desktop installation, local SDK
and UI relay code comes from the existing Windows guest runtime.

## Inputs

Prepare the owning checkout's ignored `packages/host-app/.dev/openvmm-assets`
directory with a closed `manifest.json` of this shape. Supply actual SHA256 values;
all files are checked before launch. Keep the Windows ISO and public Desktop/Codex
packages in the normal development resource locations. Never copy another VM,
profile, account database, disk or TPM state into this checkout.

```json
{
  "kind": "aglit-openvmm-assets-v2",
  "engine": "openhcl",
  "files": {
    "openvmm.exe": "<sha256>",
    "MSVM.fd": "<sha256>",
    "openhcl-x64.bin": "<sha256>",
    "OpenSSH-Win64.zip": "<sha256>",
    "relay.exe": "<sha256>"
  },
  "qemuImg": "C:\\absolute\\path\\qemu-img.exe",
  "qemuImgSha256": "<sha256>"
}
```

When preparing existing public development archives, create the owning
`development-application-v1` root and selected build directory with explicit
private owner/SYSTEM DACLs. An inherited private DACL is rejected by the native
profile guard. Verify copied public archive bytes against their baseline; do not
copy a sibling checkout's private application or account profile.

The evaluation uses official Microsoft OpenVMM CI run
[39511137572](https://github.com/microsoft/openvmm/actions/runs/39511137572), revision
`284127421030e1cc7c803183662b4287230e5f13`, its x64 Windows OpenVMM and x64 OpenHCL
IGVM artifacts, Microsoft mu_msvm firmware v26.0.42, and official
[Win32-OpenSSH](https://github.com/PowerShell/Win32-OpenSSH/releases/tag/v10.4.0.0p1-Preview).
The `openhcl` mode uses OpenHCL firmware and vTPM. The prepared `native-tpm`
mode uses MSVM firmware and an upstream engine compiled with the `tpm` feature;
that mode remains unqualified until the approved build and guest checks pass.
The OpenHCL payload supplies firmware and vTPM; the standalone firmware file is
retained in the evaluated asset manifest. Consult the exact engine's `--help`;
[OpenVMM's CLI is not a stable compatibility interface](https://openvmm.dev/guide/reference/openvmm/management/cli.html).

## Windows Desktop display

For the Windows x64 native TPM engine, start with the Microsoft revision above
and apply [the display patch](../../packages/desktop-app/native/openvmm-1080p.patch)
at the root of the upstream source with `git apply`. The SHA-256 of
`vm/devices/uidevices/src/video/mod.rs` after patching must be
`e1675fb7f3ae0bda75952f36af9d08141607ac6d9c11025b9089a95698a74a7d`.
The synthetic adapter adds 1920×1080 as the preferred mode and keeps both
older modes. A 32-bit frame occupies 8,294,400 bytes of the 8 MiB framebuffer.

Use the x64 MSVC environment with Rust 1.95.0, its matching `llvm-nm` and
`llvm-objcopy` on PATH, CMake 3.31.8, Perl, protoc 36.2 and `OPENSSL_NO_ASM=1`.
Use a private target directory with a neutral path outside the user profile
(or a session-local drive mapping to that directory). OpenSSL embeds the
target path. Remap the user profile in a local Cargo configuration file,
substituting the actual profile path for the example below.

```toml
[target.'cfg(windows)']
rustflags = ['--remap-path-prefix=C:\Users\builder=/build']
```

Run `cargo build --locked --config <local-config.toml> -p openvmm --no-default-features --features virt_whp,net_consomme,tpm --profile light --config profile.light.debug=0`.
Check the executable for local paths, confirm its CLI options and record its
size and SHA-256 before signing.

Qualify the executable before updating `desktopEngine` in
[the Windows pins](../../packages/desktop-app/scripts/windows-openvmm-pins.cjs).
Place the approved unsigned bytes as `openvmm-desktop-<sha256>.exe` beside the
runner's `windows-openvmm-assets.json`. Keep the original Host descriptor,
engine and signing inputs intact. The Desktop build verifies both inputs and
bundles only the Desktop engine as `windows-openvmm/openvmm.exe`. Follow the
[signed Desktop procedure](../operations/windows-artifact-signing.md#include-openvmm-in-standalone-desktop).

The unattended answer applies only to new installations. On an existing VM,
check that the guest offers 1920×1080 after a cold start with the signed engine.
If Windows retained a smaller mode, select 1920×1080 in the interactive session,
then verify the active and saved modes and the Console stream's native video size.

## Ownership and lifecycle

Each installation creates a private dynamic VHDX, fixed VHD VMGS container, guest
UUID, SSH client key and pinned guest SSH host key under the owning development
profile's `customer-windows-openvmm-v1`. SSH uses the private VSocket endpoint through
`openvmm-vsock-proxy.py`; Python for Windows must be on PATH. No SSH TCP port is
forwarded. The guest relay starts at boot as its original user through a limited
S4U scheduled task, without storing a task password. New guest SSH installations
listen only on guest loopback and permit only pinned-key authentication. VNC is an
auxiliary installer viewer, separate from the actual Aglit desktop stream.

Windows license acceptance and scoped Codex account-import approval remain
explicit. Retire temporary first-logon credentials before guest enrollment. The
answer media contains secrets and stays in the private VM directory. Successful
enrollment retires its attachment; subsequent starts use the original system disk
and VMGS only. Format VMGS once, never on reopen. Normal Stop requests guest OS
shutdown and waits for engine exit. Do not leave an owned engine or viewer running
after a bounded task.

## Qualification boundaries

Booting Setup and compiling Host do not establish E2E support. Verify installed
Windows with TPM 2.0/Secure Boot, original guest SID/UUID, app installation, Host SDK
connection, inference using the approved Host account, browser and terminal tools,
native computer capture/focus, advancing desktop frames, and graceful stop/reopen
with the same identity and persistent TPM. Preserve the first failed outcome.

Current qualification found a blocking persistence gap in the evaluated prebuilt
OpenVMM/OpenHCL combination: UUID and SID survived engine restarts, but the TPM
endorsement-key SHA256 changed. OpenHCL explicitly logged `tpm_persisted=false`
and "using ephemeral stores" despite a persistent VMGS file. Do not claim TPM
identity preservation, migrate a real computer, or retire Hyper-V on this evidence.
The local Windows build of that pinned source with `virt_whp,net_consomme,tpm`
compiled successfully using Rust 1.95.0, Visual Studio 2022, portable Strawberry
Perl and the matching Rust LLVM tools. Its native UEFI/TPM path preserved the same
TPM endorsement-key SHA256 across two distinct cold boots, with the original VM
UUID, guest SID and Secure Boot intact. GitHub Actions remains disabled. Full
installation, inference, native-tool and streaming proof are still required. Do not use the
upstream `--test-gsp-by-id` shortcut: it uses a public test seed and substitutes a
fixed BIOS GUID, which does not preserve this VM's identity.

The initial installation needed one manual power cycle after Windows Setup stayed
at “Your PC will restart in a few moments” without disk writes or an engine reset
event. Windows continued its next installation stage from the same disk/VMGS.
This remains a limitation until automatic first-stage restart is understood.
Disk growth, update preservation and display reconfiguration are explicitly
unqualified. CPU/memory changes require the original guest to be stopped.
OpenHCL under WHP has different management and performance characteristics from
[OpenHCL on Hyper-V](https://openvmm.dev/guide/user_guide/openhcl/run/openvmm.html).

## Reusing the existing guest scripts

The runtime already separates Windows guest business logic from three custody
operations: `runGuestProgram`, `guestControl(copyto)` and `openUiRelay`. Preserve
`customer-windows-guest-program.ts`, enrollment/identity guards, existing bootstrap
PowerShell and the UI relay. A transport must execute as the original guest user,
preserve closed stdin records, transfer exact hashed bytes, and provide full-duplex
streams. A LocalSystem agent does not satisfy the original user/SID checks.

The adapter carries pinned-key SSH over OpenVMM's VMBus VSocket relay. The guest
forwarder connects only to its existing loopback SSH service. The host uses an SSH
ProxyCommand against `--vmbus-vsock-path`, without a network SSH forward. This path
has executed guarded PowerShell on the installed Windows Home guest. Large stdin
still stalls on both evaluated engines. The adapter uses the signed guest SFTP
server through the same pinned SSH connection for large setup packets and files.
The actual 1.6 MB shared copy-plan packet transferred in under a second and its
unchanged guarded script completed. Small programs retain bounded stdin reads.
Large packets use fresh private staging files, exact size/SHA256 checks and the
same closed packet and original UUID/SID guards. File copies reserve a new guest
file before SFTP, then verify the complete size and SHA256. The shared setup has
installed the Aglit application, Chrome 156.0.8078.48 and the official Store-signed
Codex package 26.1016.6573.0 in the original interactive guest session. Authenticated
SDK channels now pass bidirectional traffic after restoring the installed app.
Full inference, tools and streaming remain under qualification.

The Codex package includes a packaged service. Windows rejects registration from
the SSH service session and also from a limited interactive task. Shared setup
uses a temporary interactive task with the original administrator user's highest
existing token inside the guest. It rechecks package SHA256, original SID and UUID,
returns only a closed result record, and removes the exact owned task/files.
This does not elevate the physical Host process or create another guest account.

Windows PowerShell uses .NET Framework: `ProcessStartInfo.StandardInputEncoding`
is unavailable. Check actual guest APIs when adapting stream handling. The initial
PowerShell-to-Node live stream bridge admitted the original scope but did not
forward subsequent RPC frames. The source-development adaptation retains shared admission and the canonical Node
protocol. Node inherits SSH input/output after protected scope-file admission;
redirecting its diagnostic stderr makes .NET supply the standard handles. An
actual run opened 131 guest channels and returned 554,364 encoded bytes with zero
invalid frames after the SDK app was restored. This is transport evidence, not
inference or tool qualification.

Cold reconnect must restart the installed Aglit app as well as Codex and Chrome.
The previous native-app-only resume left port 49117 without a listener. Reusing
`resumeInstalledSharedApplication` reopened the original user's app and restored
that listener, without importing another account or changing saved configuration.
The same original TPM endorsement-key hash, SID and UUID were measured again on
the 2026-10-26T08:58:02.5000000Z cold boot with Secure Boot enabled.

```mermaid
flowchart LR
  Host[Host shared guest runtime] --> SSH[Host OpenSSH client]
  SSH --> Proxy[Python ProxyCommand]
  Proxy --> Socket[Private OpenVMM Unix socket]
  Socket --> VMBus[VMBus port 4022]
  VMBus --> Relay[Original guest user relay]
  Relay --> GuestSSH[Guest loopback OpenSSH]
  GuestSSH --> Scripts[Existing guarded PowerShell scripts]
```

Compile `dev/openvmm-vsock-relay.cs` with the Windows .NET Framework C# compiler,
referencing System.Management, System.Windows.Forms and System.Drawing. Pin the
result as `relay.exe` in the local asset manifest. Initial private answer media
includes that binary and the new VM's UUID. The bootstrap copies them into its
own guest directory and registers the original-user startup task. Cached-answer
cleanup compares the original mounted answer structurally, recognizing only
Windows' exact password-redaction marker and processed-pass attributes; changed
or foreign answers remain blocked.

Microsoft Pipette is another viable local-development transport. Its Windows
guest agent executes processes, transfers files and returns standard streams over
VSocket. The host client is a Rust library using OpenVMM Mesh, not a general-purpose
command CLI. Adoption needs a native host bridge, pinned matching guest/client
versions and original-user execution. The project calls it test infrastructure
with a changing internal protocol; do not treat it as a production management API
or run test runners to use it.

Unattended first-logon scripts suffice to install initial guest components and
already ran successfully here. They do not replace ongoing host-to-guest operations
in the current runtime. Reimplementing PowerShell Direct adds its session and
remoting protocol and is a larger change than reusing the SSH adapter.

References: [Pipette](https://openvmm.dev/guide/dev_guide/tests/pipette.html),
[Microsoft Hyper-V sockets](https://learn.microsoft.com/en-us/windows-server/virtualization/hyper-v/make-integration-service),
[SSH over VSocket pattern](https://libvirt.org/ssh-proxy.html).


The first complete operator run established actual terminal marker output and
native Notepad input, capture and focus. Browser calls rejected the selected
Windows worker, a model interruption occurred, and the 12-minute observation
ended without a final reply. Desktop video did not advance; a 2x2 publisher
initialization frame must never count as desktop-stream acceptance. Qualification
remains incomplete. The original session was subsequently observed as cancelled.

After that run reported sustained saturation on both virtual CPUs and memory
pressure, native stopped-VM resource controls changed this same VM from 2 CPUs /
6144 MiB to 4 CPUs / 8192 MiB. Its disk, account, UUID and VMGS were preserved.
Another development process with a still-live recorded PID now reports power as
unavailable, preserving the actual owner's control rather than claiming stopped.


A source guest build must compile all workspace dependencies, including the SDK,
before packaging. A missing SDK `dist/index.js` left Electron alive at its startup
error dialog without an API listener; `APPDATA/Aglit AI/bootstrap.log` identified
the missing module. The development archive producer now rejects that package.
Action tools carry the canonical dependency-free native adapter, without an
unused full SDK copy and its unrelated browser/remote dependencies.


The rebuilt `ba786456128dfa1153588086507cdaf1dae0bb01` archive installed in the
original VM. Its SDK entrypoint matched the sealed SHA-256, authenticated SDK
`/health` and `/agents` returned HTTP 200, and the Host reply-only check completed
with its exact nonce and no retries (session `8407dffa-6fb3-410e-bcaf-89d55f0eefdc`).
This does not qualify browser/native tools or desktop streaming. The full operator
check continues collecting tool evidence when initial video is unavailable, while
its final acceptance still requires real advancing video.


The full installed-build run completed real Chrome page title/capture, Notepad
input/capture/focus, terminal marker output and three retry-free Codex replies.
Chrome foreground activation remained denied. Session
`5023e4cf-9840-40bf-b3f4-e8c8b2ba22da` records those results; desktop ICE exchanged
offers/answers but stayed in checking with no video.

Local guest desktop sessions intentionally receive no STUN/TURN servers. For the
source-only OpenVMM Host, `scripts/dev.cjs` disables Chromium
`WebRtcHideLocalIpsWithMdns` so this authenticated local peer can receive a literal
host address across Consomme NAT. The focused check
`e112d634-6791-4913-8fad-88f2d980f3ee` then reached connected ICE and advanced from
2 to 4 real 1024x768 frames. A separately inspected received PNG showed the actual
Windows desktop and Codex window. No firewall rules were changed. This remains a
source-development setting; shipping/Home-host qualification and reconnect/hold
proof are still required.


The remaining Chrome focus denial occurs at the native activation stage after
exact original Chrome publisher, owner, geometry and tab checks pass. The native
Notepad focus path already uses `ShowWindowAsync` to avoid the hidden helper
STARTUPINFO show-state behavior. Chrome now uses that same step before activation;
its shared native type compiled inside the original VM. The foreground transition
still needs verification through the real provider tool after installing this build.


The next full run installed `ff6ee9d41c862939d7e6b8c5bd50ff9ffa8dd662` and
received advancing desktop video, but browser focus failed before native Chrome
activation: the global worker health response temporarily lacked its selected
worker binding. The model turn did not end, and the SDK subsequently proved it
cancelled. The long hold and save/reopen checks therefore did not run.

The private Windows browser client now uses `/health/browser` with exactly one
original guest-session header. The native broker independently observes that
active job, revalidates its job/generation affinity and held worker lease, and
checks the current original account binding. Global `/health` remains selected
runtime metadata. No readiness flag, caller-supplied generation or relaxed health
shape grants browser access. This change requires a new installed-build product
check; it is not evidence that Chrome focus or the full E2E flow passes.


The installed `d8dcdeed1e9c4046f5679dd6dc8e386b0e4c813d` focused run
(`79ffff07-8aa5-4d13-96c9-ea154fd16973`) completed a clean, retry-free model
reply, browser page/AX/capture, terminal output and advancing desktop video.
Job-scoped readiness returned the exact ready shape with the original bindings.
Focus still failed with an observation timeout, and its subsequent management
check did not verify focus. The SDK later proved the job cancelled.

A bounded observation measured session authority at 236 ms and job readiness at
5892 ms. The latter performs two fresh native job/process observations and was
close to the client's eight-second limit. Windows job readiness now has a
30-second limit. Only that local deadline, while the original cancellation signal
is still live, preserves the existing approved REPL and its existing idle timer;
the current action is denied without replay. Cancellation, changed authority and
other errors retain the existing termination behavior. This follow-up change
still requires an installed-build check; neither focus nor full E2E is qualified.


The installed `8b40bb6e1c26e16f814f9e8c39079c089098b99f` was exercised through
the original Host SDK in session `aa05cf64-1f86-4fcf-9fd5-e56b19896def`. Its
model turn ended cleanly with the exact nonce and no retries. Example Domain
read/capture, Notepad input/capture/native app focus and terminal output passed.
Chrome focus reached the native helper and returned an activation denial. The
same live transport, created at 13:30:58 UTC, was still updating at 14:05:05 UTC
with four acknowledged renewals, zero invalid frames and zero HTTP failures.
The earlier scripted startup report remains failed after a guest command
deadline; the original Host subsequently became ready without a VM restart.

A separate diagnostic confirmed the guest harness exposes Windows Window2
`list_windows`, `get_window` and `activate_window`. Activation returned its void
result; a following attempt to inspect Chrome through the computer API was
stopped because browser URL policy could not be established. That diagnostic
ended. It does not prove foreground activation and was not retried.

The focus adapter now locates the original signed, same-user Chrome window, asks
the approved native computer harness to activate that exact returned window,
and then independently verifies its HWND/PID and real foreground state before
selecting the original browser chrome tab. Page inspection stays in the browser
API. Browser and desktop permissions are freshly checked around the operation.
The new helper types and TypeScript compile; the changed adapter still needs an
installed-build foreground-switch check. No Windows input queue or global
foreground policy is changed.


The combined native enrollment assertion now retains the former separate OS/TPM
and private-enrollment checks' total 60-second budget. The observed startup
command expired at the shorter combined deadline even though the same installed
app later became ready. The response still must freshly match every original
identity and private enrollment field; there is no cached proof or retry of
installation side effects. A new cold-start check remains required.

The `83ab73a81342` cold start reached the connected Host, advancing 1024×768
video and an authenticated SDK tool turn. Fresh native observations retained
the original VM UUID, account SID and TPM endorsement-key hash. The physical
OpenVMM process token was not elevated. This establishes startup and identity
continuity; tool focus, the sustained hold and save/reopen acceptance remain open.

For physical-desktop PowerShell flashes, trace the actual parent before changing
guest setup or transport. A bounded trace matched one visible process's complete
command hash to the unrelated `Aglit-Package-CD` Task Scheduler action. Adding
`-WindowStyle Hidden` to that existing local action preserved its encoded payload,
limited interactive user and one-minute trigger; the next scheduled process used
the hidden flag. The Task Scheduler `Hidden` setting controls task visibility,
not console visibility. Existing Host probe launchers already requested hidden
windows. Do not kill user terminals or disable a build task to hide its window.

That installed-build turn ended cleanly without retries. Browser read/capture,
Notepad input/capture, terminal output, repeated replies and desktop video passed.
Chrome focus instead hit the deferred recovery cancellation at 45 seconds; the
return-to-Notepad focus used the legacy helper and also failed. Neither focus
operation passed merely because the tab stayed readable. The sustained hold is
running independently of those failures.

Windows Codex focus now has a bounded 180-second deferred recovery budget when
no shorter hard timeout is configured. Native app focus uses the same approved
Windows harness as Chrome activation, followed by read-only native verification
of the original HWND/PID, executable, app identity and real foreground window.
The stream registry and fresh permissions still gate both paths; denied native
results and cancellation fail without replay. The TypeScript and native verifier
compile, but this follow-up needs installation and real foreground-switch proof.

The full 18-minute observation completed all 72 ready-connection/advancing-frame
samples. Save/reopen retained the original UUID, account SID, Secure Boot and TPM
endorsement key; its replacement engine token was again not elevated. The scripted
four-minute reconnect observation expired before the app became available, so that
report remains failed and does not prove a retained-history reply after reopen.
Sealing the next build during the hold also exposed an unwanted automatic update
on reopen. A development Host now updates automatically only on its first
connection; later reopen keeps the installed build unless explicitly refreshed.
The reconnect observation retains the native boot/bootstrap budgets, up to ten
minutes, without treating its deadline as VM loss.

Windows `open-devices`, including setup's automatic open, previously created a
second ordinary web Console window. It displayed an unrelated selected employee
and had no original local VM connection. That extra window was closed through its
own native window, leaving the existing development window. The shared Windows
handler now reuses that same admitted Host window, navigating to the fixed local
Console entry only when its original published connection is live. The changes
compile; the next running Host must verify the single-window behavior.

The running `d13ee12dee16` Host exercised `open-devices` both during setup and
with the original live connection. Both calls succeeded with the same single
physical window. Its guest copy receipt identifies `437462266db8`, with the SDK
present and the native API listening. The next model turn exposed the same
45-second recovery boundary on a cold browser execute before focus, followed by
a lost REPL variable and an unattached debugger error. The bounded 180-second
Windows recovery budget therefore covers native execute/capture as well as focus;
explicit hard limits and cancellation retain precedence. A bounded CPU sample
found a transient PowerShell process and background scanning, not a proven
persistent development-helper loop. No background process or security setting
was changed. This broader recovery fix still needs an installed-build check.

The `437462266db8` native Notepad focus action returned actual success through
the harness and independent foreground check. Chrome capture/focus did not pass.
The twelve-minute stream inspection expired and the original native job was
subsequently observed cancelled. A cleanup-only turn then demonstrated that an
ended stream could precede an active native job and eventual completion; the VM
was preserved until the exact job was positively terminal and its provider process
had exited. Cleanup of the old test document was not confirmed, so it was retained.

The full inspection now explicitly follows the documented exact-tab binding and
capture sequence and allows twenty minutes for the real tool turn. Its deadline
still is not proof of native job completion. Seal a guest build against its exact
clean committed source before editing the next Host inspection; preserve any owned
future inspection edit separately rather than mixing source revisions.


## Current qualification (2026-10-26)

The retained guest build is `6e314ea77e7cb2594acd24cc7f97d5b3e915b28e`.
The latest full tool turn read and captured Example Domain, entered and captured
Notepad text, switched the exact Chrome tab and Notepad window through the native
harness, discarded its temporary document, printed the terminal marker and
delivered repeated replies without provider retries. One physical Host window
remained. The original VM UUID, account SID, Secure Boot and TPM key were retained.
The long hold and subsequent reopen observation are still running. An extra late
browser capture after focus returned `Debugger unattached`; that capture path
remains unqualified.

Cold reopen still repeats full application admission and takes several minutes.
Moving its hash loop into C# did not improve the real measurement and was reverted.
Guest hibernation is unavailable in this firmware. OpenVMM snapshots require
file-backed RAM and qualification of the complete device graph on the same host.

The source-only `--inspect-openvmm-control` flag requires bounded original-VM
resume and sends only the native engine's read-only help command. It has compiled
but still needs a running-engine check; its diagnostic receipt grants no access.

Standalone Windows Desktop bundles the pinned OpenVMM payload when the native
build input is configured. Qualify the signed standalone build and original-VM
migration before transferring custody of an existing guest.

## Windows ownership split (2026-10-27)

Host sign-in selects its pinned, signature-verified private CLI dependency;
it does not register or launch the physical host's Codex desktop app. Desktop
inside the original VM owns native tools, compatibility and recovery. Host
reconnect verifies the original enrollment and complete admitted Desktop payload,
then reuses its Limited interactive launcher without checking Codex/plugin
versions or rerunning native-tool bootstrap. Initial legacy provisioning remains
separate from this reconnect path.

The changed reconnect program returned `resumed` on the original enrolled guest
with full file-hash admission and a clean SSH exit. Host/engine process births,
enrollment and settings were unchanged. This was a source-bound changed-action
check; installed 5.0.97 still contains the old coupled bootstrap and is not a
reconnect acceptance pass. Its actual current guest Codex registration was
rejected by the earlier package version gate before the native worker.

Tool readiness remains a separate explicit Desktop session-authority challenge;
neither `resumed` nor a migration's `prepared` receipt proves a successful tool.
The new Desktop-owned migration stays behind registry authorization and emits
versioned receipts with `toolVerification: not-performed`. Its payload delivery,
actual wrapper/browser/computer use, fresh-peer video/input and final Store
submission remain unverified. The existing signed-sandbox renderer/API source
adapter also still needs actual cold-load and owned reload acceptance.


### Windows Host and Desktop ownership

Host installs the admitted Desktop once and preserves the enrolled VM. Configured reconnect starts the original VM and reconnects transport without replaying the original Desktop inventory or checking Codex, plugins, or tool validation. Desktop owns current official guest Codex discovery, initial native setup and compatibility recovery. Tool readiness remains separate from product connection readiness and grants no tool authority.

The private transport executable is still admitted against the original baseline in the current implementation; separating that stable transport from Desktop updates remains an open migration, not a completed property. Store source-adapter admission also requires canonical non-reparse Git metadata; a checkout whose common Git directory traverses OneDrive can be rejected before any HMR is admitted.


### Original Store source adapter cold loading (2026-10-27)

Installed 5.0.99 rejected its first source document after Vite returned HTML 200.
A bounded capture reproduced four optimized dependency filenames beginning with
`@` (`@noble_*` and `@tanstack_*`) that the generated-input matcher excluded.
The generated-input matcher now permits `@` only under the same task-local Vite
deps directory; the existing closed path, file, owner, hash and epoch checks remain.
The fixed producer finishes the renderer entry warmup before announcing readiness
so its first admitted graph does not race optimized dependency generation.

Nested lease checks also amplified each asset's pre/post captures into up to 48
PowerShell owner queries without overlap. Source checks now keep explicit live
custody boundaries in the native producer instead of duplicating them inside the
checkout observer. Concurrent owner and enrollment reads share only the ongoing
native principal observation; no settled authority or TTL is introduced.

The installed-99 diagnostic lease reached `renderer-source-ready` after a temporary
source-only ESM adjustment, but the visible renderer stayed on its startup failure
screen. That is not HMR, reply or tool acceptance. The lease was stopped, its exact
producer exited, temporary source diagnostics were reverted, and the original
Host/engine occurrences stayed running. Require two visible renderer edits and a
revert without re-navigation or VM restart, then a fresh visible reply, before
claiming the development loop works. Backend generation reload remains separate.


### Store package acceptance: listed subscription entry

Microsoft rejected the production 5.0.99 upload before certification because its
subscription Application used `AppListEntry="none"` without a HeadlessAppBypass
waiver. The manifest now lists that entry normally; an ordinary parameterless
launch opens the same package's original Aglit application. Billing pipe actions
still require the exact activation selector and nonce, and both native executables
retain normal-user manifests. Package inspection requires the listed entry rather
than accepting a hidden/headless registration. Store acceptance and installed
subscription activation remain separate checks.

### Reconnect transport ownership (5.0.101 candidate)

Host reconnect and chat identity use the independently pinned
`windows-host-transport/node.exe` resource, copied once into the original guest's
private `host-transport-v1` directory. They no longer select Desktop's original
baseline or executable. Missing-only migration verifies the original enrollment,
private parent, executable bytes and native file custody; conflicting existing
bytes fail closed and are preserved. Desktop owns its installation and tools.
Reconnect no longer repeats guest power-policy preparation.

The finite SSH packet and UI header use one asynchronous inherited-pipe stream.
A read-only original-guest round trip completed and closed cleanly on October 28
at 00:21 UTC. The maximum small-packet invocation measured 8,106 bytes against
the existing 8,191-byte limit. This is transport diagnosis, not installed reconnect
acceptance. Configured reconnect failures now retain a private bounded stage and
closed native failure classification; no credentials or raw stderr are persisted.
Installed reconnect, renderer edit/edit/revert, visible reply and Store submission
remain separate release gates.

### Source checkout generated inputs

The original Store renderer uses the source checkout's shared types barrel.
Before starting its lease, run the existing generators in that checkout:

```
node scripts/sync/sync-api-types.js
node scripts/sync/sync-public-api-types.js
node scripts/sync/sync-runtime-api.js
```

The source request now rejects missing generated renderer inputs after native
checkout admission. In the installed 5.0.15936 diagnosis, the owned Vite server returned
HTTP 500 for the types barrel because `generated/runtime-api-types` was absent;
the missing file itself returned 200 after generation. A splash timeout alone
does not identify a module failure. Inspect bounded asset status/pending evidence
before restarting a source lease. The producer preserves configured Vite `fs`
fields while enforcing `strict: true`, and entry transforms propagate failures.

The bounded HTTP trace also confirmed font binaries returned 403 when the
installed adapter discarded configured dependency roots. Source mode reuses
exactly the ordinary roots with strict serving enabled. A separate
`remark-footnotes.js` 500 came from excluding `micromark-util-symbol` from
optimization, leaving imports of unexported private subpaths. Bundle it normally.
Neither failure is inferred from the splash timer.

The native producer runs from private custody, so PostCSS explicitly resolves
its Tailwind config and content paths resolve relative to that config. A 200
CSS module can otherwise omit utility classes. Include both CSS config files
in the admitted source snapshot; request success alone is not visible HMR proof.

### Measured Windows source admission cost

A bounded installed 15936 source run on the original Store owner measured 1,002
upstream Vite assets at median 0 ms/p95 2 ms, while renderer resource timing was
median 12.006 s/p95 12.877 s. The product appeared after 265.461 s. One fully
captured sequential asset probe took 8.721 s through the admitted native protocol
versus 9 ms upstream. The other two upstream requests completed, but their final
browser JSON was not captured. Do not infer their end-to-end timings.

During the 480-second observation the Host made 94 graph captures, read 2.45 GB
of logical process I/O, and had at least 437 observed PowerShell children,
including 87 source-checkout observations and zero profile-ACL children. These
are process counters and sampled births, not physical disk traffic or a RAM-leak
finding. The exact outside-Git evidence is `source-hotpath-measured-summary.json`
in the task's maintenance directory.

Owner and checkout readers now reuse fixed, bounded read-only PowerShell
implementations. Every request still queries current native identity or repeats
volume/ancestor/owner/DACL/HEAD admission; only implementation code and runspaces
persist. There is no settled authority-result cache. The checkout reader closes
with its source lease; the owner reader closes with normal Host shutdown. Graph
capture retains every byte/alias/epoch check and its deterministic digest while
reading at most eight files concurrently. A concurrent edit gets one fresh
capture; authority and alias failures do not retry.

Direct native diagnostics matched the original owner for five fresh reads
(473 ms cold, then 8–9 ms), and admitted five fresh checkout reads (716 ms cold,
then 20–39 ms). Wrong HEAD was rejected and both readers closed. These source
checks do not establish installed performance or the required two visible HMR
edits. Recheck those in the original installed Store owner after packaging.
