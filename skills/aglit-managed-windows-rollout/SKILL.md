---
name: aglit-managed-windows-rollout
description: Use when deploying, starting, inspecting, debugging, or validating Aglit managed Windows demo/canary devices, Hyper-V guests, Windows Anywhere Access, or Windows production desktop runtime.
---

# Aglit Managed Windows Rollout

Use this skill for Windows managed-device work. Employee Windows runtimes receive built release artifacts, never development source. Joe is explicitly assigned a separate native Windows build profile; keep its Pipeline source, caches and publisher credentials separate from employee runtimes.

## Hosts

- Current OpenAI Windows host over Tailscale: `ssh aglit@iris.<tailnet>.ts.net`.
- Current `iris` guest VM: `Aglit-Windows-VM`.
- Assigned Windows Demo Host and release runner (Allen, November 21, 2026): `allen@joe.<tailnet>.ts.net` from Agle. Use an isolated native build profile and preserve its existing employee runtime. `allens-windows.<tailnet>.ts.net` remains an existing trusted development host.
- Repo path on trusted Windows build machines: `%USERPROFILE%\\Projects\\aglit-ai`.
- Continuous sync from Mac to trusted build host: `pnpm run sync:windows` or `pnpm run sync:windows -- --rsync`.

## Safety

- Do not clone or sync source into employee runtime profiles. Joe may retain reviewed source only in its explicitly assigned isolated Pipeline build profile.
- Do not transfer raw secrets, credential stores, browser profiles, OAuth credentials, cookies, refresh tokens, or reusable auth material to company hosts/VMs.
- Configure only minimum runtime credentials and seeded managed-device identity material.
- Build Windows release artifacts only on the explicitly assigned trusted build host. Joe is the default Windows release runner; do not move or replace employee VMs or identities to provision it.

Pipeline standard archive Build requires a native Windows x64 runner. Standalone Windows
Desktop package commands default to the existing unsigned Windows policy;
no Windows signing identity is assumed. Frozen native input descriptors preserve
their explicit policy. Keep receipt hashes, privacy checks, native admission and
publication acceptance for build-only artifacts. An explicitly selected signed
build still requires its valid signer; never silently downgrade that request.

## Runtime Rules

- Launch Electron from the Windows interactive desktop session, not SSH session 0.
- Follow each device's registered `runtimeTarget`. Native host setup uses `pnpm run bootstrap:managed-windows -- --device-id <device-id> --wifi-profile <saved-profile-name>` and the existing Windows login account.
- Runtime private key path for the selected runtime user: `%APPDATA%\\Aglit AI\\app-rsa-key.pem`.
- If the app process exists but Anywhere Access reports `tunnel_unreachable`, inspect guest stderr/logs for packaged artifact or ACL issues before changing public routing.

Native Windows bootstrap has separate host preparation, runtime readiness, and Console acceptance stages. `host-prepared` and `staged` do not mean the employee is available. The native installer validates the reviewed team/employee signing-key roster and bundled workspace before stopping the old app, then configures the canonical `resources/workspaces/<slug>` metadata and assistant records. An imported pointer elsewhere can be overwritten by the managed workspace loader.

After launch, require the installer's named readiness checks: native SQLite/ConPTY, unchanged device key, adopted team/assistant, exact local device health, authenticated signed gateway preflight, public alias identity, and a current connected Chrome extension with user scripts. `gateway_registration_not_published` requires an explicitly authorized gateway release; KV enrollment or local health cannot substitute for the gateway's deployed registry. Do not generate a replacement identity or retry indefinitely. Rerun `%APPDATA%\Aglit AI\managed-bootstrap\verify-runtime.ps1` after resolving the listed blockers; this reads readiness without reinstalling or restarting. Even `runtime-ready` leaves authenticated Console team grouping and a real chat/tool acceptance unverified. Never report bootstrap complete solely from process, local HTTP health, or an enabled Anywhere Access flag.

## Power And Reachability

- Ensure Tailscale and `sshd` services start at boot and recover on failure.
- Keep host awake for remote work: sleep never, display never, hibernation disabled, Wi-Fi maximum performance.
- Verify the keep-awake scheduled task after reboot/login.
- If SSH suddenly times out, verify host Tailscale status before spending time on guest runtime code.

## Packaging Checks

Production Windows jobs belong to Joe's assigned native build profile. Retained
Iris and Eglit jobs keep their original physical host, guest, identity and execution
evidence; never replay or adopt those jobs as Joe work. Preserve each runtime
and claim only the new authorized job and reviewed source. Local build transport
is not authorization for deployment commands or OS permission resets.
Preserve a dirty or shallow authored checkout. Reuse the canonical Pipeline
frozen-source helper under the Pipeline directory; do not create a Git worktree
or change the authored branch. Use the installed Python and Node without
changing the employee's global environment.

Elevated SSH can create Administrators-owned files even inside a private
user-owned directory. Use the native private-file writer for package receipts
and native job logs/child/completion records; verify user ownership and the
protected user/SYSTEM ACL through the actual custody reader. Do not relax the
reader to admit an incorrect owner. Windows Desktop prepares its dependency
closure before packaging; nested library hooks reuse that source-root-bound
preparation. A nested pnpm install can replace an active workspace junction and
fail with Access denied. Preserve the failed attempt and verify its owned
processes closed before updating source and retrying.

- Before fresh prod packaging, delete stale compiled output under:
  - `packages/desktop-app/dist-electron/desktop-app/electron`
  - `packages/desktop-app/dist-electron/desktop-app/api`
  - `packages/desktop-app/api/dist`
- Rebuild Electron/API on Windows.
- If packaged prod behavior differs from TypeScript source, inspect packaged `app.asar` and `dist-electron` output before changing runtime code.
- Do not paper over packaged startup failures by creating ad hoc paths like `C:\\tmp`; remove the source write and rebuild cleanly.

An observed pnpm alias failure packaged a current Codex wrapper with an older
hoisted native platform package. Project actual pnpm descriptors (`from`,
`version`, `path`) through the existing patched collector, require the selected
manifest's exact identity, and verify official archive SRI plus whole-file hashes
for the staged and final ZIP vendor members. Keep mismatches fail closed; do not
manually overwrite vendor binaries, waive privacy checks or rebuild blindly.

### Native paired listener handoffs

Count the complete Windows command line before dispatch: one encoded native
program alone reached 32,784 characters, exceeding CreateProcess's 32,767 limit.
Use the existing protected CreateNew public-script transport, held hash admission,
native parser and absolute PowerShell file invocation; preserve JSON stdin and
the original deadline. Keep a failed pre-entry attempt distinct from an API claim.

Task Scheduler Stop can close its engine while leaving the exact Node child
alive. Require native birth, kernel closure and child-tree evidence for both;
OpenProcess can still open a retained process object whose exit time proves it
closed. Never replay Stop or declare the attempt untouched. An explicitly
authorized exact-orphan recovery must preserve the selector, ticket and evidence,
then use the normal stopped-original inspection before a new listener admission.

### Native memory exhaustion and orphaned SSH shells

Before retrying `native-exit` during packaging custody, correlate the job window
with Windows Resource-Exhaustion-Detector event 2004 and native commit headroom.
One original host had about 5,000 processes and exhausted its 137 GB commit limit;
the same four-directory custody probe passed after the failed build closed.
A preserved cohort contained 1,476 old PowerShell/cmd/conhost groups waiting for
stdin EOF, with their original SSH ancestors absent. Current inventory emitted a
different program: cadence or a familiar executable name did not prove ownership.

Recover only an explicitly authorized frozen cohort. Bind original host/SID,
exact command hashes, native births, token SID/logon ID, image and parent/child
sets; retain native process handles before closing only the matched orphan.
Exclude live SSH ancestors, changed/reused PIDs and unknown children. Use bounded
fresh command metadata plus immediate native process-tree checks, preserve each
intent/result, and observe shells/consoles exit naturally. Attribute the closed
groups' private bytes and recheck the original VM, broker and employee processes.
Do not infer reclamation from a tiny noisy global sample, kill by process name,
or change pagefile, endpoint protection or active employee work. A new build still
requires normal capacity admission and a genuine sealed artifact.

### NSIS packaging and failed host updates

Keep Windows packaging TEMP/TMP inside a fresh private job directory, but do not
claim this alone fixes a two-pass NSIS failure: a real normal build still failed
with private scratch. The pinned app-builder-lib patch gives the first-pass
uninstaller-builder a distinct job-private executable path and executes that
path; the final installer keeps its original OutFile. Preserve vendor uninstaller
signing, final signing and all options. PR1568 passed a controlled native proof
with unchanged compiled inputs, then normal build fb8fd5e7 sealed the installer
and closed all owned children. A private diagnostic output is never a release.

If packaging reports `spawn UNKNOWN`, correlate the exact intermediate hash/path
with native Code Integrity events before retrying. A real build was blocked by
`VerifiedAndReputableDesktop` on its unsigned uninstaller-builder. The pinned
vendor reader can extract that embedded uninstaller without executing the stub;
keep uninstaller/final signing and fail closed on parser failure. Reader success
does not establish publisher trust or native acceptance of the final installer.

A captured runner command can discard the actual installer error and retain only
`Runner command failed (1)`. Before retrying, inspect the original canonical job
receipts, exact staged installer/manifest/adapter hashes, installed entry source,
enrollment and owned process closure. Use the existing read-only verification
mode to classify guards; missing receipts do not authorize reinstalling. Preserve
failed outputs and backups. Record only fixed public error classifications, never
raw encoded commands, credentials or private descriptors.

Close a known failed GUI only after fresh original host/SID, task XML, PID birth,
executable and owned-child checks. A visible known error's ordinary OK action can
close that exact occurrence; prove closure and preserve the original VM, SDK and
scoped inspection broker. Never substitute a broad process kill, Hyper-V group
grant, Defender exclusion, quarantine restore or protection disable for diagnosis.

## Validation

For desktop-stream audio, follow [Windows audio routing](../../docs/agent-guidance/windows-desktop-stream-audio.md).
Verify the original VM exists before starting media probes; an old registration
or a healthy physical Host is not a live guest. Enumerate the Host's private
VirtualBox engine, not just the current user's default VM inventory. Keep
VirtualBox host audio input disabled when validating viewer microphone forwarding:
it captures the physical microphone and is not a WebRTC injection route. Require
synthetic-signal evidence at the viewer and the selected guest recording endpoint,
including mute, reconnect and device-switch cases; playback success alone is
insufficient. Preserve the shared stream owner's files and surface contract needs.

Windows desktop startup must use a Limited interactive token. Installation and restart scripts verify the registered task principal; do not restore Highest elevation to fix input because this can break capture. Runtime readiness is service readiness only. Complete bootstrap only after authenticated Console proof of advancing video, a harmless click with a visible result, typing into a disposable field, and video/input again after viewer reconnect, plus a real model response/read-only tool. Keep missing or failed acceptance checks open in the canonical task. Pointer movement and DataChannel acknowledgements do not prove clicks affect Windows; For elevated/security dialogs, a specific human authorization permits selecting the authorized OS choice through actual native control without repeat confirmation, including an explicitly authorized Windows Security firewall prompt. Verify the prompt, assigned device and visible result. Keep UAC and firewall protections enabled and enforce Aglit task/tool approval records; OS consent does not grant self-approval of those requests.

Keep the device's native display scaling during acceptance, especially Retina/Boot Camp displays at 200â€“250%. The bundled Windows input helper must advertise `coordinateSystem: physical` in its ready response; bootstrap native-component admission rejects older helpers. Verify harmless visible click results at separated screen locations, then typing and a click after reconnect. Never reduce display scaling to hide a coordinate bug. The helper's capability probe is a prerequisite, not a substitute for these live checks.

After deploy, use `aglit-remote-qa` against the stable scoped URL and verify chat, follow-up response, task launch, approval, desktop WebRTC, remote input, and terminal.

For rejected guest credentials, use [SSH deployment and cleanup](../aglit-deploy-device-identity/references/ssh-deployment-and-cleanup.md). Preserve the registered host SSH account, check existing enrolled guest recovery access, and pass canonical account and identity roots into frozen deployments before asking the user to repair access.

Before repeating a PowerShell Direct credential probe, inspect the registered VM's
heartbeat, integration services and current network address. `Running` with
`LostCommunication` across those services and no address does not prove a password
failure. Preserve active work and use existing enrolled recovery access. Native
runtime ACL qualification must also distinguish elevated Administrators ownership
from the runtime user's SID; use only disposable owned fixtures to check rejection,
handle-held rename denial and release, without weakening the live profile guard.

### Existing credential handoff preflight

On Windows PowerShell 5.1, assign the `ConvertFrom-Json` result before filtering a
registry array: `$registry = $text | ConvertFrom-Json`, then
`$deviceMatches = @($registry | Where-Object { $_.deviceId -ceq $DeviceId })`.
A real public scope diagnostic received the entire decoded array as one pipeline
object when filtering directly after `ConvertFrom-Json`; that failure did not
prove the registered device was absent.

Before opening a timed credential handoff, complete public-only preflight in the
actual receiving interactive session: original host/VM/user scope and a nonsecret
CurrentUser DPAPI roundtrip. Also prove private IPC admission for the intended
sender's actual token without sending a credential. Same-user SSH can carry the
NETWORK SID; matching usernames or SIDs alone do not establish pipe admission.
Use the reviewed native handoff design; do not bypass native controls or broaden
allowed principals to force admission.

A failed helper must report a bounded, fixed public phase and exit classification,
never raw secret-bearing payloads, exceptions or error logs. Retain and inspect
the original attempt, owned-process exit state and any protection record before
a corrected retry. Diagnose the failed mechanism and pass public-only preflight
before sending the allocated credential again; missing acknowledgement is not
permission to replay the handoff.

### Windows runtime paths beyond PowerShell's provider limit

A real signed-runtime prepare wrote its files but native tree verification
reported `Get-Item` `PathNotFound` on an existing 262-character JavaScript path.
That result did not establish a missing payload or an ACL violation. Preserve
the staged tree and inspect the exact failing relative path with the original
bundled Node filesystem and native handles. Runtime metadata, ACL and enumeration
checks must support extended Windows paths while retaining every owner/DACL,
reparse, canonical-path, link-count, handle and tree-bound guard. Do not change
machine long-path settings, shorten the signed hash directory, skip long files
or loosen policy to make the probe pass. Qualify the corrected native verifier
read-only against the original full staged tree, then normal prepare/promote.

### Windows signed runtime staging and the sealed Node executable

An original Windows JS-only runtime prepare linked its staged `node.exe` to the
sealed baseline. The native file stayed byte-identical but its link count became
two and its change time changed, so native admission correctly rejected it before
a candidate generation started. Do not relax the one-link/native identity guard
or rewrite the executable to make that failure pass. Preserve the failed staged
root and receipt; any removal of its exact alias needs the original owner's
verified closure and guarded disposition. Future Windows staging must use an
exclusive private copy, verify its complete bytes against the original installed
Node with fresh held identities, and leave the baseline's identity unchanged.
Compilation or a signed archive alone does not prove this: qualify normal
prepare/promote, unchanged baseline identity/link count, and one visible changed
action on the original VM after the stable staging owner is updated.

### Native packaging custody request bounds

The Windows native file-read request limit is 128 MiB, including the caller's declared maximum, even when the actual executable is smaller. A 256 MiB OAuth resource request rejected a verified 73,961,472-byte executable before packaging; use the Windows 128 MiB maximum for both input and copied executable admission while retaining the Mac limit. Prove admission against the preserved failed input without executing it; keep vendor hashes, native ownership/ACL checks and the custody limit unchanged.

### Windows private source preparation

For `native-detach-source: sharing-violation`, keep the canonical source-preparation lease and use the reviewed native helper; do not rewrite shared cache files or bypass the single-link gate. The staged replacement guard needs metadata access, not data-read access, while `ReplaceFile` opens it exclusively. Capture owner, group and DACL explicitly; after replacement compare owner/group, protection and exact ACL bytes while allowing only Windows' informational DACL-auto-inherited marker, then require unchanged bytes and a new single-link identity.

### Native guest SSH streams

Keep canonical `ProgramData` in the scrubbed native OpenSSH environment. Do not
assign a binary reader to PowerShell's automatic `$input` variable. On the
original Windows SSH guest, `Console.OpenStandardInput()` read the initial
buffered packet but stalled on later writes and EOF: wrap the inherited pipe in
an asynchronous `FileStream`, reuse that same stream across the fixed bootstrap
and admitted program, and flush each bounded chunk to the child asynchronously.
Preserve the child monitor and existing signed scope/SDK checks. The original
Node protocol then completed signed readiness, an authenticated HTTP 200 and
clean EOF closure in about two seconds; a new installed app still needs acceptance.

Record each probe's exact native PID and birth before waiting. Local SSH closure
alone does not prove guest Node/PowerShell closure; settle only the verified owned
occurrences before another probe. Check effective SSH policy with the canonical
user case, current source address and matched enrolled public-key options. Keep
existing `restrict`, forced recovery commands and `DisableForwarding` protections.

## Recovery checks

- Native public-asset receipt `failure.elapsedMs` includes discovery and live-pipe checks before the worker runner; a total above its outer timeout does not establish a late timer. A prior prepared receipt does not replace fresh validation on the next tool call: batch redundant read-only ACL checks before mutation/registration, retain full byte and native-owner proofs, and verify an actual native action rather than increasing every timeout or adding a TTL.

- Run Git fetch/rebase as the checkout owner in the existing interactive runtime session. PowerShell Direct under the provisioning account may reject that owner's SSH key ACLs; do not weaken key permissions. Preserve dirty work in a reviewed recovery commit before reconciling a stale branch, and verify ahead/behind counts after synchronization.
- If a follow-up is queued but no tools follow it, inspect the exact provider error and local signer health/preflight. A running desktop does not prove the model proxy is listening. Recover the existing signer task, preserve active streams, then resume the original authorized task and verify activity newer than the handoff.
- Windows PowerShell converts native stderr into ErrorRecord. With ErrorActionPreference Stop, even a Node warning can terminate a foreground signer. Generated signer launchers explicitly use Continue for the native process and propagate LASTEXITCODE. Verify this with a disposable native stderr probe; never kill the shared signer to test recovery.
- A successful browser action on a marketing page is not product QA. Verify the authenticated employee-scoped application route and resolved device. Treat absent local dev listeners and unauthenticated mailboxes as separate, concrete blockers.

- A healthy desktop API is insufficient when its signed model proxy is absent. The managed installer now recovers the existing runtime-user signer task only when no listener exists, and requires an authenticated gateway preflight before accepting recovery. After recovery, verify a new assistant response/tool in the original task; queued/starting badges are not progress. Never resume explicitly paused tasks as a health probe.

- Generation admission uses a bounded 15-second netstat probe: guest installs under load can exceed five seconds. Preserve fail-closed port ownership checks and include subprocess status/error in failures. If promotion fails, verify the serving commit independently; a healthy old alias is not a successful rollout.
- Launch reviewed host probe scripts with the installer's process-scoped `-ExecutionPolicy Bypass`; never change the host's persistent execution policy. Pass the protected install-config path and expected device ID so the probe checks the original VM/user binding before loading its existing credential. Iris's final verification failed under Restricted policy even after the new generation was serving; repair and rerun that verification against the exact serving source rather than retransferring or replacing a healthy bundle.
- Keep recovery-directory inheritance grants separate from explicit file grants. Repair existing protected config, helper and enrolled-key file ACLs for the existing installer owner and SYSTEM before reading or replacing them, then verify the scheduled service account can poll successfully. An administrator's foreground signed poll can succeed while the scheduled task fails on an empty helper/key ACL; inspect permissions and task exit status without logging key material or widening principals.

- Cold controller recovery gets a bounded five-minute readiness window. A rejected rollback must preserve the candidate startup task until exact ownership and idle checks pass; never disable the startup task before those checks. After a timeout, inspect actual controller identity, active generation, live health, and scheduled-task enablement. If the exact staged controller is healthy, recover promotion through the authenticated deployment API and verify its serving commit; do not mistake a recovered older runtime for the requested release.

- Cold staged Node/native-module startup has a bounded 60-second outer watchdog. A 20-second failure was reproduced during payload I/O while the identical staged ConPTY later passed spawn/output/exit in 8.6 seconds. Keep the actual success marker, clean exit, damaged-package rejection, and exact owned-process-tree cleanup; never accept an old healthy alias instead.

- Resolve packaged Codex through its exact platform package/vendor paths. Never recursively scan the installed node_modules tree during deployment: a real Eglit rollout stalled there before payload installation. Check the per-install `.progress.log` to distinguish this from extension reload failure, and stop only the owned superseded installer tree before retrying.

Classify missing verified success evidence as failure even when host PowerShell exits zero, then clean up the guest installer by its exact emitted ManagedStaging script path. Never reap other installers by broad command matching.

Keep managed app processes at normal scheduling priority. Raising the full Electron tree above normal can starve installer extraction and browser helpers while tasks are busy. Diagnose CPU scheduling before treating slow extraction as disk failure; preserve live tasks when normalizing an exact verified app process.

Before staging, the managed cleanup reaps only renderer processes inside immutable deployment bundles whose parent has exited or whose parent PID was reused. It rechecks executable path and creation time before stopping the exact PID, never a process tree. Live-parent renderers, API processes, providers, shells, and unrelated applications are preserved.

Progress logging is best effort. Use locally caught terminating write errors so a reader temporarily holding the log cannot emit a nonterminating PowerShell error into the host remoting stream and falsely fail a deployment. Verification must rely on the install result and live generation health.

A Chrome process alone does not prove its extension profile is open. Explicit extension setup may open the existing installed-extension profile once (deduplicated and rate limited), even when Chrome is showing a profile picker. Verify the live ID/version after setup and again after promotion; rollback can restore the previous extension bundle.

A fresh Chrome profile needs a visible **Load unpacked** installation of `%APPDATA%\Aglit AI\chrome-extension` in the existing profile. Enable **Allow User Scripts** on that Aglit extension's details page, then reload that extension. Verify the prepared ID/version, native-host connection, and `userScriptsSupported`, `userScriptsEnabled`, and `userScriptsConfigured` through `/system/chrome-extension-status`. Preserve other extensions and profiles. Preparing the bundle and native host does not install an absent extension.

Managed deployments from the repository root use `pnpm run deploy`. The command archives the requested committed source (default: checkout HEAD); its deployment scripts and support helpers come from that same revision. Record launcher HEAD separately. An older launcher must not overlay older scripts onto a newer release archive.

Standard full releases can keep the pure JavaScript `ws` package inside `app.asar`. Validate it with a bounded Node-mode module load using the verified candidate's Electron executable and its exact staged ASAR. Do not demand an unpacked copy or borrow one from an older generation. Keep unpacked checks for native SQLite, ConPTY, Sharp and cloudflared, and retain the separate legacy-layout checks. A packed-file stat alone does not prove module loading.

### Native Pipeline setup and Node runtime packaging

After the native build launcher signals exit, save its birth and exit code and
release its process/thread handles before requiring job accounting to reach zero.
Retain the job handle, kill-on-close containment and bounded empty-job check.
Retained process references can delay Windows job accounting even after the
process disappears from inventory; inventory alone never proves job closure.

MSVC's `vctip` can outlive compilation even with the scoped CI environment.
Profile ACL and Store billing builds use the source-bound finite compiler job:
save the real compiler exit code, close only that invocation's remaining helpers,
and verify its empty job before accepting the binary. The whole-package job
retains its independent empty-job gate. Compiler cleanup is not proof that
helpers exited naturally.

Qualify the actual original Limited interactive session before replacing its idle
Package CD registration. Preserve the original task XML, profile and failed outputs.
A large inline installer repeatedly timed out; the fixed authored PowerShell file
and bounded public setup data in its child-only environment created the genuine
Limited task and protected state. Keep native user/session, DACL and principal
checks. This data contains paths and the generated runner, never credentials.

Use the native Windows archive tool to extract only the pinned Node executable
when available, and invoke that executable directly for its version check. The
normal package attempt lasted 26 minutes, including slow full ZIP extraction,
then its five-second shell probe timed out. The corrected bundler passed in 28 seconds in the original
Limited session. Preserve the exact required version and final vendor/privacy
admission; allow a bounded 60-second cold Windows version probe. A fixture pass
is separate from a sealed public installer and employee runtime acceptance.
### Scheduled-task priority and private work records

The native Windows Package CD installer must use Task Scheduler priority 4
(Normal). Its default priority 7 launched the real Limited runner BelowNormal;
public Desktop packaging then failed the unchanged native queue admission.
Verify the actual child priority, original interactive SID and genuine heavy and
finite invocation records before retrying the saved build.

Windows ignores mkdir's POSIX mode. A real TEMP directory passed inherited Modify
access for sandbox principals into a new finite owner record, which native file
custody correctly rejected. Create only fresh invocation directories with their
final protected user/SYSTEM DACL at native creation, bind their original parent
and verify the resulting permissions. Preserve shared TEMP permissions and
existing paths. Bind both authored helper files in the finite wrapper's source
checks. The original Limited interactive fixture passed the complete unchanged
native queue guard after this correction; malformed requests and existing output
paths must still reject before adoption or overwrite. Packaging, publication and
actual employee runtime acceptance remain separate checks.

## Aglit docs

Before starting, skim [AGENTS.md](../../AGENTS.md) (map + hard rules) and the
[docs topic map](../../docs/README.md). Find this skill's topic in
[docs/INDEX.md](../../docs/INDEX.md) and check [memories](../../docs/agent-guidance/memories.md)
for known pitfalls. Add new durable findings to memories, not to AGENTS.md.
