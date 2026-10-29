# Host source development lifecycle

Use the [shared entry](../../../docs/agent-guidance/native-development.md),
[Mac preparation](../../../docs/agent-guidance/native-mac-development.md) or
[Windows preparation](../../../docs/agent-guidance/native-windows-development.md).
Run the actual native Development Host on the original physical machine. Host
creates and enrolls a VM through normal setup, then retains that VM and its
private profile across source edits and reconnects. A second developer machine
uses its own admitted Host, profile and VM; it does not copy another employee's
enrollment, VM or credentials.

## Who owns an edit

| Change | Owner and normal action |
| --- | --- |
| Host setup renderer | Host source compiler reloads its existing renderer. |
| Host controller/preload | Source owner requests normal Host shutdown, joins it, then reopens the same signed app/profile. |
| Desktop renderer | Existing guest renderer HMR through the owned loopback transport. |
| Desktop API/tool JavaScript or schemas | Physical persistent compiler stages an immutable generation; original guest supervisor admits, activates and acknowledges readiness, then drains the previous generation. |
| Native helper, sealed loader or signed bundle metadata | Existing signed-resource workflow, followed by guarded inactive-shell migration and actual launch verification. |
| Guest tools and OS permission migrations | Desktop's admitted migration/helper update; preserve original grants, accounts and work. |

The guest Dev shell reuses the admitted original Desktop's native dependencies,
Node/runtime resources and account/profile. On Mac, immutable JavaScript uses
the Host's existing read-only bootstrap share. No per-edit native signing,
whole-app installation, dependency copy or VM recreation belongs in this loop.
A source snapshot or build receipt alone does not prove that the guest selected
that generation. Check its actual readiness acknowledgement and changed action.

## Shared cold preparation

The canonical shared entry prepares `@aglit-ai/host-setup-shared` with its
existing `build:native` target before starting local Public API. This produces
the native account and setup contracts that Public API imports; compiling only
Desktop or types leaves that cold-start dependency missing. The shared
prerequisite cache binds package inputs, compiler rules, dependency outputs and
required output identities. It rejects changes during generation/compilation.
Ordinary Desktop edits reuse unchanged prerequisites rather than rebuilding the
shared graph or requiring manual package commands.

## Stop, reconnect and migrate

A source session owns its transport and source-runtime handles. Close and join
those handles before releasing the original VM. For Desktop shutdown, stop
admitting new work, retain the existing provider/session idle guards, request
normal Electron shutdown and join the selected main process and its owned
children. Only then unregister its exact launchd job or replace the inactive
signed shell. Do not treat a supervisor PID exiting as proof that its selected
generation or native workers have closed.

Development supervisor cleanup attempts generation shutdown even when native
worker cleanup reports an error. An uncertain worker or surviving generation
prevents successful controller exit. The Host preserves the active/retired
bundle and original profile rather than publishing over a live executable.
No force-kill is part of this recovery contract.

The development supervisor sends normal SIGTERM to each retained generation's
Electron root first, allowing main to join its own capture, renderer and native
children. It retains the final 45-second process-closure confirmation. The
`aglit-development-root-signal-v1` record reports only the retained PID, fixed
`sent`/`failed` outcome and a closed native error-code projection. It is evidence
of signal delivery, not proof of child closure.

Failed service or worker-lease closure retains its custody and generation pin.
A retry joins the current close attempt and repeats only unfinished steps;
successful worker disposal is not repeated. Both synchronous descriptors and
asynchronous native Windows custody must finish before release is complete.
These fixes require a newly compiled and started guest supervisor; replacing
only a backend generation cannot repair an already-created old lease closure.

A registered launchd job can be inactive (`spawn scheduled`, `waiting`,
`not running` or `exited`) without a PID. That differs from an absent job. Mac
source reconciliation admits the exact private production plist and original
executable, proves that executable is absent, and normally unloads that dormant
production registration before stopping Dev. This prevents its KeepAlive policy
from racing source activation. Concurrent live production and Dev owners remain
a refusal; unknown labels, processes or launcher contents are preserved.

Reconnect resumes the same enrolled VM and source owner. Completed reconnect
does not rerun native guest tool bootstrap or recopy accounts. Initial native
setup can reboot the guest; its post-bootstrap continuation rejoins genuine
source readiness instead of registering the packaged production job beside Dev.
Public setup retains the normal packaged-app resume path.

The original VM's first address acquisition receives one fixed 180-second
startup deadline. Retries share that deadline instead of extending it. After
that VM has positively acquired its first address, normal address retries use
the existing 30-second budget. This distinguishes cold guest boot from a
connected VM's ordinary transport retry without changing enrollment.

For a source Host controller reload, quiesce its source receiver and release only
that Host's viewer. Retain setup, provider, session and foreign-viewer guards;
join normal Desktop shutdown, then observe the original native VM's positive
STOPPED event and child closure before reopening. RAM save/restore can retain
stale VirtIOFS handles. A listing of source filenames therefore does not prove
that those files can be opened. Never delete a RAM save to manufacture closure.

An ordinary guest OS boot can leave both private runtime LaunchAgents
unregistered. A verified existing signed Dev shell may reach its normal
owner/plist/resource/idle checks and registration without first requiring the
forward that it is about to establish. Running and first-install paths retain
their health checks; actual source readiness remains required after startup.

The signed source loader must resume observation when the controller vetoes
Quit. It acknowledges the rejected restart to its original launcher and consumes
that source revision without automatically retrying it. A newer edit or explicit
Quit can retry after work drains. Explicit stop requests remain stopped. This
loader fix needs a signed Host update; changing controller JavaScript alone
cannot repair a loader that already stopped observing. Inspect closed cleanup
phase diagnostics instead of treating a generic cleanup dialog as its cause.

Desktop keeps disconnected WebRTC peers for 60 seconds to allow ICE recovery.
Source cold-close waits up to 70 seconds only for that recognized viewer state;
active sessions, provider work and unknown ownership still veto immediately.
The launcher keeps its source transport and compiler available while normal
shutdown joins the guest. Its 45-second notice does not tear those owners down.

Released, stopped or ended provider receipts are durable history. Source shutdown
may observe that history as idle only after verifying the private original file,
session binding, unheld state and closure of both recorded processes and process
groups. It neither deletes receipts nor treats an absent PID alone as closure.
Unknown, live, changed or inconsistent records remain protected. Known shutdown
holds have specific human-readable messages and closed diagnostic reasons.

Signed shell migration requires an admitted old shell, verified incoming
signature/entry/native compatibility, idle original guest and confirmed process
closure. The known missing automation-purpose metadata can be migrated only
with the same sealed entry. Unknown metadata is not a migration candidate.
Preserve the original bundle and exact canonical launcher until the replacement
actually reaches readiness. Failure restores only that known inactive owner;
uncertain rollback preserves artifacts and reports the blocker.

### Inspecting idle state after complete runtime closure

With SQLite 3.54, opening the original WAL database read-only can fail with
`CANTOPEN` when its WAL/SHM sidecars are absent. Do not mark the original database
immutable, create sidecars, change database flags or bypass idle-state checks.
The closed-runtime reader is available only after all original app processes
have closed, the production LaunchAgent is unregistered, and the Dev job is
absent or exactly admitted and inactive with `KeepAlive=false`. The caller
rechecks that closure and original owner after inspection.

Only in that closed state, it copies at most 256 MiB from the original private
single-link database through a held no-follow descriptor into an exclusive
0600 file in an owned 0700 temporary directory. Source identity and sidecar
absence are checked before and after copying and querying. SQLite opens only
that private copy with `mode=ro&immutable=1`; the original database is untouched.
All copy handles and the temporary directory are joined and retired. Live or
uncertain runtime state retains the ordinary read-only path and its guards.

## Diagnosis and legacy orphan recovery

Record the physical machine, source revision, signed app/build, original Host
profile, VM/enrollment identity, source session/generation and failing phase.
Use bounded private Host/source-runtime logs and exact launchd/PID observations.
Read guest Data APFS free space separately from physical free space or image
size. Never purge a VM, delete a RAM save or remove an unknown runtime to clear a
source startup error.

An older supervisor may already have exited while leaving Electron under PPID1.
The new supervisor fix cannot retroactively acquire that process. Recovery is an
explicit original-host operation: prove the exact guest UID, native executable,
argv, private source admission and selected generation in original runtime
storage; establish no active provider/session work; then request that exact
main process's supported normal SIGTERM/app.quit path and observe full owned
container closure. Preserve and report uncertainty. A matching process name,
PPID1, open port or health response alone grants no recovery authority.

## Acceptance record

Qualify Mike's original development VM first: complete setup, supported pending
permissions and the affected native action, visible renderer HMR, API replacement,
ordinary quit/cold boot/reconnect, active-work veto and two-way audio PCM. Then
repeat local setup on Agle and the other devices with sufficient capacity. Only
after those local-development gates pass, install and qualify TestFlight on a
separate device kept free of local development. Do not use a package install to
skip an unresolved development lifecycle failure.

Keep evidence per original target and source revision. The following is the
October 28 investigation checkpoint, not a release qualification:

| Stage | Observed checkpoint | Remaining acceptance |
| --- | --- | --- |
| Local services and signed Host source entry | Mike local Public API/Vite/Console and signed Host113 source entry exercised. | Authenticated complete customer journey on the final revision. |
| Original VM and guest source | Host created/enrolled the original VM; signed source supervisor and selected Electron generation launched. | Complete setup, retained identity and reconnect after the lifecycle fixes. |
| Legacy orphan recovery | Exact original idle generation received normal SIGTERM and closed. | Exercise the fixed supervisor's own shutdown, child join, migration and rollback. |
| Fast iteration | Source compilation and controller/renderer reload paths exercised during diagnosis. | Measure renderer and API edit-to-result latency; prove active work survives or drains. |
| Native automation | Missing Dev automation-purpose/permission scope diagnosed and source fixes prepared. | Actual supported prompt handling followed by successful browser/computer actions. |
| Audio output and microphone proxy | Not qualified by this checkpoint. | Timed guest tone received by viewer, silence recovery, and mute/unmute changing guest recording through the installed input/output pair. |
| Other original devices and packages | Source implementation/compilation is partial evidence only. | Agle and Windows actual same-owner guest journeys; separate actual submitted TestFlight/customer package journey. |

Do not promote a passed compilation, signature, service health or device list
into inference, native tool, audio or package acceptance. Carry each unresolved
stage forward until its changed action has been observed on the actual app.

### Later October 28 checkpoint

Mike's original VM retained its enrollment and account while an ordinary guest
OS reboot restored visibility of all 533 files in the same shared source
generation (each size and SHA-256 verified). The selected Desktop runtime then
reported ready; guest requests to the forwarded Public API health endpoint and
Vite client both returned 200. These are transport and source-readability checks,
not proof of a changed renderer, inference, computer tools or two-way audio.

A Host controller restart that saves and restores guest RAM can still leave the
VirtIOFS source mount listing files that fail to open. Publishing the final
manifest last did not eliminate this observed failure. The normal guest reboot
is a diagnostic recovery on the same VM, not an implemented automatic lifecycle
fix. Keep this defect separate from ordinary renderer HMR and do not recreate a
VM or remove its RAM save as a workaround.

Desktop's admitted permission resolver handles narrowly recognized focused
screen/audio, local-network and System Events/Chrome automation dialogs. It
rechecks the original signed guest scope, exact dialog and closure. It does not
accept arbitrary permission or administrator dialogs. Microphone/camera,
notification, Accessibility settings, unknown or localized prompts still need a
supported handling path and action-level verification. Existing privileged
permission migrations and stored grants alone do not prove dialog handling.

### October 29 permission update checkpoint

Actual native screenshot requests succeeded while their consent metadata
reported an admission failure in the helper's `hw.model` utility invocation.
The candidate helper reads the same bounded kernel value directly and keeps
strict VM admission, with its matching admitted source hash. Its actual worker
context and pending-dialog closure still require verification. A successful
screenshot does not establish that the prompt resolver succeeded.

The first update attempt compiled in 5.3 seconds but the guest's free space was
below the 512 MiB reload floor, so the old helper remained installed. A normal
restart of the original idle guest recovered about 512 MiB of swap allocation
and cleared all 65 previously missing entries in the 533-file source manifest.
Owner identity was unchanged. These observations establish recovery and source
readability, not automatic permissions, HMR, audio or packaged acceptance.

### October 29 source and audio checkpoint

Visible forward and reverse Desktop renderer HMR passed on Mike without changing
the Host PID or guest boot. The fix makes the HTML preamble and component imports
use the same React Refresh runtime. A real native screenshot also succeeded;
the Desktop-owned consent watcher completed, with zero dialogs handled. Pending
permission handling remains an action-level acceptance gate.

Host 5.0.101 (115) passed native packaging and deep strict signature verification
with the sandbox audio-input entitlement enabled. Its audio-only media request
handler revalidates the original SDK frame and connection before and after the
normal microphone permission request. This corrects two identified blockers;
it does not prove microphone capture or BlackHole PCM. The build was later
installed on Mike and its actual native UI displayed the original guest stream;
normal shutdown recovery was still being verified.

Native thumbnail cards now consume bounded passive frames from the existing
decoded desktop stream, partitioned by the original native connection lifecycle.
They do not open another capture or peer. Actual image display and invalidation
still require qualification on the running source Host.

### October 29 lifecycle follow-up checkpoint

Host 115 is installed on Mike and its actual UI displayed the original guest
stream. Visible forward and reverse renderer HMR previously passed in one
unchanged guest boot. The closed-runtime private-snapshot reader also passed on
Mike after all original app processes had closed, with the original database
unchanged and no new WAL sidecar. These observations do not qualify the complete
updated cold-close/cold-start journey.

One legacy old Host controller required a forced quit only after normal guest
OS shutdown and confirmed app-process closure. That recovery is not acceptance
of the new normal shutdown path and is not part of the supported lifecycle.
Full new normal cold-close/reopen, end-to-end output and microphone audio, and
actual native thumbnail display/invalidation remain pending. Other-device and
TestFlight qualification remain downstream of Mike's local-development gates.

The next normal restart sent SIGTERM to the retained original Desktop PID, but
the process remained alive with its API listeners open. A bounded native sample
showed Electron's shutdown detector had processed the signal. Electron 43.4.1
installs native POSIX handlers after loading main.js; their direct Quit reaches
the supervised unsignaled-quit guard instead of the earlier Node callback.
Desktop now registers its POSIX callbacks after Electron is ready, preserving
the existing supervised cleanup policy. Fixed shutdown observations retain
diagnostic eligibility established at startup, so source revocation cannot hide
the last cleanup phase. Windows retains its existing registration timing.
Actual normal restart acceptance of this correction remains pending.

The native media-scope handler also replied null before sending its qualified
scope. Electron sends a synchronous IPC reply on assignment, so the handler now
computes its result and assigns returnValue exactly once. Its original frame,
connection, live-state and invalidation checks are unchanged.

Actual source-only capture observations on Mike then showed a display-media
request aborting and the source-ID fallback returning zero audio tracks, including
when speaker audio was requested. The request owner resolver used undocumented
WebFrameMain properties; Electron 43 exposes this lookup through
`webContents.fromFrame(request.frame)`. The corrected resolver uses that API and
still requires the exact held sender/frame, current owner and consent. Detached,
missing or destroyed owners fail closed. Live audio acceptance remains pending;
a connected video stream or RTP packets with zero audio energy is insufficient.

The development watcher now also rejects filesystem events outside its declared
roots. Renderer-only `src` events were observed triggering guest replacements
despite being outside those roots; ordinary renderer edits must use Vite HMR.
The exact filesystem alias that produced those events has not been established.
Actual HMR without a replacement still needs qualification with the updated
watcher loaded; syntax checks alone do not establish that behavior.
