# Managed Device Canary QA

## Active Product Quality Program (AGLI-35)

This PRD is the authoritative product record for the current Aglit Squad quality program. `docs/customer-fix-acceptance-audit.md` is supporting audit evidence only. Mike owns prioritization, integration review, and production acceptance. Employees update their owned sections with findings, changes, and scoped proof; Mike reviews the full document for consistent, customer-centered behavior.

### Priorities and owners

| Priority | Surface and product decision | Owner / task | Acceptance and evidence state |
| --- | --- | --- | --- |
| P0 | Production desktop stream control and employee/device A→B→A switching | Miki — AGLI-36, [task chat](/employees/9ebc83c5d85d7b0e/chats/8117c406-5fd1-41da-8af4-eab87802d21b) | Real `console.aglit.ai` click, double-click, printable typing, special keys, copy chord, visible harmless target result, fresh-controller check, matching persisted dispatch, and behavioral recording. Video and health alone do not pass. Clean candidate `c60d87ed46ae1189377e4e214f805f321c412fbd`; production proof remains open. |
| P0 | Physical iPhone and Android production streams | Agle — AGLI-38, [task chat](/employees/6274c588cc041450/chats/5d980194-ffd1-41d7-83bd-3ff5e702a3fe) | Independently inventory actual connected hardware. Each platform needs a distinct identity, advancing nonblank frames, switching, supported tap/swipe/text/key result, persisted evidence, and accurate limitations. Registered devices or screenshots alone do not pass. |
| P0 | Shared liquid-glass selector and one unified stream-thumbnail column | Eglit — AGLI-37, [task chat](/employees/ecc0ab8810cb1ebf/chats/07b7ab44-4f5c-4e32-ac36-2529e75132c2) | Actual authenticated responsive web/mobile UI must show MacBook, iPhone, Android, and other entries with readable open/closed and selected states, keyboard/focus operation, and connected switching without stale frames. Use the normal shared thumbnail renderer and preserve device/session ownership. Manager production inspection at 2026-09-11 22:45 Pacific confirmed a readable liquid-glass open state and selected Mike entry ([proof](/session-assets/aglit-mike-agent/8e2f42db-4020-4310-a6a8-559e02c7dcdb/browsers/ext-8e2f42db-4020-4310-a6a8-559e02c7dcdb/screenshots/view-1789191902818.png)); complete device coverage, keyboard/focus, mobile layout, and live switching remain open. |
| P1 | Chat page and collaboration behavior | Mike QA and disjoint employee findings | Test header-only, mini-with-content, expanded, X/receipts, original requester, cards/initials, blank sessions, global recents, no timeline interleaving, delegated create/continue previews, and stable deep links on `console.aglit.app` and `console.aglit.ai`. Each finding records route/build, steps, expected/actual, severity, scoped proof, proposed fix, and owner. |
| P1 | Tasks page usability | Milly QA with qualified Demo employees | Test task creation/continuation cards, human-readable updates, owner and stable ticket/link presentation, model and complexity defaults, permission UX, responsive layout, blank/loading/error states, and cross-surface consistency. |
| P1 | Settings and agent configuration, including Security | Milly QA with qualified Demo employees | Improve clarity, hierarchy, readability, and permission explanations while preserving consolidated deny-by-default authorization. Appearance work must never remove or weaken security protections. Verify responsive web/mobile behavior and keyboard/focus operation. |
| P1 | Report and artifact navigation | Mike integration | Fullscreen and artifact links must remain in the SPA with unchanged `performance.timeOrigin`, preserve the selected device/workspace/chat, and never route to a generic chat. Existing failing evidence: `/tmp/milly-reconciliation-link-e2e.json`. |
| P1 | Wait tool UX | Existing shared-UI owner | Keep the previous tool preview visible during a wait; render one live `Wait (Ns)` label inside the existing Wait pill; remove the separate black countdown overlay; preserve completion and interruption behavior. |
| P2 | Demo task ticket prefix | Existing canonical backend task owner | Demo workspace/team tasks use `DEMO`; Aglit Squad keeps `AGLI`. Preserve stable task IDs and links and verify Milly/Brian labels across runtime and public surfaces. |

### Recovered customer acceptance backlog

Use `docs/customer-fix-acceptance-audit.md` as the detailed evidence source. Split these into bounded verification tasks only when capacity is available, dedupe them against active work, and do not restore superseded timeline-consolidation, cleanup/reviewer-agent, fast-mode, or per-tool device-routing approaches.

- Chat continuity: stable open-chat order across updates, refresh, and device switching; restored composer examples; new-chat SPA behavior; full reply cards; copy and thought dialogs; and ten-chat latency.
- Shared navigation: hide a singleton device selector; group devices by team with readable role typography; preserve session-resource focusing; and support whole-screen system-dialog input.
- Tool and artifact presentation: single-column diff headers with horizontal scrolling; no raw JSON previews; exactly one request-or-response preview; completion-artifact thumbnails; genuine terminal handoff lifecycle and title controls.
- Stream quality: narrow consistent thumbnails, automatic Chrome-extension refresh, bounded CPU/memory/disk/session growth, and measurable pointer speed and latency.
- Task and engineering readiness: task date filters, manager task-ID namespace, employee/reporting-tree filters, checkout and credential readiness with Demo isolation, and safe old-generation cleanup that preserves native sessions.
- Background task execution: `p1_task.run` must preserve and visibly render the original requester message in the persisted task chat; background launch or provider handoff must never hide, replace, or omit that user turn.

### Canonical task acceptance map

| Ticket | Canonical scope | Acceptance state |
| --- | --- | --- |
| AGLI-29 | Employee stream switching and first-frame recovery | Paused to conserve quota. Production Miki video is healthy; the local console.aglit.app resolver/registration mismatch and real A→B→A proof remain open. Root restored the managed browser extension, but terminal execution and authenticated product readiness still require verification before resume. |
| AGLI-36 | Production desktop input | Open. Local return-input proof passed after source fixes, but those fixes are not deployed; full production click, double-click, printable/special-key/copy-chord proof with persisted dispatch is still required. |
| AGLI-37 | Shared liquid-glass device selector | Paused; responsive keyboard/focus and complete device coverage remain unaccepted. |
| AGLI-38 | Physical iPhone and Android streams/input | Paused; both real installed-device gates remain open. |
| AGLI-43 | Android/native mobile viewer | Paused; Windows source investigation found no Android SDK/ADB/emulator and did not prove an installed-app defect or fix. |
| AGLI-39 | SPA fullscreen/navigation | Draft; route continuity and report-link behavior remain open. |
| AGLI-40 | Unified stream thumbnails | Draft; complete live-source coverage remains open. |
| AGLI-47 | Allen-only account provisioning and cleanup | Open. Four local Squad provisioning records are email-only and installed old managed-password files were removed on Mike/Miki; cloud secret updates remain blocked on Keychain access, and browser-saved password lookup remains unverified. Existing OAuth sessions must be preserved. |
| AGLI-32 | Chat colors, roles and initials | Paused/draft; exactly two colors and correct requester/manager/employee presentation remain unaccepted across web/mobile and older chats. |
| AGLI-34 | Per-participant viewed state and close receipt | Paused; cross-participant persistence and every close path remain open. |
| AGLI-30 | Session/deployment continuity | Open; production and managed-fleet continuity remain unproven. |
| AGLI-44 | Canonical delegated-task updates | Paused. Source commit `6b34a8ef3` is integrated, but the real signed manager→employee persistence gate remains open because production and isolated development records cannot be mixed. |
| AGLI-51 | Manager update/continue receipts | Paused. Eglit source `ca6d322e8` is integrated in `a29937d71`; backend-owned action labels, meaningful metadata-only content, and authenticated existing-task UI proof remain open. |
| AGLI-35 child draft | Account, Settings and Security-dialog QA — task `1ec2d3d7-3af0-4e62-b894-631768690b93` | Draft; real authenticated responsive dialog behavior and security-safe presentation are untested. |
| AGLI-35 child draft | Global blank/recent-chat recovery — task `d7cea24d-7b01-4832-b056-29857ffa2afb` | Draft; refresh/reconnect, ordering, human task IDs and no-duplicate-session acceptance are untested. |
| AGLI-35 child draft | Navigation and focus — task `815e7914-faf0-44ed-9c30-aa378f46e2b1` | Draft; cross-surface focus ownership and navigation behavior remain untested beyond AGLI-39's narrower SPA scope. |

Mobile-app stream acceptance is already mapped to AGLI-38 (physical iPhone/Android) and AGLI-43 (native Android/source viewer); no duplicate task was created.

### Release decision

Implementation checks and local authenticated UI evidence precede deployment. Agle is the sole deployment owner. Any production promotion must preserve active chats, sessions, input/capture publishers, signers, tunnels, and the current serving generation. Legacy installers that require interruption are out of scope without a maintenance exception. Mike independently repeats each applicable production journey before marking its acceptance gate complete.

### Active QA findings

- **P0 — delegated follow-up delivery and task status disagree.** At 2026-09-11 22:49 Pacific, explicit messages to Miki and Eglit's exact employee agent/session IDs appeared as completed conversation summaries with zero messages and zero tool executions, while task records could still say active/running. Expected: a self-contained manager follow-up resumes the original employee session and the task state reflects actual provider execution. Actual: queued follow-ups can finish without native work and stale task state can overstate the live count. Owner: task/chat runtime. Acceptance: the exact existing employee session receives the message, performs a native tool action, exposes progress, and active counts agree across task and chat/provider surfaces.
- **P0 — production desktop input is presently owned by another controller.** Manager proof at 2026-09-11 22:45 Pacific shows advancing desktop video and a visible controller banner with a `Take control` action ([proof](/session-assets/aglit-mike-agent/8e2f42db-4020-4310-a6a8-559e02c7dcdb/browsers/ext-8e2f42db-4020-4310-a6a8-559e02c7dcdb/screenshots/view-1789191902818.png)). Expected: input validation runs only after a fresh lease check on an owned harmless target. Actual: another controller owns the stream, so manager input was correctly withheld. Owner: Miki for control repair; Mike for the final production journey after a safe handoff.
- **Selector open/close passes on production desktop web; coverage remains incomplete.** A real background-targeted click closed the liquid-glass selector without changing the scoped chat route. The selected Mike label remains readable in the closed trigger ([proof](/session-assets/aglit-mike-agent/8e2f42db-4020-4310-a6a8-559e02c7dcdb/browsers/ext-8e2f42db-4020-4310-a6a8-559e02c7dcdb/screenshots/view-1789192556098.png)); the preceding inspected image proves its open state. Keyboard/focus, responsive mobile, multiple device entries, and connected A→B→A switching are still required.
- **Production device switching passes for Mike → Eglit → Mike.** The authenticated user-global device API returned HTTP 200 with seven eligible computer identities. A real selector click changed the scoped route from Mike's Mac to Eglit's Windows device and rendered a visibly distinct Windows frame ([proof](/session-assets/aglit-mike-agent/8e2f42db-4020-4310-a6a8-559e02c7dcdb/browsers/ext-8e2f42db-4020-4310-a6a8-559e02c7dcdb/screenshots/view-1789192981724.png)); selecting Mike restored the original Mac route and frame ([proof](/session-assets/aglit-mike-agent/8e2f42db-4020-4310-a6a8-559e02c7dcdb/browsers/ext-8e2f42db-4020-4310-a6a8-559e02c7dcdb/screenshots/view-1789193065740.png)). No stale cross-device frame was observed. Keyboard/focus and responsive mobile interaction remain open.
- **P0 — both registered mobile production identities are offline or unreachable.** The authenticated stable routes for `device-agle-android` and `device-agle-iphone` each resolved to their distinct identity but showed “The selected desktop device is offline or unreachable right now.” Android proof: [image](/session-assets/aglit-mike-agent/8e2f42db-4020-4310-a6a8-559e02c7dcdb/browsers/ext-8e2f42db-4020-4310-a6a8-559e02c7dcdb/screenshots/view-1789193257292.png). iPhone proof after a bounded readiness wait: [image](/session-assets/aglit-mike-agent/8e2f42db-4020-4310-a6a8-559e02c7dcdb/browsers/ext-8e2f42db-4020-4310-a6a8-559e02c7dcdb/screenshots/view-1789193342122.png). Registration therefore does not satisfy readiness. Physical connection/publisher recovery is required before advancing-frame and supported-input validation can run.
- **P0 — desktop viewer became persistently blank after mobile-route checks.** After returning to the same stable Mike production route, the stream stage remained dark through the required 60-second recovery window and a same-tab reload; the existing task chats remained mounted in loading states ([proof](/session-assets/aglit-mike-agent/8e2f42db-4020-4310-a6a8-559e02c7dcdb/browsers/ext-8e2f42db-4020-4310-a6a8-559e02c7dcdb/screenshots/view-1789193805231.png)). No service, publisher, tunnel, signer, or session was restarted. Expected: switching away and back restores the selected device's advancing frame without remounting unrelated chats. Owner: Miki for viewer handoff/callback diagnosis; Agle for any safe production publisher recovery.

Use this runbook for every demo/canary managed device before a release is considered healthy. It is the single source of truth for remote-access launch QA across the primary web and mobile product surfaces and the managed desktop bridge/runtime.

## Goal

Keep the primary web and mobile product experiences production-ready and behaviorally consistent where their form factors overlap. Treat the desktop app as the bridge to local and managed-device capabilities—not as an independent product UI that must maintain feature parity. The release canary must run against production web and the production mobile app path, with desktop validation focused on the native bridge/runtime capabilities those surfaces depend on.

## Product Invariants

- Public remote-access routes use the stable scoped device/workspace alias shape. Testers should select or resolve the current Demo device at run time instead of hardcoding volatile device identifiers in this PRD.
- Remote-access API calls go through `/remote-access/api/*` for device-scoped data and actions.
- User-global data stays on the public API surface, for example `/api/users/me/devices`; do not proxy it through remote access.
- Generated typed runtime/public clients are preferred over hand-built frontend URLs.
- Do not surface `agentId` in scoped web URLs. Agent identity must travel through explicit API/tool parameters and typed route/runtime inputs.
- Before auth, explicit scoped `/devices/:deviceId/workspaces/:workspaceId/*` page requests must return 401/403 before static HTML is mounted. Public unscoped or vanity login bootstraps must not expose device/workspace identifiers, agent IDs, runtime access globals, device lists, or debug bootstrap globals.
- Before auth, the only allowed vanity metadata is company logo/icon URL, brand colors, and allowed email hint/patterns.
- After auth, the runtime API hook resolves agent/workspace/device context. Chat pages should not infer provider or domain metadata in the frontend.
- Sev 0: the authenticated device selector must show every eligible Demo managed device for the signed-in user and selected workspace, including Demo Mac, Demo Windows, and Demo Linux when those devices are registered and online. A scoped URL opened on one Demo device must not narrow the selector to only that device.
- Browser/web chat views keep the normal chat shell and sidebar for new chats, existing chats, task progress, tool approvals, and stream side panels.
- Every user message receives immediate native assistant commentary before longer tool work. Use native final answers for completion and the original Codex realtime harness for Voice; never invoke separate speech/response tools. Measure acknowledgement latency separately from full task completion.
- Assistant final responses should be as multimodal as the task output allows. If the task produces images, audio, video, 3D models, documents, sheets, slides, charts, or live UI proof, the final response should include the best inline preview plus the underlying artifact or stable link. Do not make users infer success from text-only summaries when richer proof exists.
- Attach inspected evidence appropriate to the result. Images support visual claims and recordings support sequence claims; ordinary replies do not require an unrelated screenshot or a separate response tool. The agent may select a normalized bounding box; the backend validates the execution/asset relationship, rejects effectively black evidence, creates an immutable crop when requested, and reuses that canonical proof in the chat/task record, Tasks UI, desktop/mobile notification, and email relay. A newer ambient desktop, browser, or app stream frame must not replace finalized proof.
- Terminal-only outcomes use actual command output and, when a visual artifact helps, a readable terminal snapshot from an available tool. CPU, deployment, and similar work must not borrow an unrelated desktop screenshot merely to satisfy visual proof.
- Email assistant responses must preserve the same multimodal contract within email-client limits. Images should render inline when safe and available. Audio, video, and 3D model deliverables should include an inline visual preview or thumbnail plus a playable/viewable link and/or attachment; do not assume email clients can play audio/video or render GLB/STL/USDZ inline. Email replies must still include stable artifact identifiers so the chat UI and email thread reference the same deliverable.
- Authenticated users must be able to open the scoped new-chat shell even when the selected remote desktop tunnel is down or restarting. In that state, public API fallback may return workspace-bootstrap agents/resources and mark the tunnel retryable; the UI must not freeze or block the new-chat page on secure remote-session bootstrap.
- Mobile embedded desktop and terminal routes are full-screen surfaces with no sidebar. Native mobile must supply auth/session material through the mobile bridge before streams open.
- Cookie-backed mobile public auth must include a real `Cookie: aglit_session_id=...` header plus CSRF when calling public APIs from React Native. `x-aglit-public-chat-session` alone is not enough for every public API route.
- Dedicated desktop and terminal stream pages are stream-first surfaces, not alternate new-chat pages. Opening the desktop surface must show the desktop stream immediately when the device is online; opening the terminal surface must show an interactive PTY immediately when available. These pages may expose a chat action, but pressing chat must reveal the same remote chat session component in a split/toggle layout without nesting a new-chat shell, showing task rails, creating marker sessions, or replacing the active stream with an unrelated session.
- Desktop and terminal stream chat transitions must preserve the active stream instance whenever possible. Opening, closing, or resizing the chat side panel must not intentionally restart WebRTC, blank the stream, lose the terminal PTY buffer, hide terminal session controls, or disconnect input channels. If a reconnect is unavoidable, the UI must retain the last decoded frame or terminal buffer until live media/PTY output resumes and must expose debuggable reconnect evidence.
- Messages sent from a chat opened by the desktop or terminal stream action must post into the same selected remote chat/task session, render the user turn immediately, stream assistant progress, and receive the final response in that same session. Recent-chat selection may update when that chat session is actually opened, but changing between dedicated desktop/terminal surfaces must not clear or repopulate recent chats except when the selected remote device changes.
- Desktop and app stream controls must be fixed and predictable on small screens. The action bar must be fixed on the right side of the stream and stack actions vertically downward. Do not ship a floating or draggable action dock unless the product explicitly asks for it; when a release explicitly includes draggable controls, the drag handle must stay bounded inside the stream surface and must not steal clicks, typing, scroll, or drag gestures meant for the remote app.
- Native WebRTC live streams are required for browser, individual app, desktop, and terminal live surfaces. Do not silently downgrade any live stream to canvas/frame-backed WebRTC, screenshot playback, or stale-frame fallback. If native WebRTC cannot attach, decode, or accept input, the live surface must fail visibly with debuggable offer/answer/ICE/capture evidence instead of masking the failure with fallback frames.
- Media readiness and input readiness are independent release gates. Advancing WebRTC video must never imply that click, keyboard, scroll, or drag input is healthy. The viewer must expose whether the reliable and volatile input DataChannels are open and must preserve the authenticated HTTP input route for reliable boundaries whenever the direct reliable channel is unavailable. A stream may remain visible during input recovery, but the UI and diagnostics must not silently report it as fully interactive.
- Persistent visual session/audit frames must be action-bound. Store before/after frames only around explicit `p1_codex_computer` and `p1_codex_browser` actions, and do not run background, periodic, or continuous desktop/browser screenshot capture for live-stream thumbnails. Live thumbnails may retain the last decoded WebRTC video frame in the frontend for continuity, but that retained frame must not trigger new desktop capture work or replace native WebRTC as the active live path.
- Managed browser/OAuth flows must use a real installed Chrome/Chromium browser profile. Playwright-managed Chromium, bundled test browsers, and Linux snap placeholder launchers are not acceptable for managed-device setup, OAuth, or browser tool execution.
- Email-triggered assistant polling must be shared per registered OAuth Gmail mailbox, not per alias/task. A single desktop instance may have multiple Gmail OAuth accounts registered; the relay must poll each eligible mailbox once per scheduler window, then route messages locally by recipient alias, thread/session mapping, access policy, and task trigger. Alias-specific Gmail queries are not the primary reliability path because they multiply latency, hide cross-alias delivery issues, and do not scale to multiple Gmail accounts in one instance.
- Employee and manager inference uses the authenticated Aglit public model proxy. `providerRouter: "aglit"` and `providerTransport: "public-model-proxy"` in session-config are the intended lock, not proof. A live Grok or Codex process that talks to grok.com, api.x.ai, or personal ChatGPT OAuth is a Fail. Proof is session `models_base_url` / `model_provider=aglit`, process `AGLIT_PUBLIC_API_ACCESS_TOKEN` (report presence only), session-isolated `GROK_HOME`/`HOME`, sockets to the public proxy rather than grok.com (`104.18.28.234` / `104.18.29.234`), and `hasModelProxyEnv: true` in that session’s routing log. Missing public API token is a routing failure, not permission to log into grok.com on the employee laptop. Mike Grok OAuth (`/Users/aglit/grok-shiki` and `/Users/aglit/.grok`) is a different file from employee session `.grok-home`; if a Mike home JWT is expired, copy Dev-Box `~/.grok/auth.json` only when it is a newer `auth.x.ai` credential, backup the expired file, and never overwrite a fresher home. Full contract: `docs/model-proxy-inference-routing.md`.

## Dedicated Stream Surface Requirements

Desktop and terminal routes are dedicated stream surfaces. They must start stream-first in a full-view layout, without rendering the new-chat page, task rails, unrelated sessions, route marker sessions, or viewport rotation gates. The stream owner stays mounted while the user opens or closes chat; opening chat may reveal a side panel, but it must not remount the WebRTC video or PTY session, restart capture, flash a black reconnect screen, or replace the stream with a fallback frame path.

The Chat action on a dedicated desktop or terminal stream opens a real chat session using the same `ChatDialog` session lifecycle, input, event subscription, approval, and message rendering code as the normal remote chat page. Sending from that chat must create the user turn in the selected chat session, receive assistant progress/final output, and update recent-chat selection only after chat is opened. The embedded chat panel must not expose its own desktop or terminal launch buttons when the parent route already owns the dedicated stream surface, because that creates nested stream views and split-layout forks.

Desktop stream capabilities must include native WebRTC video with live input for click, type, scroll, and drag; preserved last decoded visual continuity during reconnect; no stale-frame masking of failed live WebRTC; fixed predictable controls; and support for protected macOS permission-dialog activation through remote input. Terminal stream capabilities must include a persistent PTY session, keyboard input, visible output, focus retention, horizontal overflow handling for wide terminal content/session headers, and the ability to switch between active PTY instances without losing the current chat context.

## Targets

- Demo Mac managed device through the stable Anywhere Access device alias URL.
- Demo Windows managed device through the stable Anywhere Access device alias URL.
- Demo Linux managed device through the stable Anywhere Access device alias URL when available.
- Web browser coverage for every managed device.
- Mobile app or simulator cold-start coverage for every managed device. Do not count a warm simulator/browser state as an E2E pass.

## Entry Paths

Production is the required target for both web and mobile canary runs.

### Web

1. Open the stable scoped workspace route for the current Demo device and `Aglit` workspace, resolved from the managed-device registry or product UI at run time.
2. Sign in with the normal web login flow when needed.
3. Open the device selector from the scoped route and verify Demo Mac, Demo Windows, and Demo Linux are listed when those devices are eligible for the signed-in account and workspace. If any expected Demo OS is missing while another Demo OS is visible, stop and record a Sev 0 failure before continuing.
4. Select the `Aglit` workspace from the web workspace UI. Do not launch tasks from a hand-built URL, raw tunnel hostname, or internal quick-tunnel address.
5. Verify the page shows the expected device, workspace name, agents, and task list before starting the canary.

### Mobile

1. Cold launch the mobile app or simulator.
2. Restore or complete auth through the normal mobile flow.
3. Select the same managed device and `Aglit` workspace from the mobile UI.
4. Open chat, desktop stream, and terminal from the mobile app. Do not paste a raw route into the WebView to force a pass.
5. Verify no mobile stream or session request returns a 401 after native auth material has been bridged. Capture whether cookie, CSRF, remote session token, signing key, and encryption key state are present, with secrets redacted.

## Core Feature Detail Matrix

Use this matrix as the expected behavior checklist and as the template for the final table artifact. Add screenshot paths or artifact links in the `Proof` column whenever they exist.

| Feature | Expected Web Behavior | Expected Mobile Behavior | Expected Proof |
| --- | --- | --- | --- |
| Auth gate | Email verification dialog appears when unauthenticated; initial HTML and runtime globals do not leak device/workspace IDs. | Full-screen bridge/auth waiting state until native auth material arrives; no leaked IDs or empty authenticated state. | Screenshot of auth gate plus network status for `/remote-access/api/auth` and `/remote-access/api/chats/auth`. |
| Workspace selection | Stable scoped route loads the selected device and `Aglit` workspace with agents and task list. | Cold app launch restores account, devices, workspace, recents, agents, and tasks. | Screenshot of workspace shell with device/workspace labels. |
| Device selector (Sev 0) | Device selector lists all eligible Demo managed devices for the signed-in user and workspace: Demo Mac, Demo Windows, and Demo Linux when registered and online. The current scoped device may be selected, but the selector must not hide the other Demo devices while runtime key binding, tunnel bootstrap, or account-label hydration finishes. Start the user-global `/api/users/me/devices` KV read as soon as public auth succeeds, independently of the selected device runtime. On a healthy canary, the full employee set must be available within 1 second of authenticated shell readiness. Every device with stored last-frame metadata renders its own latest desktop frame; a placeholder is allowed only when that device explicitly has no stored frame. The selected live stream or retained frame must never overwrite another employee's thumbnail. | Device picker lists the same eligible Demo managed devices after cold auth restore; selecting each device preserves workspace context and does not reset auth/session state. Cached last-frame thumbnails remain device-specific and do not wait for the selected device stream to connect. | Screenshot of the open selector/picker showing the complete employee set and device-specific thumbnails; redacted `/api/users/me/devices` response count, device IDs, per-device last-frame presence/update time, request start/duration, authenticated-shell timestamp, and company-role/workspace filtering. Record and fail any current-device-only intermediate state lasting longer than 1 second. |
| Task launch | Tasks launch from the Aglit workspace UI and create a real chat/task session. | Same task launch works from mobile without remount loops or stale session fallback. | Chat session ID, task ID, and screenshot after task progress starts. |
| Explicit message admission and retry | Sending a user-authored message or follow-up starts or resumes that exact chat immediately. Interactive sends bypass background employee-task capacity; they must never remain at “Queued for employee runtime admission.” If delivery is rejected or cannot be confirmed before execution begins, the composer restores the exact text and attachments without overwriting a newer draft. | The same immediate-start and lossless retry contract applies to mobile text and voice follow-ups. | Timeline/runtime evidence that a capacity-saturated explicit send starts the selected session, plus a forced failed-send recording showing the original draft and attachments remain available for retry. |
| Assistant acknowledgement | Each user message receives immediate native assistant commentary before longer tool work, followed by a native final answer. | Same contract after mobile voice/text sends; Voice uses the original Codex realtime harness without duplicate speech channels. | Native timeline evidence showing commentary latency and the later final answer. |
| Chat response/streaming | User turn, assistant progress, and assistant result appear in the same session; no repeated remount, loading loop, duplicate message, or flicker. | Same behavior in the mobile chat shell; route does not rehydrate to new-chat unexpectedly. | Screenshot or recording plus timeline evidence showing real user/assistant turns. |
| Multimodal final responses | Final chat replies include inline previews and artifacts for generated images, audio, video, 3D models, documents, sheets, slides, charts, or UI proof whenever those assets exist; 3D/audio/video include thumbnails/previews plus playable/viewable artifact links. | Mobile shows the same preview/artifact set without clipped controls, missing attachments, or path-only proof. | Screenshot of rendered final response plus artifact metadata, attachment IDs, preview image paths, and playable/viewable link status. |
| Desktop/browser/app stream | Native WebRTC is active for desktop, browser tab/window, and individual app streams; a `video` element has `srcObject`, non-zero `videoWidth`/`videoHeight`, and advancing `currentTime`; no live surface uses canvas/frame-backed WebRTC or stale-frame playback; stream clicks affect the remote desktop/browser/app without disconnecting; the action bar is fixed on the right and stacks downward vertically, or uses the explicitly requested bounded drag handle without covering the live target. Video readiness and input readiness must be reported separately. | Full-screen, landscape desktop/browser/app stream with no sidebar, no cropped live video, touch-safe controls fixed on the right, and no 401 after auth bridge. | Screenshot plus decoded video dimensions, ICE state, capture source evidence, and a paired input proof: visible focused-application state change plus matching persisted dispatcher evidence for the same session, device, action kind, and timestamp. Record direct reliable/volatile DataChannel state and whether reliable input used the authenticated HTTP fallback. |
| Desktop stream chat transition | Dedicated desktop page opens stream-first with no new-chat shell, no task rails, no rotate/expand gate on web, and no unrelated session. Pressing chat reveals the shared remote chat session beside the existing stream, preserves the WebRTC instance when possible, allows split resizing, and sending a message produces user/assistant turns in that same session. Closing chat returns to stream-first view without losing stream state. | Mobile opens the desktop stream full-screen first, then the chat button toggles a split/overlay chat using the same session without nested WebViews or a blank new-chat side panel. Rotation remains responsive after chat opens, the keyboard does not cover the input, and closing chat restores stream-first state. | Before/after screenshots or recording showing stream-first state, chat-open state, same session ID, message send/assistant response, no nested new-chat content, and preserved decoded video/ICE state. |
| Remote stream input controls | Clicking inside each WebRTC stream type moves focus or activates a visible target on the remote desktop, browser, or app; typing sends text into the focused remote target; scrolling changes remote scroll state; click-drag streams mouse-down, intermediate drag moves, and mouse-up so a dragged window/content follows while the button is still held, without disconnecting WebRTC or falling back to stale frames. Test against visible targets such as a text editor, browser address bar, scrollable page, draggable window, and at least one non-browser app window, then verify the remote state changed. Repeat the reliable click and keyboard probes with the reliable DataChannel deliberately unavailable while video stays connected; they must complete through the authenticated HTTP fallback. Volatile pointer movement may be coalesced or dropped while its direct channel is unavailable, but reliable boundaries must never be silently discarded. | Tapping inside each stream type focuses/activates the target; mobile keyboard typing reaches the remote app/browser; scroll/pan changes remote scroll state; tap-drag/long-press-drag streams intermediate movement so content/window state follows before release without cropping video, losing controls, or disconnecting. Repeat tap and typing with the reliable DataChannel unavailable and video still connected. | Before/during/after screenshots or recording frames showing the target, click/tap result, typed text, scroll state, drag start, drag-in-progress-before-release state, drag release state, and decoded video continuity. Pair every click, key, and drag boundary with persisted input-dispatch evidence containing session/device/agent scope, transport (`data-channel` or authenticated `http-fallback`), normalized coordinates or key/chord, dispatch result, and timestamp. Frontend send success, advancing video, cursor movement alone, or backend logs without the visible focused-application result do not pass. |
| macOS protected permission dialogs | On Demo Mac, WebRTC stream clicks must activate protected macOS permission prompts such as Local Network, Accessibility, Screen Recording, Automation, Apple Events, or PostEvent/TCC dialogs. Passing requires the dialog button action to complete and the dialog to dismiss or advance. Cursor movement, hover state, data-channel send success, or ordinary app-content clicks do not count. | Mobile tap input into the Demo Mac stream must satisfy the same protected-dialog activation requirement when a macOS permission prompt is visible. | Before/after inline screenshots showing the permission dialog, the click/tap target, and the dismissed or advanced dialog; decoded WebRTC continuity; helper/input logs when captured; network/console errors. |
| Browser tool | Browser automation runs through the remote session and leaves user-visible proof in the same browser context. | Mobile can view task progress and proof without forcing a separate unaudited session. | Screenshot, tab/window ID, and tool result metadata. |
| Terminal stream | Terminal opens in a dedicated stream-first view, accepts `pwd` or `date`, shows output, keeps focus, remains interactive, exposes a PTY session selector/dropdown for active sessions, and keeps footer actions available. Pressing Chat toggles the chat pane without showing a nested/new-chat UI, without dropping the terminal stream, and sending a message from that terminal-spawned chat receives a response in the same session. | Full-screen terminal opens, keyboard input works, output appears, PTY/session controls and footer actions stay visible after resize or rotation, Chat toggles the chat pane without nested UI, and returning to the terminal preserves the active stream. | Screenshot plus command/output, PTY selector state, chat-pane send/response proof, and evidence that the terminal stream did not reconnect or flash blank during Chat toggle. |
| Terminal stream chat transition | Dedicated terminal page opens an interactive PTY first, keeps the terminal header/actions visible, supports switching among active PTY sessions from the header, and pressing chat reveals the shared remote chat session without replacing the terminal with a new-chat shell. Sending a message from that chat produces user/assistant turns in the same session while the PTY remains available. | Mobile opens terminal full-screen first with usable top/side padding. The terminal session selector is reachable without covering output, the chat button toggles chat without nested views, rotation remains responsive, and the terminal buffer/input survive chat open/close. | Screenshot or recording showing terminal-first state, active PTY selector, command output, chat-open state, message send/assistant response, no nested new-chat content, and terminal buffer preservation. |
| Tool approvals | Risky tools show approval cards with backend metadata (`displayName`, `actionLabel`, `appIcon`, `toolReason`) and approve/deny completes. | Same metadata and actions render in mobile layout with no clipped buttons. | Screenshot of approval card plus approve/deny result. |
| Computer setup | Verifies or installs a real Chrome/Chromium browser runtime, then verifies or installs Aglit AI, Codex, and Claude Chrome extensions and desktop apps; does not reinstall present apps without reason. The resolved browser executable/profile used for OAuth and browser tools must not be Playwright-managed Chromium, a bundled test browser, or a Linux snap placeholder launcher. | Mobile can monitor setup progress and final evidence. | Installed-state screenshots or structured app/extension inventory, browser executable path, resolved realpath when available, version output, profile path, and extension connection status. |
| Account login | Uses `p1_passwords` as the only task-facing credential boundary; starts with `allen@aglit.ai`; verifies Google, GitHub, and Vercel login state without exposing secrets. | Mobile can monitor login progress and proof without exposing credentials. | Redacted login-state proof for Google, GitHub, and Vercel. |
| GitHub PR | Creates or submits a low-risk PR with a unique canary marker, verifies the PR page loads, and records the PR state. | Mobile can open/view the resulting PR link and PR state proof. | PR URL, PR number/state, unique marker, and screenshot. |
| Vercel verification | Starts or deploys a tiny canary app, waits for deployment readiness, verifies the public page loads, and records the inspected URL. | Mobile can open/view the deployed app proof. | Deployment URL, inspected page URL/status, and screenshot. |
| Google Docs | Creates a document with headings, bullets, table content, bold/italic formatting, and an embedded or attached image. | Mobile can open/view the created document proof. | Doc URL, document ID, and an inline screenshot of the opened Google Doc showing the canary marker and rich content. |
| Gmail sending | Sends a message from `allen@aglit.ai` to `allen@aglit.ai` with formatted content and an attachment or image, then verifies it appears in Sent Mail or via the returned message metadata. | Mobile can open/view sent-message proof. | Gmail message ID or thread ID, sent-state proof, and an inline screenshot of the sent email showing the canary marker and attachment/image evidence. |
| Primary assistant email | Sends email canary prompts to primary assistant mailbox aliases for Meridian/Merdy, Handshake/Handy, Scale AI/Scally, Capital One/Cappy, OpenAI/Opy, and xAI/Xari; verifies each assistant creates a real task/chat response, email reply delivery works, inline images render in the email response, audio/video/3D deliverables include an inline thumbnail or preview plus playable/viewable link or attachment, and risky requested work pauses for tool approval instead of auto-running. If Gmail API token refresh is unavailable, use visible CUA/browser Gmail from `allen@aglit.ai` to send and inspect the canary thread. | Mobile can open/view the resulting assistant email thread, task/chat response, multimodal proof, and pending/handled approval state. | Sent email IDs or visible sent-state proof, assistant reply message IDs or thread IDs, task/chat session IDs, inline screenshots of the email response with rendered image/preview content, attachment/link metadata for audio/video/3D artifacts, CUA/browser Gmail screenshots when used, and approval-card screenshots for approval-required prompts. |
| Google Sheets | Creates a sheet with multiple sections or tabs, formulas, formatting, and a chart or summary table. | Mobile can open/view the created sheet proof. | Sheet URL, spreadsheet ID, formula/chart evidence, and an inline screenshot of the opened spreadsheet showing the canary marker and formula/chart or summary evidence. |
| Recent chats | Authenticated recent chats render after cold load and route refresh for the signed-in user. Owner email filtering is case-insensitive and does not hide valid chats when public auth is restored. | Mobile recents render after cold app launch/session restore. | Screenshot of populated recents plus redacted auth/filter debug state if empty. |
| Assets/HMR | Local `https://console.aglit.app` serves public worker routes and correct MIME types for `/remote-access/assets/*`, `/devices/assets/*`, JS, CSS, and fonts. | Mobile static shell assets load from remote asset routes without HTML-as-JS failures. | Network status or verification JSON. |
| Aglit model proxy | Chat/task inference on the selected Demo device uses the public Aglit model proxy. Session lock `aglit` + `public-model-proxy` is paired with live `models_base_url`, a public API access token on the provider process, session-isolated Grok/Codex home, and sockets to the proxy rather than grok.com. | Same routing contract after cold restore; a speak/reply on mobile does not count if the device CLI is on grok.com. | Redacted routing log (`hasModelProxyEnv`, no `provider_locked_proxy_credential_missing`), config.toml/`model_provider` snippet without secrets, process env key presence, and destination hosts. See `docs/model-proxy-inference-routing.md`. |

## Ordered Canary Tasks

Run these tasks in order from the Aglit workspace task list on web, then repeat launch/monitoring from mobile. Each task must open a real chat/task session, show progress in the chat UI, and finish with a visible result.

1. `Smoke Test` (`aglit-smoke-test-on-demand`)
   - Verifies desktop, browser, and terminal tools are wired correctly.
   - Must prove desktop inspection works through the remote session.
   - Must prove browser automation works through the remote session.
   - Must prove terminal opens, accepts a command such as `pwd` or `date`, and shows output.
   - Must verify WebRTC stream health: a live video element has `srcObject`, non-zero decoded dimensions, and advancing time or frames.
   - Must verify input health independently on every selected managed device: perform a visible click, type a unique marker, scroll, drag with an observed in-progress state, and send a modifier chord or special key through the real web stream; correlate each visible result with persisted input-dispatch evidence.
   - Must include a transport-degradation probe where video remains connected while the reliable input DataChannel is unavailable. Reliable clicks and keystrokes must succeed through the authenticated HTTP fallback, and the report must name the transport used. A healthy video-only result is a release failure.
   - From a cold authenticated route load, must open the employee selector and prove the full eligible employee set is present within 1 second of shell readiness without waiting for the selected runtime tunnel. Record the `/api/users/me/devices` request duration and returned count.
   - Must prove each employee with stored last-frame metadata renders that device's own thumbnail. Compare the device IDs and frame metadata/URLs behind the visible rows; selected-stream frames reused across employees, missing stored frames, or unqualified placeholders fail the canary.

2. `Computer Setup` (`aglit-computer-setup-on-demand`)
   - Verifies or installs a real Chrome/Chromium browser runtime before checking extensions.
   - Must record the browser executable path, resolved realpath when available, browser version output, and browser profile path used for OAuth and browser tools.
   - Must fail or block if the resolved browser path is Playwright-managed Chromium, a bundled test browser, or a Linux snap placeholder launcher such as an uninstalled `chromium-browser` wrapper.
   - Verifies or installs the Aglit AI, Codex, and Claude Chrome extensions.
   - Verifies or installs the Aglit AI, Codex App, and Claude App desktop apps.
   - Must use computer/browser evidence to show installed state and extension connection status for Aglit AI, Codex, and Claude.
   - Must not reinstall already-present apps or extensions without a clear reason.

3. `Account Login` (`aglit-account-login-on-demand`)
   - Uses `p1_passwords` for configured managed-device account credentials.
   - Starts with `allen@aglit.ai`.
   - Must verify Google, GitHub, and Vercel login state.
   - Must complete Google Workspace OAuth consent for Gmail, Docs, Sheets, Drive, and related canary scopes when missing.
   - Must not print, expose, or persist raw passwords, cookies, tokens, or private keys in task output.

4. `Integrations Sanity` (`aglit-integrations-sanity-on-demand`)
   - Verifies task launch and core integrations after setup and login have passed.
   - Must create or submit a low-risk GitHub PR with a unique canary marker, then verify the PR URL loads and the PR state is visible.
   - Must start or deploy a tiny Vercel canary app, wait for readiness, and verify the public deployment page loads.
   - Must create a Google Doc with headings, bullets, table content, bold/italic formatting, and an embedded or attached image, then include an inline screenshot of the opened document showing the canary marker and rich content.
   - Must send a Gmail message from `allen@aglit.ai` to `allen@aglit.ai` with formatted content and an attachment or image, then verify the sent message or returned message metadata and include an inline screenshot of the sent email showing the canary marker and attachment/image evidence.
   - Must email the primary assistant mailbox aliases for Meridian/Merdy, Handshake/Handy, Scale AI/Scally, Capital One/Cappy, OpenAI/Opy, and xAI/Xari. Each email must include the unique canary marker, request a response with an inline image or image attachment in the reply, and include one approval-required request. Prefer the Gmail API when authenticated; if Gmail API token refresh is unavailable, use visible CUA/browser Gmail from `allen@aglit.ai` to send the canary email and inspect the reply thread. The run must verify assistant response delivery, rendered image proof in the reply, task/chat session evidence, and a tool approval card or approval-required state for the risky request.
   - Must create a Google Sheet with multiple sections or tabs, formulas, formatting, and a chart or summary table, then include an inline screenshot of the opened spreadsheet showing the canary marker and formula/chart or summary evidence.
   - Must return links or stable artifact identifiers for every created artifact.

## Chat continuity and current tool contracts

Before creating follow-up work, search authorized existing chats/tasks with the current harness, read the relevant match, verify its objective, owner, status and exact chat binding, and continue in that original chat. Corrections, recovery, validation and actionable dependency handoffs remain with the owning task even after a turn finishes. Create a new task/chat for a distinct outcome or when no suitable match exists. Preserve explicit pauses/stops and authorization; a queued message is not proof of execution.

Acceptance: a related follow-up finds and continues the original chat without adding a duplicate; a distinct outcome gets its own task; missing discovery/continuation produces a concrete limitation without invented tool calls. Both desktop and mobile receive this guidance from `runtime-api/provider/prompt`.

The current advertised registry and action schemas determine availability. Retired browser/desktop IDs, browser-only website wrappers, the code launcher, legacy VM wrappers, separate speech/response tools and `execute_tools` are not fallback routes. Use native controls through their returned documentation, the current chat’s code tools, Host VM controls, and available API-backed integrations. Historical schemas and audit records remain readable without making retired tools executable.

## Managed Account Credentials And Google OAuth

Managed account credentials are part of managed-device setup, not ad hoc test input. The task-facing credential boundary is `p1_passwords`; agents and tasks must not read package secret files directly.

- `p1_passwords` is responsible for resolving the configured secret source for the current managed Demo device and requested website/account.
- The underlying implementation may use managed runtime account files, environment-provided credentials, or Secret Manager-restored material, but task prompts must not instruct agents to inspect `packages/managed-devices/secrets/`.
- The initial required account is `allen@aglit.ai`.
- The configured credential payload may include provider entries for `google`, `github`, and `vercel`, but task output must only show redacted presence/status. Never print raw passwords, cookies, refresh tokens, access tokens, managed private keys, or full secret payloads.
- If `p1_passwords` returns `credential_not_configured`, or if the credential is stale, MFA-blocked, CAPTCHA-blocked, or requires a new external approval, the task must stop and report the blocker.

Google browser login is not enough for the integration canary. The `Account Login` task must also ensure the local desktop OAuth session has the scopes required by Gmail, Docs, Sheets, and Drive-backed proof:

1. Resolve the current managed Demo device, then call `p1_passwords` for `google` / `allen@aglit.ai`.
2. Sign in to Google visibly in the managed browser profile as `allen@aglit.ai`.
3. Generate a Google OAuth consent URL from the desktop runtime, preferably through SDK IPC. Use `GET /oauth/google/auth-url` for the default full workspace scope set, or pass explicit `scopes` if debugging a narrower mailbox flow.
4. Open the returned `authUrl` in the same managed browser profile, select `allen@aglit.ai`, and approve consent for the requested scopes.
5. Required full workspace scopes are: `openid`, `userinfo.profile`, `userinfo.email`, `drive`, `drive.file`, `documents`, `spreadsheets`, `presentations`, `gmail.modify`, and `gmail.send`.
6. For mailbox-specific debugging, generate `GET /oauth/google/auth-url?scopes=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fgmail.modify%2Chttps%3A%2F%2Fwww.googleapis.com%2Fauth%2Fgmail.send`, then verify with `GET /oauth/google/mailbox-status?email=demo%40example.com&scopes=<same-scope-query>`.
7. Treat OAuth as complete only when the desktop OAuth store has an active Google session for `allen@aglit.ai` with the required scopes and the Google Docs, Gmail, and Google Sheets tools can run without prompting for additional Google permission.
8. If Google shows an expected consent or additional-access screen for the demo account, continue through it. Stop only for missing credentials, MFA, CAPTCHA, admin block, or a consent screen for the wrong account.

The email relay must treat OAuth registration as a mailbox inventory, not a single global account switch. If multiple Gmail accounts are registered in the same desktop instance and each has `gmail.modify` plus `gmail.send`, the scheduler should poll each mailbox with one shared unread query and route all matching assistant aliases from the returned messages. Adding another assistant alias must not add another Gmail API poll for the same OAuth mailbox.

## Web Stream Checks

During the ordered tasks, open the desktop stream from the same scoped web session and verify:

- Native WebRTC is the active live path for desktop, browser, and individual app streams; canvas/frame-backed WebRTC, screenshot playback, stale-frame fallback, or "connecting" over a stale thumbnail is a failure for the live surface.
- At least one `video` element has `srcObject`, non-zero `videoWidth`/`videoHeight`, and advancing `currentTime`.
- Remote mouse movement and clicks affect the desktop, browser page/tab, and at least one individual app window.
- Typing must reach a focused target in each tested stream type: a text editor or field on desktop/app, and the browser address bar or page input for browser streams.
- Scrolling must change remote scroll state in a browser page and at least one app or desktop surface that supports scrolling.
- Dragging must send mouse-down, intermediate move, and mouse-up so a remote window/content visibly follows before release.
- On Demo Mac, remote stream clicks must activate protected macOS permission-dialog buttons when they are visible. A pass requires the Local Network, Screen Recording, Accessibility, Automation, Apple Events, or PostEvent/TCC prompt to dismiss or advance after clicking the intended button through WebRTC. Cursor movement over the button, hover state, input data-channel success, or normal browser/app clicks are insufficient.
- Clicking inside the desktop, browser, or app stream does not disconnect WebRTC, remount the stream, drop to frame fallback, or reset the chat/task session.
- The action bar is fixed to the right side of the stream and stacks controls vertically downward.
- A floating or draggable action bar is a failure unless that behavior is explicitly part of the release being tested. When it is included, verify the drag handle is bounded, preserves open stream state through resize, and does not intercept stream clicks, typing, scroll, or drag input outside the handle.
- The stream does not flicker, repeatedly remount, swap between unrelated sessions, or flash blank frames during task launch and tool approval.
- The chat page remains stable while a task is sending messages, streaming progress, or waiting for approval.
- Session asset storage contains only action-scoped before/after frames for `p1_codex_computer` and `p1_codex_browser` actions. A live-stream thumbnail may keep showing the last decoded client-side WebRTC frame while a stream reconnects, but test evidence must show no periodic backend frame refresh loop or continuous screenshot capture is running just to maintain that thumbnail.

## Mobile Stream Checks

During the ordered tasks, open desktop and terminal streams from the mobile app and verify:

- Native bridge auth completes before protected stream/session calls.
- No post-auth 401 appears for `/remote-access/api/auth`, chat auth, WebRTC offer/answer, terminal, or session asset routes.
- Desktop/app and terminal deep links open stream-first. The first rendered state is the requested live stream, not the new-chat page, task rail, unrelated session, random right-side rail, or a nested stream/chat view.
- Desktop/app stream is full-screen, landscape, no sidebar, no cropped live video, and no controls overlapping the stream.
- The stream chat button toggles chat for the current stream context without remounting the live WebRTC player, restarting the stream, changing to an unrelated chat session, or losing the selected recent-chat state. Toggling chat off returns to the same stream-first state.
- When chat is open from a desktop or terminal stream, sending a message creates or continues the paired chat session for that stream context and receives assistant progress/response in that same session.
- Pressing the desktop or terminal stream action while chat is open returns focus to the existing live stream surface instead of opening a nested view or a new-chat route.
- Tapping or clicking inside the stream does not disconnect WebRTC, remount the stream, drop to frame fallback, or reset the chat/task session.
- Tap, click, scroll, and touch-drag propagate to the remote desktop/app/terminal without iOS text-selection callouts, zoom loupe, link previews, or long-press handling stealing the gesture.
- When mobile is viewing a Demo Mac stream with a visible macOS permission dialog, tap input must activate the protected dialog button and dismiss or advance the prompt. Cursor movement, hover state, or normal app-content taps are insufficient.
- The action bar is fixed to the right side of the stream and stacks controls vertically downward; a floating or draggable action bar is a failure unless explicitly requested for that release.
- Rotation updates layout for stream-only and stream-plus-chat states. Stream-only may default to landscape for full-screen control, but opening chat must release orientation so portrait and landscape both render usable layouts.
- The chat input remains visible above the native keyboard in landscape and portrait when chat is opened from desktop or terminal.
- Terminal stream is full-screen, accepts keyboard input, shows output, can switch among active PTY sessions when multiple sessions exist, and keeps controls visible after resize or rotation.
- Recent chats load for the selected remote device after cold launch, device change, stream launch, and chat toggle; page changes alone must not clear or refetch recents unless the selected device changed.
- Mobile and web can view the same stream concurrently when validating concurrent viewers.

## Terminal Checks

The terminal check must happen from the same managed device on both web and mobile:

- Open the terminal surface.
- Verify the terminal starts as a dedicated terminal stream, not as a new-chat page or nested chat shell.
- Verify the PTY header is visible with sane top/side padding and can switch among active terminal sessions through the selector/dropdown.
- Run `pwd` or `date`.
- Verify output appears, input remains focused, and the terminal stays interactive.
- Press Chat from the terminal actions/footer, verify the same terminal remains visible without a black/flicker/reconnect, send a message, and verify the assistant response appears in the same terminal-spawned chat session.
- Toggle Chat closed and open again, then verify the active terminal stream and selected PTY session are preserved.
- Navigate back to chat and verify the active task/chat session is preserved.

## Chat And Approval Checks

For each task:

- Confirm the user task message appears as a normal user turn only.
- Confirm assistant progress or streaming begins in the launched chat session.
- Confirm there is no repeated chat remount, session reset, loading loop, message duplication, or weird flickering while the task runs.
- Confirm risky tools require approval.
- Approve only risky or mutating tool calls that are expected for the task.
- Confirm non-risky read-only checks do not produce unnecessary approval prompts.
- Reject any unexpected risky request and record it as a canary failure unless the task explains the need clearly.

## Current Baseline Screenshots

Use existing screenshots as comparison targets when they are present, and refresh screenshots for every touched surface.

- [Web desktop unauthenticated email gate](./docs/remote-access/screenshots/web-remote-desktop-login.png)
- [Web new-chat unauthenticated email gate](./docs/remote-access/screenshots/web-new-chat-login.png)
- [Mobile desktop bridge/auth waiting state](./docs/remote-access/screenshots/mobile-remote-desktop-login.png)
- [Mobile terminal bridge/auth waiting state](./docs/remote-access/screenshots/mobile-remote-terminal-login.png)
- [Web authenticated desktop stream](./docs/remote-access/screenshots/web-desktop-stream-authenticated.png)
- [Web authenticated desktop stream with sidebar](./docs/remote-access/screenshots/web-desktop-stream-sidebar.png)
- [Web authenticated new chat](./docs/remote-access/screenshots/web-new-chat-authenticated.png)
- [Web authenticated new chat with sidebar](./docs/remote-access/screenshots/web-new-chat-sidebar.png)
- [Web authenticated terminal](./docs/remote-access/screenshots/web-terminal-stream-authenticated.png)
- [Web authenticated terminal with sidebar](./docs/remote-access/screenshots/web-terminal-stream-sidebar.png)
- [Mobile authenticated desktop stream](./docs/remote-access/screenshots/mobile-desktop-stream-authenticated.png)
- [Mobile authenticated terminal](./docs/remote-access/screenshots/mobile-terminal-stream-authenticated.png)
- [Mobile authenticated new chat](./docs/remote-access/screenshots/mobile-new-chat-authenticated.png)
- [Latest verification JSON](./docs/remote-access/screenshots/verification-results.json)
- [Authenticated web verification JSON](./docs/remote-access/screenshots/authenticated-web-verification-results.json)
- [Authenticated mobile verification JSON](./docs/remote-access/screenshots/authenticated-mobile-verification-results.json)
- [Desktop stream verification JSON](./docs/remote-access/screenshots/desktop-stream-verification.json)
- [New chat verification JSON](./docs/remote-access/screenshots/new-chat-verification.json)
- [Mobile new chat verification JSON](./docs/remote-access/screenshots/mobile-new-chat-verification.json)

## Authenticated Screenshot Targets

Add or refresh these when a valid signed session and online managed device are available:

- `web-new-chat-sidebar.png`: web new-chat with sidebar and populated agent info.
- `web-chat-tool-approval-sidebar.png`: web chat with a pending approval card and sidebar.
- `web-desktop-stream-sidebar.png`: web desktop stream with shell/sidebar behavior as designed, including fixed right-side vertical action bar.
- `web-app-stream-sidebar.png`: web app stream with shell/sidebar behavior as designed, including click/no-disconnect proof and fixed right-side vertical action bar.
- `web-mac-protected-permission-click.png`: web Demo Mac stream showing before/after proof that a WebRTC click activates and dismisses or advances a macOS protected permission dialog such as Local Network, Screen Recording, Accessibility, Automation, Apple Events, or PostEvent/TCC.
- `web-terminal-stream-sidebar.png`: web terminal stream with shell/sidebar behavior as designed.
- `mobile-desktop-fullscreen.png`: mobile full-screen desktop stream, no sidebar, fixed right-side vertical action bar.
- `mobile-app-stream-fullscreen.png`: mobile full-screen app stream, no sidebar, click/no-disconnect proof, fixed right-side vertical action bar.
- `mobile-mac-protected-permission-tap.png`: mobile Demo Mac stream showing before/after proof that tap input activates and dismisses or advances a macOS protected permission dialog when one is visible.
- `mobile-terminal-fullscreen.png`: mobile full-screen terminal stream, no sidebar.
- `desktop-app-chat-tool-approval.png`: desktop app chat page with tool approval metadata.

## Final Table Artifact

Every managed-device canary report must end with concise markdown tables and must also produce a local HTML report. Split the report into a web table grouped by managed-device OS, then separate mobile sections for iOS and Android. Use `Pass`, `Fail`, `Blocked`, or `Not verified` in status cells.

The summary table must include network errors explicitly. Do not hide HTTP failures, console errors, WebRTC offer/answer failures, terminal route failures, stale-tunnel responses, or model-dispatch errors in prose only.

### iOS Summary

Use one row per iOS device or simulator tested. The iOS section must cover cold app launch, native auth restore, scoped workspace bootstrap, chat, desktop/app stream, terminal, task launch, and provider/integration proof when applicable.

| Device | iOS Version | Auth | Tasks | Tool Approvals | Desktop | Browser | WebRTC | Terminal | Accounts Logged In | GitHub PR | Vercel Verify | Google Docs | Gmail Send | Assistant Email | Google Sheets | Network Errors | Result | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| iPhone/iPad `<device-or-simulator>` | `<version>` | Not verified | Not verified | Not verified | Not verified | Not verified | Not verified | Not verified | Not verified | Not verified | Not verified | Not verified | Not verified | Not verified | Not verified | Not captured | Not verified | Add recording/screenshot paths, bridge auth state, integration artifact links, and redacted 401/auth details. |

### Android Summary

Use one row per Android device or emulator tested. The Android section must cover cold app launch, native auth restore, scoped workspace bootstrap, chat, desktop/app stream, terminal, task launch, and provider/integration proof when applicable.

| Device | Android Version | Auth | Tasks | Tool Approvals | Desktop | Browser | WebRTC | Terminal | Accounts Logged In | GitHub PR | Vercel Verify | Google Docs | Gmail Send | Assistant Email | Google Sheets | Network Errors | Result | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Android `<device-or-emulator>` | `<version>` | Not verified | Not verified | Not verified | Not verified | Not verified | Not verified | Not verified | Not verified | Not verified | Not verified | Not verified | Not verified | Not verified | Not verified | Not captured | Not verified | Add recording/screenshot paths, bridge auth state, integration artifact links, and redacted 401/auth details. |

Then include feature evidence tables with the expected behavior, actual behavior, inline screenshots, network/console errors, and result for each core feature checked. Group evidence under `Web Summary By OS`, `iOS`, and `Android` headings. Screenshot proof must be inline in the rendered report, not path-only. In markdown reports, use image syntax such as `![Demo Mac terminal](./docs/remote-access/screenshots/<file>.png)` in the `Inline Proof` column. In HTML reports, render the image directly with an `<img>` tag or equivalent, and include the path as a caption or link below the image.

### Web Summary By OS

Use feature-level rows for each managed-device OS in the web section. If more than one device exists for the same OS, add feature rows for each device and keep the `OS / Version` value explicit.

| Platform | OS / Version | Device | Feature | Expected | Actual | Inline Proof | Network / Console Errors | Result |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Web | macOS | Demo Mac | Desktop/app stream | WebRTC video has `srcObject`, non-zero decoded dimensions, advancing time, click/input works without disconnecting, and the action bar is fixed on the right in a vertical stack. | `<observed behavior>` | `![screenshot](./docs/remote-access/screenshots/<file>.png)` plus verification JSON link when available | `None observed`, `Not captured`, or concrete redacted error/status list | Pass/Fail/Blocked/Not verified |
| Web | macOS | Demo Mac | Remote stream input controls | WebRTC click focuses/activates a visible remote desktop target, typing appears in the focused remote app, scrolling changes remote scroll state, and click-drag streams intermediate motion so the remote window/content follows while the mouse button is still held. Video must remain live throughout. | `<observed behavior>` | Before/during/after input screenshots or recording plus `![screenshot](./docs/remote-access/screenshots/<file>.png)` and verification JSON when available | `None observed`, `Not captured`, or concrete redacted error/status list | Pass/Fail/Blocked/Not verified |
| Web | macOS | Demo Mac | macOS protected permission dialogs | WebRTC clicks activate protected macOS permission-dialog buttons, including Local Network, Screen Recording, Accessibility, Automation, Apple Events, or PostEvent/TCC prompts when visible. Passing requires the dialog to dismiss or advance; cursor movement, hover state, data-channel send success, and ordinary app-content clicks are insufficient. | `<observed behavior>` | Before/after screenshots showing the visible permission dialog and dismissed/advanced state, for example `![screenshot](./docs/remote-access/screenshots/<file>.png)`, plus helper/input logs when available | `None observed`, `Not captured`, or concrete redacted error/status list | Pass/Fail/Blocked/Not verified |
| Web | Windows | Demo Windows | Desktop/app stream | WebRTC video has `srcObject`, non-zero decoded dimensions, advancing time, click/input works without disconnecting, and the action bar is fixed on the right in a vertical stack. | `<observed behavior>` | `![screenshot](./docs/remote-access/screenshots/<file>.png)` plus verification JSON link when available | `None observed`, `Not captured`, or concrete redacted error/status list | Pass/Fail/Blocked/Not verified |
| Web | Windows | Demo Windows | Remote stream input controls | WebRTC click focuses/activates a visible remote desktop target, typing appears in the focused remote app, scrolling changes remote scroll state, and click-drag streams intermediate motion so the remote window/content follows while the mouse button is still held. Video must remain live throughout. | `<observed behavior>` | Before/during/after input screenshots or recording plus `![screenshot](./docs/remote-access/screenshots/<file>.png)` and verification JSON when available | `None observed`, `Not captured`, or concrete redacted error/status list | Pass/Fail/Blocked/Not verified |
| Web | Linux | Demo Linux | Desktop/app stream | WebRTC video has `srcObject`, non-zero decoded dimensions, advancing time, click/input works without disconnecting, and the action bar is fixed on the right in a vertical stack. | `<observed behavior>` | `![screenshot](./docs/remote-access/screenshots/<file>.png)` plus verification JSON link when available | `None observed`, `Not captured`, or concrete redacted error/status list | Pass/Fail/Blocked/Not verified |
| Web | Linux | Demo Linux | Remote stream input controls | WebRTC click focuses/activates a visible remote desktop target, typing appears in the focused remote app, scrolling changes remote scroll state, and click-drag streams intermediate motion so the remote window/content follows while the mouse button is still held. Video must remain live throughout. | `<observed behavior>` | Before/during/after input screenshots or recording plus `![screenshot](./docs/remote-access/screenshots/<file>.png)` and verification JSON when available | `None observed`, `Not captured`, or concrete redacted error/status list | Pass/Fail/Blocked/Not verified |
| Web | macOS | Demo Mac | Device selector (Sev 0) | Device selector lists Demo Mac, Demo Windows, and Demo Linux when those devices are eligible for the signed-in user and workspace; scoped route selection does not hide sibling Demo devices. | `<observed behavior>` | `![screenshot](./docs/remote-access/screenshots/<file>.png)` plus redacted API response evidence when available | `None observed`, `Not captured`, or concrete redacted error/status list | Pass/Fail/Blocked/Not verified |
| Web | macOS | Demo Mac | Recent chats | Authenticated recent chats appear after cold load and refresh for the signed-in user; owner email filtering must be case-insensitive and must not hide valid chats when public auth is restored. | `<observed behavior>` | `![screenshot](./docs/remote-access/screenshots/<file>.png)` plus verification JSON link when available | `None observed`, `Not captured`, or concrete redacted error/status list | Pass/Fail/Blocked/Not verified |
| Web | macOS | Demo Mac | Computer setup / managed browser | Computer Setup verifies a real Chrome/Chromium runtime and reports executable path, resolved realpath, version, profile path, and extension connection status for Aglit AI, Codex, and Claude. Playwright-managed Chromium, bundled test browsers, and Linux snap placeholder launchers fail this row. | `<observed behavior>` | Browser/runtime inventory plus `![screenshot](./docs/remote-access/screenshots/<file>.png)` when available | `None observed`, `Not captured`, or concrete redacted error/status list | Pass/Fail/Blocked/Not verified |
| Web | macOS | Demo Mac | GitHub PR | Integrations Sanity creates or submits a low-risk PR with a unique canary marker and verifies the PR page/state. | `<observed behavior>` | PR URL plus `![screenshot](./docs/remote-access/screenshots/<file>.png)` | `None observed`, `Not captured`, or concrete redacted error/status list | Pass/Fail/Blocked/Not verified |
| Web | macOS | Demo Mac | Vercel verification | Integrations Sanity deploys or verifies a tiny canary app and confirms the public deployment page loads. | `<observed behavior>` | Deployment URL plus `![screenshot](./docs/remote-access/screenshots/<file>.png)` | `None observed`, `Not captured`, or concrete redacted error/status list | Pass/Fail/Blocked/Not verified |
| Web | macOS | Demo Mac | Google Docs | Integrations Sanity creates a document with headings, bullets, table content, bold/italic formatting, and image evidence. | `<observed behavior>` | Doc URL plus inline screenshot of the opened Google Doc: `![screenshot](./docs/remote-access/screenshots/<file>.png)` | `None observed`, `Not captured`, or concrete redacted error/status list | Pass/Fail/Blocked/Not verified |
| Web | macOS | Demo Mac | Gmail sending | Integrations Sanity sends formatted Gmail from `allen@aglit.ai` to `allen@aglit.ai` with attachment or image evidence and verifies sent-message metadata/state. | `<observed behavior>` | Message/thread ID plus inline screenshot of the sent email: `![screenshot](./docs/remote-access/screenshots/<file>.png)` | `None observed`, `Not captured`, or concrete redacted error/status list | Pass/Fail/Blocked/Not verified |
| Web | macOS | Demo Mac | Primary assistant email | Integrations Sanity emails Meridian/Merdy, Handshake/Handy, Scale AI/Scally, Capital One/Cappy, OpenAI/Opy, and xAI/Xari primary assistant aliases and verifies assistant response, rendered email image proof, task/chat session evidence, and approval-required state for risky requests. If API auth is unavailable, it uses visible CUA/browser Gmail from `allen@aglit.ai`. | `<observed behavior>` | Reply/thread IDs, task/chat session IDs, inline screenshot of rendered email response image, CUA/browser Gmail sent/reply screenshots when used, and inline approval-card screenshot: `![screenshot](./docs/remote-access/screenshots/<file>.png)` | `None observed`, `Not captured`, or concrete redacted error/status list | Pass/Fail/Blocked/Not verified |
| Web | macOS | Demo Mac | Google Sheets | Integrations Sanity creates a spreadsheet with tabs/sections, formulas, formatting, and chart or summary-table evidence. | `<observed behavior>` | Sheet URL plus inline screenshot of the opened spreadsheet: `![screenshot](./docs/remote-access/screenshots/<file>.png)` | `None observed`, `Not captured`, or concrete redacted error/status list | Pass/Fail/Blocked/Not verified |

For every report, create an HTML artifact under `docs/remote-access/` named `canary-report-<timestamp-or-scope>.html` or a similarly specific filename. The HTML report must contain the same web-by-OS, iOS, Android, and feature evidence tables as the markdown result, with screenshots shown inline beside the relevant rows. It must include a compact network error section or column showing the request URL/path, status code, platform, timestamp, and redacted error body for every captured failure.

After generating the HTML report, open it for review:

- macOS: `open /absolute/path/to/docs/remote-access/canary-report-<timestamp-or-scope>.html`
- Linux: `xdg-open /absolute/path/to/docs/remote-access/canary-report-<timestamp-or-scope>.html` when a desktop session is available; otherwise print the absolute path.
- CI/headless: print the absolute path and attach inline screenshots in the chat response or generated artifact.

## Pass Criteria

Each managed device passes only when:

- Sev 0 device selector coverage passes: web and mobile selectors show every eligible Demo managed device for the signed-in account and selected workspace. Missing Demo Windows or Demo Linux while Demo Mac is visible is a release-blocking failure unless the device registry proves the missing device is intentionally offline/ineligible.
- All four canary tasks launch from the Aglit workspace on web and mobile and complete or fail with clear structured output.
- Computer Setup proves the managed browser runtime is real Chrome/Chromium and not Playwright-managed Chromium, a bundled test browser, or a Linux snap placeholder launcher; the report includes executable path, resolved realpath when available, version output, profile path, and extension connection status for Aglit AI, Codex, and Claude.
- Chat sends and receives real user and assistant turns in the same session.
- Desktop/browser/app streams are native live WebRTC, accept input on web and mobile, stay connected after stream clicks/taps, and show the right-side vertical actions box.
- For this release, the actions box is draggable. It must drag only from the visible handle, remain bounded inside the stream surface, survive viewport resize without closing the active stream, and never intercept remote click, typing, scroll, or drag gestures outside the handle.
- Remote stream input controls pass only when click/tap, typing, scroll/pan, and drag gestures change the remote desktop state on web and mobile; local UI-only focus changes do not count. Drag proof must include visual evidence while the pointer is still down showing the remote window/content already following the gesture, not only an after-release state. Persistent platform frame storage for this proof must still come from action-scoped `p1_codex_computer`/`p1_codex_browser` before/after captures, not a continuous screenshot loop.
- Demo Mac protected permission-dialog input passes only when WebRTC click/tap activates the protected macOS dialog button and the dialog dismisses or advances. Cursor movement over the button, hover state, data-channel send success, or normal app-content click proof does not count.
- Terminal opens, runs a command, and stays interactive on web and mobile.
- GitHub, Vercel, Google Docs, Gmail, and Google Sheets checks create real proof artifacts during `Integrations Sanity`.
- Google Docs, Gmail sending, and Google Sheets checks include inline screenshots of the opened Google Doc, sent email, and opened spreadsheet respectively; URL-only or ID-only proof is not sufficient for these rows.
- Primary assistant email checks cover Meridian/Merdy, Handshake/Handy, Scale AI/Scally, Capital One/Cappy, OpenAI/Opy, and xAI/Xari, and each covered assistant has response-delivery evidence, rendered image proof, task/chat session evidence, and approval-required proof for risky requests. If Gmail API token refresh is unavailable, visible CUA/browser Gmail from `allen@aglit.ai` is an acceptable send/inspect path when screenshots prove sent state and response state.
- The final summary and feature evidence include separate `GitHub PR`, `Vercel Verify`, `Google Docs`, `Gmail Send`, `Assistant Email`, and `Google Sheets` statuses. Do not collapse these into a single generic Google, email, or integrations row.
- Tool approval behavior is scoped to risky actions.
- No secret, token, OAuth credential, managed private key, or raw password is exposed.
- Chat/task inference on each Demo device uses the Aglit public model proxy. A running Grok/Codex process, a hosted follow-up click, or a session-config lock without `models_base_url` / public API token / proxy sockets is not a pass. grok.com sockets or `provider_locked_proxy_credential_missing` are a Fail. Mike Grok OAuth expiry is repaired from Dev-Box `~/.grok/auth.json` (`auth.x.ai` only), not by logging employees into grok.com.
- The final result includes the resolved Demo device label, workspace, surface, task IDs, artifact links, screenshots, and pass/fail status.

## Failure Capture

For any failure, save:

- Scoped URL, surface, resolved Demo device label, workspace, task ID, chat session ID, and timestamp. Redact volatile device/workspace identifiers when the report is meant to serve as a durable PRD artifact.
- Screenshot or recording of the failing screen.
- Browser console errors and network status for public auth, remote auth, chat send, task launch, WebRTC offer/answer, terminal, session assets, and tool approval routes.
- Device selector failures must include the open selector screenshot plus redacted network evidence for `/api/users/me/devices`, company role/device membership, workspace access, and any frontend selector filter/debug state that explains why an eligible Demo device was hidden.
- For mobile 401s: redacted evidence of cookie, CSRF, remote session token, signing key, encryption key, and bridge bootstrap state.
- Managed guest logs for desktop app startup, remote access registration, WebRTC host, terminal, and screen capture helper.
- For stream failures: viewer offer creation, host answer submission, ICE state, decoded video dimensions, frame advancement, and input routing.
- For frame-storage or thumbnail failures: prove whether the visible thumbnail came from a retained decoded WebRTC frame or an action-scoped `p1_codex_computer`/`p1_codex_browser` before/after asset. Treat periodic backend screenshot refreshes, continuous desktop frame capture, or repeated screen-capture-helper work without an explicit action as a failure.
- For Demo Mac protected permission-dialog failures: capture the visible permission prompt, clicked/tapped coordinates, before/after screenshots, decoded WebRTC continuity, input helper logs, TCC grant state for Accessibility/PostEvent/ScreenCapture when available, and whether the prompt dismissed, advanced, or ignored input.
- For chat/task failures: the target agent timeline proving whether real user and assistant turns exist.
- For model-proxy / “Aglit provider” failures: session-config router/transport, whether session `.grok-home/config.toml` has `models_base_url`, process env key presence (never values), destination IPs/hosts, `provider-routing-debug.jsonl` `hasModelProxyEnv` and `unavailableReasons`, and Mike Grok home JWT `exp` (issuer only). Distinguish a hosted `tools/execute` 401 from a grok.com bypass.
- For integration failures: created artifact IDs/URLs, approval prompts, and the safest cleanup recommendation.

## Related Skills

- `aglit-remote-qa`: web/mobile/demo/canary QA, screenshots, chat/task/stream/terminal validation.
- `aglit-managed-mac-rollout`: managed macOS Tart rollout and validation.
- `aglit-managed-windows-rollout`: managed Windows rollout and validation.
- `aglit-remote-auth-debug`: email-code auth, public API auth, remote bootstrap, and retry loops.
- `aglit-webrtc-debug`: WebRTC offer/answer, ICE, decoded frames, and input routing.
- `aglit-model-proxy-rollout`: model proxy health, trusted worker checks, proving a device is on the public proxy, and refreshing Mike Grok `auth.json` from Dev-Box `~/.grok`. Contract: `docs/model-proxy-inference-routing.md`.
