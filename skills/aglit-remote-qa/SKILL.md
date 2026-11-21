---
name: aglit-remote-qa
description: Validate Aglit web and actual mobile app journeys, including login return continuity, streams, employee switching, tasks, recents, message replies, approvals, thumbnails, and saved audit evidence. Use for product QA and release acceptance; store screenshot creation uses its separate skill.
---

# Aglit Remote QA

Use this skill for user-facing E2E validation. Prefer the existing logged-in Chrome/browser-extension session for web checks and CUA against the actual mobile/device screen for mobile checks; terminal logs alone are not a pass.

For Pipeline installer/native-app regression workflows, follow [canary acceptance](references/pipeline-canary-acceptance.md). Miki and Joe remain installer canaries; physical mobile tests remain separate. A completed agent task is not an acceptance pass.

For mobile account-login or auth-restoration changes, run [login return continuity](references/mobile-startup-and-switching.md#account-login-return-continuity). An authenticated session alone is insufficient: compare the destination with the page recorded before login and reject an unsolicited provider-setup redirect.

For a focused mobile-browser MCP remote-control check, use [browser remote control](references/browser-remote-control.md). It covers an authorized emulator/simulator, actual pointer and keyboard input, and inspected remote effects without expanding into chat or release QA.

## Verification scope

For a requested full Web and Mobile QA sweep, use the [journey checklist](references/journey-checklist.md) and represent every row in the existing task's acceptance record. For a focused fix, run only affected journeys and label the rest Not verified; this skill does not make a full E2E sweep a default coding gate. A native-app pass, mobile-browser pass, and desktop-browser pass are separate results. A simulator cannot establish physical-device acceptance.

For shared-runtime, tool, or approval migrations, also use the [runtime and tool benchmark](references/journey-checklist.md#shared-runtime-and-tool-benchmark). Exercise actual chats and tool actions on Desktop, physical iPhone, remote web, and mobile remote access. An installed extension, open Chrome window, healthy bridge, accepted request, or pending approval is not successful tool execution. Preserve the existing UI; do not redesign it to make the benchmark pass.

Record Pass, Fail, Blocked, or Not verified per journey, with account, employee/device, native build/OS, hosted revision, timestamp, and original inspected evidence. Queue receipts, health responses, source checks, and start/stop indicators do not prove a user-visible journey. Recheck affected acceptance after source adoption; do not silently carry a previous build's pass forward.

## Physical phone discovery through a Mac VM

A Tart guest's empty USB, ADB, or CoreDevice inventory does not prove its assigned
iPhone is unavailable. Resolve the exact managed device's registered `iosDevices`
bridge and UDID first, then query that configured bridge from the guest using
`host-ios-device-client.js devices`. The host bridge owns USB pairing and phone
operations; the VM uses its explicit host-only endpoint. Verify an actual phone
screenshot and one scoped visible action before accepting access. Do not change
host assignments, probe unrelated bridges, or infer Android availability from an
iPhone result. Physical-host inspection still requires explicit user authorization.
Never print entire LaunchAgent environment values: device configuration JSON can
contain a passcode even when its environment key does not mention credentials.

## Missing developer tunnel recovery

A running tunneld process or HTTP 200 does not establish phone connectivity.
On October 29, the connected iPhone remained USB-visible with Developer Mode and
its developer image ready, while tunneld returned an empty device listing after
a disconnect. The host watchdog now checks its explicitly configured attached
phone and requests `/start-tunnel?udid=<exact-udid>&connection_type=usbmux` on the
existing loopback daemon when missing, with bounded requests and a cooldown.
Do not clear all tunnels or restart the shared daemon for one missing phone.
Verify the recovered entry and a fresh real screenshot/input action; a successful
start receipt alone is not phone control proof.

Native accessibility-ID taps and field fills must resolve in the native hierarchy.
Do not enumerate WebView contexts first: WebKit discovery can stall Appium and
block later screenshots even when WDA and the USB tunnel are healthy. Use an
explicit CSS selector for DOM targets. Validate native taps, text entry and a
fresh screenshot in the retained session after changing this routing.

For phone-hosting qualification, measure fresh uncached requests from an external
client in foreground, background, locked and resumed states. Identify any Mac/USB
relay explicitly. On October 29, the existing ARM64 evaluation app served its
bundled frontend publicly through a scoped Mac relay, stopped responding during
background checks at about 25 and 55 seconds, and returned HTTP 200 after resume.
That evaluation app does not qualify the Aglit continued-processing integration
or standalone on-phone public publishing. Keep those product checks separate.

Keep no-passcode unlock and its source verification on the retained native
Appium driver. A separate CLI/Python WDA session can invalidate the active Appium target.

## Inputs

- `QA_BASE_URL`: employee URL, for example `https://console.aglit.ai/chats?employeeId=<employeeId>`.
- `QA_EMAIL`: the explicitly assigned, configured account. Squad development uses `allen@aglit.ai`; preserve existing `allen@aglit.ai` sessions. Account assignment alone does not grant access to another task, device, workspace, or production surface.
- `QA_CODE`: optional email verification code.
- `QA_PROFILE`: deprecated. Do not create a separate browser profile for user-facing E2E.
- `QA_SCREENSHOT_DIR`: set to the owning task/session artifact directory. Standalone smoke scripts default to a unique directory under the OS temporary directory. Never store or commit captures in repository documentation or proof folders; retain original session assets and links instead.

## Method

1. Confirm target device is online, registered, and reachable through the stable device alias route.
2. Open `QA_BASE_URL/chats` in the existing logged-in Chrome/browser-extension session.
3. Confirm the assigned account has authorized access to the exact target. When the requester authorizes scoped participant access, use the supported chat/task participant action or visible sharing control on the owning device; preserve existing participants. A denied employee/task operation is not permission to edit session files, impersonate a manager, or broaden registry access.
4. Complete the observed login flow with `QA_EMAIL`. Retrieve email codes from its authenticated mailbox first; use configured credentials only on their matching login page. Never copy Gmail OAuth credentials, browser profiles, cookies, refresh tokens, keychains, or reusable user auth material to VMs. If target access cannot be granted through an authorized supported path, retain the denial evidence and report the exact blocker.
5. Capture screenshots after login, chat send, desktop stream, task launch, and terminal command.
6. Record compact results with per-journey status, inspected evidence links, measured timings where relevant, and exact blocked steps.

## Scoped participant access workflow

Use this workflow when the requester explicitly authorizes the assigned QA account to inspect an existing task or chat.

1. Identify the exact task and its persisted chat target through an authorized task read or the owning employee's recent-chat UI. Recent chats can reorder. Inspect the row's ticket attribute with read-only DOM inspection, then use a native CSS click on the observed ticket, such as `button[data-testid="recent-conversation-row"]:has(span[title="<observed-ticket>"])`; assert the opened title and ticket. Do not replay positional element IDs or timestamped labels after a reorder. If search returns no results despite the visible recent row, clear search and use that observed row; do not infer that the conversation is missing.
2. On the owning device, inspect the live `p1_chat add_participant` contract and use its canonical agent/session IDs and authorized email. Where the installed `p1_task add_participant` contract exists, use the canonical local task ID; it must resolve an existing local chat and enforce task ownership. Otherwise use the chat's visible participant control. Never fabricate a target or use filesystem edits to circumvent access denial.
3. Confirm the returned participant list preserves existing members, then sign in with the assigned configured account. For Google login, select the observed account, inspect consent, and complete the expected Continue flow; retrieve credentials only through the configured credential tool and enter them only on the matching Google password page.
4. Open the exact conversation and inspect its title/ticket, loaded timeline, and participant settings. Capture and inspect a fresh image of the visible access result. A loading shell, recent-chat listing, login success, or participant mutation response alone does not prove access to the conversation.
5. Record the canonical target and proof in the current task. Preserve the original account's access and unrelated browser sessions. If mutation or verification fails, report the observed denial or error; leave access and visual acceptance open. The participant UI can fail when its owning agent lacks the underlying chat tool; retain that error, never widen its tool allowlist or agent-wide email patterns to bypass the denial, and repair the authenticated sharing path before retrying.

## Required Checks

- Product shell renders without getting stuck on `Loading` or requiring obsolete workspace selection.
- Company logo, team name, agent descriptions, and device name are correct.
- Chat sends a unique user message as a user turn only.
- Assistant response appears in the same session.
- Test Speak from the new-chat screen separately from Start voice in an existing chat. Press the actual control on the installed app, verify microphone capture and recognition, and confirm the first spoken request creates one chat with a real reply. Silence/cancellation must create no chat. A working existing-chat native call does not cover the new-chat transcription transport; after encryption migrations, verify neither path requests reauthentication for already authenticated keys.
- For recent-chat or encryption fixes, use the affected account on the installed phone: open an observed chat from another employee, verify its exact ticket and real timeline, then cold-reopen and repeat. Inspect actual decoded thumbnails across those employees. Cover a migrated session with duplicate original/employee owner directories and an encrypted error response; verify owner disambiguation still makes a fresh authorized read and a denied read never reveals cached history. Record each failing employee separately; one loaded chat or one decoded thumbnail is insufficient acceptance.
- For Recent chats scrolling, cover a filtered first page shorter than the viewport: pagination must fill available space or exhaust history, then a real phone swipe must reveal older rows and trigger the next bounded page near the bottom. Inspect the older rows' decoded thumbnails too. Inject or reproduce a transient image failure and verify the secure image remains mounted long enough to recover; a parent error callback must not permanently discard the same asset URL before recovery finishes.
- Include a selected employee whose live provider remains on a draining generation after promotion. Its persisted thumbnail must read through the promoted runtime's authenticated device scope while the provider and approval wait remain on their original generation. Compare the exact asset response on both generations when a preview still fails after rollout; a ready active generation alone does not prove that the UI used it.
- Background and foreground the installed app without killing or reloading its WebView. Cover both a ready chat and a failed or suspended initial chat read. Native AppState transitions must recover the same failed target through a fresh authorized read, ignore late responses from before suspension, preserve ready-chat drafts, and never reveal a denied chat. Verify native visibility even when document.visibilityState remains visible; duplicate active bridge updates must not repeatedly retry. Deliver queued background/active bridge events in one React batch too; do not infer every transition from rendered visibility alone.
- Verify native document failure separately from a shared chat error: after a transient WebView load failure leaves readiness false, a real foreground must retry the same scoped document once. Duplicate active events must not loop, a later foreground must recover a previously offline replacement, a current live document must clear its stale native error, and document 401/403 must never trigger automatic retry around denial. Ignore iOS navigation cancellation (-999). A hosted UI deployment cannot deliver changes to these native handlers.
- Cover the outer authenticated workspace bootstrap separately from the chat loader: a stalled bootstrap or employee switch must resume a fresh scoped attempt, while healthy chats and login/2FA challenges remain untouched. For cache acceptance, simulate IndexedDB failure and verify bounded encrypted mobile history still restores using the original Keychain identity, requires a fresh authorized read, rejects another account/device or rotated identity, and cannot resurrect a denied chat. Record real pause/reopen timing separately; cache and recovery unit tests do not prove an intermittent physical loading delay is repaired.
- For persisted connection credentials, verify exact account/device/runtime isolation, nonextractable private keys, encrypted tokens, bounded expiry, and storage-failure fallback. A cached connection must still make a fresh protected read; a 401 may repair once without rereading stale disk credentials, and a 403 must remain terminal. Compare actual cold-launch timing after seeding the cache; removing a handshake does not prove native startup latency is fixed.
- For shared encrypted handshakes, start short and long scoped reads together. The short read must time out within its own budget without canceling the shared handshake; the longer read and next foreground retry must reuse that handshake and still perform fresh protected reads. Keep the shared handshake bounded, and preserve terminal 403 and one-time 401 repair. Verify the installed phone separately when upstream latency exceeds the short budget.
- Complete a handshake after both original eight-second route budgets and the twenty-second loading UI deadline. The single bounded timeout retry must still open the original chat after a fresh authorized read. Replace the account/device/route during that wait and verify the old result is discarded; a denied retry must never reveal cached history.
- Exercise overlapping runtime generations that already loaded the same credential record: rotate the token and E2E material on one, validate the new token on the other, and verify real encrypted traffic uses the replacement keys. Cover both email-bound and token-only validation, wrong-account denial, and persisted revocation after refresh. Merely importing a new session into an empty process does not cover stale records.
- For deployment readiness, cover a timed-out extension status read followed by exact live identity/version adoption within the existing deadline. Repeated timeouts must fail closed, and authentication errors must stop immediately. A healthy candidate or staged app does not prove promotion; verify the serving revision before checking the installed phone.
- Time the tap-to-history transition when switching employees on the installed phone, including a cold reopen. An eventual load after minutes fails the acceptance gate even if the backend read is fast. Compare the bounded history response latency with the client transition and verify fresh route authorization can complete independently of the mutable native employee bootstrap.
- Follow-up message produces another assistant response.
- Workspace primary assistant email/contact flow works when applicable.
- Task launch creates a real active session, not only an empty session directory.
- Tool approval can be approved and resumes execution.
- Desktop stream uses WebRTC, not stale frame fallback.
- At least one `video` element has `srcObject`, non-zero `videoWidth`/`videoHeight`, and advancing `currentTime`.
- Remote mouse movement and clicks affect the desktop.
- Desktop/app stream clicks must not disconnect WebRTC, remount the stream, or drop to frame fallback.
- Desktop/app stream action bar must be fixed on the right side and stack controls vertically downward; floating/draggable action bars are failures unless explicitly requested.
- Terminal accepts a simple command such as `pwd` or `date` and shows output.
- Web and mobile can view the same stream concurrently when validating concurrent viewers.

## Physical mobile devices

- Use the attached physical iPhone through its registered host bridge. Confirm `pnpm --filter @aglit-ai/desktop-app run iphone:status` reports the actual attached device and ready control before testing.
- Keep iOS Simulator shut down. Do not boot, create, or use a simulator as a fallback for phone connectivity or layout QA. If the physical device is unavailable, repair its bridge or report the hardware blocker.
- For routine iPhone HMR, use `pnpm --dir packages/mobile-app run dev:physical-ios`. Build/install on the physical device only when native changes require it.
- Capture and inspect screenshots from the physical device using the existing iPhone bridge controls; do not count browser emulation or simulator output as phone acceptance evidence.

- Inspect the current physical-device screen before input; preserve the signed-in account and existing drafts. Keep one phone owner. A bridge tunnel or camera permission does not prove control ready: use a real bounded capture/control check. Recover the failing transport layer without blindly replacing the session or replaying ambiguous input.
- Use the installed supported bridge/Appium contracts. Do not assume a video-stream port also hosts an Appium control API.
- If the requested platform, build, microphone/audio path, or device is unavailable, keep that acceptance row unverified and continue independent runnable checks.

- Validate cold launch, not only warm state.
- For credential/encryption migrations, App Review loading, or reopen speed, use the [mobile startup and switching regression](references/mobile-startup-and-switching.md). A reinstall that retains Keychain material does not establish fresh-install acceptance.
- Rebuild/reinstall the dev client after native auth, keychain, URL handling, or native module changes.
- Verify login asks only for required scopes.
- Verify authenticated APIs populate recents, agents, tasks, company logo, and device selector.
- Verify personal devices can be deleted only through the supported delete control.
- Verify shared and managed devices cannot be swipe-deleted.
- Verify stream controls do not overlap after resize/rotation.
- Verify stream action bars are fixed on the right side and stack vertically downward.
- Desktop streams on mobile-sized surfaces must open and remain landscape. Treat portrait presentation, cropped live video, or controls overlapping the stream as a failure.

## Failure Capture

- Keep continuous iPhone syslog collectors off by default. If an observed failure requires `idevicesyslog`, use one collector for the exact device, set a bounded duration, and terminate that exact owned process on timeout, interruption, and completion. Never detach it or leave it running after QA. Use the development runbook's orphan cleanup on the physical host for abandoned collectors; preserve active logging sessions.
- Record scoped URL, device ID, session ID, timestamp, and any legacy workspace field actually present. Do not introduce workspace selection as a prerequisite for current routes.
- Save a screenshot from the actual affected device, or a bounded compressed recording only when the installed recorder supports the limits below.
- Capture browser console and network status for `/api/users/me`, `/api/users/me/devices`, remote auth, chat send, WebRTC offer/answer, and terminal routes.
- Capture managed guest logs for startup, remote access, WebRTC host, and screen capture helper.
- For stream failures, record viewer offer, host answer, ICE state, decoded video dimensions, and input routing.
- For chat failures, inspect the target timeline for real user/assistant turns.

### Diagnostic captures

Prefer one screenshot or a small explicit screenshot-series count through the
registered phone bridge. Do not redirect `/stream.mjpeg` or another continuous
live video response into a file with `curl`, `wget`, `tee`, or a raw stream dump.
The legacy MJPEG fallback sends full PNG frames until its client disconnects;
short diagnostic captures can allocate gigabytes.

Use compressed recording only when the installed recorder contract actually
enforces both duration and output-byte limits and closes its exact owned client
on completion, timeout, cancellation, and interruption. Default to at most ten
seconds and 16 MiB, stopping at the first limit, unless the task explicitly needs
a reviewed larger budget. A time limit alone is insufficient. The existing
`host-ios-device-client.js stream` command returns live-view URLs; it is not a
bounded recorder. If no supported bounded recorder is installed, use screenshots
rather than guessing flags, installing an encoder, or saving the raw stream.

Write captures only into the owning task/session's disposable artifact output.
After a replacement capture completes and is verified usable, select the latest
needed capture for that exact device/task. Retire superseded owned recordings
through their supported exact-file cleanup after current selection and native
writer/reader checks. Preserve the newest capture, active or pending captures,
phone identity, session history JSON/DB, and small audit/receipt records. Never
recursively purge a session/profile directory or treat build trees, shared
compiler/CAS/Nx caches, or referenced delta bases as capture output.

Continuous native video and live UI viewing remain continuous. Apply recording
budgets and replacement retention to the recording client and its owned disk
outputs; do not cap or restart live UI streams to clean diagnostic files.

## Saved tool details and completion proof

- Open the exact reported execution in its original scoped conversation. Verify Request and Response show meaningful saved data, not only repeated tool labels/reasons. Cover timeline and todo-list entry points; test persisted legacy tool names through the shared history adapter without advertising legacy executable tools.
- Verify both todo completion and respond-to-user proof images visibly load on the correct device. Preserve device/workspace/agent/session scope through transfer, URLs, and caches. A successful HTTP response alone is insufficient: inspect the rendered image. Missing finished assets must fail definitively rather than return pending (202) forever.
- Distinguish data not loaded from data loaded but ignored by the renderer. Inspect the exact audit request/response via typed history APIs before changing presentation; do not fill blank previews with invented completion evidence.
- Report build, deployed asset, authenticated visual, and task-progress verification separately. Login-blocked visual checks remain Not verified even when unit tests and served asset hashes pass. Do not claim a checkout model configuration proves the model/reasoning effort used by a particular run; inspect that run's recorded provider settings.

## Employee handoff after a successful history read

For cross-employee loading regressions, record the requested device and owner separately from the selected employee metadata. Exercise a fresh authorized history receipt while metadata is absent or still points at the previous employee: the exact chat must render without another foreground read. A cached page may render only after fresh authorization; a receipt for another device must remain hidden. Confirm bootstrap preserves a recorded concrete chat owner instead of inserting the old employee or the new-chat root default.

Include one timed-out encryption handshake followed by a successful fresh read, and a repeated timeout. Automatic retries are bounded; permission denials never reveal history or trigger owner/task fallback. The unavailable page must offer a retry of the same original chat without creating a replacement. Check the installed app after a credential refresh as well as immediately after deploy; an earlier successful tap is insufficient.

The native lock driver reported a lock-state timeout on this iOS build; do not
count an acknowledged power-button command as verified screen-lock acceptance.

For native Recent Chats acceptance, require `historySource: codex` and native thread
IDs from the actual remote list/detail route. A passing loopback handler or Aglit
transcript-cache response does not prove the web console uses native history;
check for remote-router overrides. Exercise All employees with Anyone selected,
a native chat absent from Aglit's transcript cache, and cold reads long enough to
measure the client deadline. Forks must not inherit another thread's outbox,
approvals, tool audits or live events.

Native catalogue proof must include an exact known Codex desktop/CLI chat from
the original OS user's own Codex home, not only provider threads created inside
Aglit chat folders. A native marker and passing Aglit-home fixtures do not prove
that the device's Codex app history is included.

For employee-name consolidation, rename the admitted employee profile and verify
profile, Recent Chats, device registration and selector use that exact name,
including after restart. Session snapshots, generated personal aliases and
environment labels must not override it. A CLI “logged in” flag is not a model
pass: exercise a real first turn and same-native-thread follow-up with a saved
MCP tool result. Record a model-owner sign-in gate before inference as blocked.

Exercise the actual global Recent Chats request without an `employeeId` query. Each
authenticated device endpoint must resolve its installed primary employee from
backend configuration; a successful explicitly filtered SDK request does not
prove the browser's default all-employee path works.

## Aglit docs

Before starting, skim [AGENTS.md](../../AGENTS.md) (map + hard rules) and the
[docs topic map](../../docs/README.md). Find this skill's topic in
[docs/INDEX.md](../../docs/INDEX.md) and check [memories](../../docs/agent-guidance/memories.md)
for known pitfalls. Add new durable findings to memories, not to AGENTS.md.
