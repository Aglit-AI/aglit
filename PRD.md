# Managed Device Canary QA

Use this runbook for every demo/canary managed device before a release is considered healthy. It is the single source of truth for remote-access launch QA across web, mobile, and managed desktop surfaces.

## Goal

Keep web, mobile, and desktop remote-access flows production-parity in local dev and production. The release canary must run against production web and the production mobile app path first. If production fails, start local dev for the desktop app and mobile app only to debug and isolate the issue; a local-dev pass does not replace the production canary.

## Product Invariants

- Public remote-access routes use the stable device alias shape: `/devices/:deviceId/workspaces/:workspaceId/...`.
- Public and local-dev API calls go through `/remote-access/api/*` for device-scoped data and actions.
- User-global data stays on the public API surface, for example `/api/users/me/devices`; do not proxy it through remote access.
- Generated typed runtime/public clients are preferred over hand-built frontend URLs.
- Do not surface `agentId` in scoped web URLs. Agent identity must travel through explicit API/tool parameters and typed route/runtime inputs.
- Before auth, static HTML and public bootstraps must not expose `deviceId`, `workspaceId`, agent IDs, runtime access globals, device lists, or debug bootstrap globals.
- Before auth, the only allowed vanity metadata is company logo/icon URL, brand colors, and allowed email hint/patterns.
- After auth, the runtime API hook resolves agent/workspace/device context. Chat pages should not infer provider or domain metadata in the frontend.
- Browser/web chat views keep the normal chat shell and sidebar for new chats, existing chats, task progress, tool approvals, and stream side panels.
- Mobile embedded desktop and terminal routes are full-screen surfaces with no sidebar. Native mobile must supply auth/session material through the mobile bridge before streams open.
- Cookie-backed mobile public auth must include a real `Cookie: aglit_session_id=...` header plus CSRF when calling public APIs from React Native. `x-aglit-public-chat-session` alone is not enough for every public API route.
- Desktop and app stream controls must be fixed and predictable on small screens. The action bar must be fixed on the right side of the stream and stack actions vertically downward. Do not ship a floating or draggable action dock unless the product explicitly asks for it.
- WebRTC live streams are the default for browser, app, desktop, and terminal surfaces. Frame fallback is only for dead sessions or explicit audit/history viewing.

## Targets

- Demo Mac managed device through the stable Anywhere Access device alias URL.
- Demo Windows managed device through the stable Anywhere Access device alias URL.
- Demo Linux managed device through the stable Anywhere Access device alias URL when available.
- Web browser coverage for every managed device.
- Mobile app or simulator cold-start coverage for every managed device. Do not count a warm simulator/browser state as an E2E pass.

## Entry Paths

Production is the required target for both web and mobile canary runs. Use local dev only after a production issue is observed and the next step is debugging.

### Web

1. Open the stable scoped workspace route:
   - `https://aglit.aglit.ai/devices/<deviceId>/workspaces/<workspaceId>/chats`
2. Sign in with the normal web login flow when needed.
3. Select the `Aglit` workspace from the web workspace UI. Do not launch tasks from a hand-built URL, raw tunnel hostname, or internal quick-tunnel address.
4. Verify the page shows the expected device, workspace name, agents, and task list before starting the canary.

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
| Task launch | Tasks launch from the Aglit workspace UI and create a real chat/task session. | Same task launch works from mobile without remount loops or stale session fallback. | Chat session ID, task ID, and screenshot after task progress starts. |
| Chat response/streaming | User turn, assistant progress, and assistant result appear in the same session; no repeated remount, loading loop, duplicate message, or flicker. | Same behavior in the mobile chat shell; route does not rehydrate to new-chat unexpectedly. | Screenshot or recording plus timeline evidence showing real user/assistant turns. |
| Desktop/app stream | WebRTC is active; a `video` element has `srcObject`, non-zero `videoWidth`/`videoHeight`, and advancing `currentTime`; stream clicks affect the remote desktop/app without disconnecting; the action bar is fixed on the right and stacks downward vertically. | Full-screen, landscape desktop/app stream with no sidebar, no cropped live video, touch-safe controls fixed on the right, and no 401 after auth bridge. | Screenshot plus decoded video dimensions, ICE state, click/input proof, and action-bar placement proof. |
| Browser tool | Browser automation runs through the remote session and leaves user-visible proof in the same browser context. | Mobile can view task progress and proof without forcing a separate unaudited session. | Screenshot, tab/window ID, and tool result metadata. |
| Terminal stream | Terminal opens, accepts `pwd` or `date`, shows output, keeps focus, and remains interactive. | Full-screen terminal opens, keyboard input works, output appears, and controls do not overlap after resize or rotation. | Screenshot plus command and output. |
| Tool approvals | Risky tools show approval cards with backend metadata (`displayName`, `actionLabel`, `appIcon`, `toolReason`) and approve/deny completes. | Same metadata and actions render in mobile layout with no clipped buttons. | Screenshot of approval card plus approve/deny result. |
| Computer setup | Verifies or installs Aglit AI, Codex, and Claude Chrome extensions and desktop apps; does not reinstall present apps without reason. | Mobile can monitor setup progress and final evidence. | Installed-state screenshots or structured app/extension inventory. |
| Account login | Uses managed-device account credentials restored from Secret Manager into `packages/managed-devices/secrets`; starts with `allen@aglit.ai`; verifies Google, GitHub, and Vercel login state without exposing secrets. | Mobile can monitor login progress and proof without exposing credentials. | Redacted login-state proof for Google, GitHub, and Vercel. |
| GitHub integration | Creates or submits a low-risk PR with a unique canary marker. | Mobile can open/view the resulting PR link. | PR URL and screenshot. |
| Vercel integration | Starts or deploys a tiny canary app and verifies the page loads. | Mobile can open/view the deployed app proof. | Deployment URL and screenshot. |
| Google Docs | Creates a document with headings, bullets, table content, bold/italic formatting, and an embedded or attached image. | Mobile can open/view the created document proof. | Doc URL and screenshot. |
| Gmail | Sends a message from `allen@aglit.ai` to `allen@aglit.ai` with formatted content and an attachment or image. | Mobile can open/view sent-message proof. | Gmail message ID or screenshot with attachment evidence. |
| Google Sheets | Creates a sheet with multiple sections or tabs, formulas, formatting, and a chart or summary table. | Mobile can open/view the created sheet proof. | Sheet URL and screenshot. |
| Assets/HMR | Local `app.localhost:8788` serves public worker routes and correct MIME types for `/remote-access/assets/*`, `/devices/assets/*`, JS, CSS, and fonts. | Mobile static shell assets load from remote asset routes without HTML-as-JS failures. | Network status or verification JSON. |

## Ordered Canary Tasks

Run these tasks in order from the Aglit workspace task list on web, then repeat launch/monitoring from mobile. Each task must open a real chat/task session, show progress in the chat UI, and finish with a visible result.

1. `Smoke Test` (`aglit-smoke-test-on-demand`)
   - Verifies desktop, browser, and terminal tools are wired correctly.
   - Must prove desktop inspection works through the remote session.
   - Must prove browser automation works through the remote session.
   - Must prove terminal opens, accepts a command such as `pwd` or `date`, and shows output.
   - Must verify WebRTC stream health: a live video element has `srcObject`, non-zero decoded dimensions, and advancing time or frames.

2. `Computer Setup` (`aglit-computer-setup-on-demand`)
   - Verifies or installs the Aglit AI, Codex, and Claude Chrome extensions.
   - Verifies or installs the Aglit AI, Codex App, and Claude App desktop apps.
   - Must use computer/browser evidence to show installed state.
   - Must not reinstall already-present apps or extensions without a clear reason.

3. `Account Login` (`aglit-account-login-on-demand`)
   - Uses managed-device account credentials restored into the gitignored managed-devices package secret tree.
   - Starts with `allen@aglit.ai`.
   - Must verify Google, GitHub, and Vercel login state.
   - Must complete Google Workspace OAuth consent for Gmail, Docs, Sheets, Drive, and related canary scopes when missing.
   - Must not print, expose, or persist raw passwords, cookies, tokens, or private keys in task output.

4. `Integrations Sanity` (`aglit-integrations-sanity-on-demand`)
   - Verifies task launch and core integrations after setup and login have passed.
   - Must create or submit a low-risk GitHub PR with a unique canary marker.
   - Must start or deploy a tiny Vercel canary app and verify its page loads.
   - Must create a Google Doc with headings, bullets, table content, bold/italic formatting, and an embedded or attached image.
   - Must send a Gmail message from `allen@aglit.ai` to `allen@aglit.ai` with formatted content and an attachment or image.
   - Must create a Google Sheet with multiple sections or tabs, formulas, formatting, and a chart or summary table.
   - Must return links or stable artifact identifiers for every created artifact.

## Managed Account Credentials And Google OAuth

Managed account credentials are part of managed-device setup, not ad hoc test input. The credential source must be the same trust boundary as the managed-device private key:

- Primary source: Google Secret Manager in the same GCP project used by `scripts/deploy/managed-device-identity-secrets.mjs`.
- Private key secret: `aglit-managed-device-identity-<deviceId>`.
- Account credential secret: `aglit-managed-device-accounts-<deviceId>`.
- Local restored private key source: `packages/managed-devices/secrets/identities/<deviceId>/app-rsa-key.pem`.
- Local restored account source: `packages/managed-devices/secrets/accounts/<deviceId>/accounts.json`.
- `packages/managed-devices/secrets/` is gitignored. Use `pnpm --filter @aglit-ai/managed-devices run secrets:restore:canary` to restore local copies from Secret Manager.
- The initial required account is `allen@aglit.ai`.
- The account credential payload may include provider entries for `google`, `github`, and `vercel`, but task output must only show redacted presence/status. Never print raw passwords, cookies, refresh tokens, access tokens, managed private keys, or full secret payloads.
- If the account credential is missing, stale, MFA-blocked, CAPTCHA-blocked, or requires a new external approval, the task must stop and report the blocker with the expected secret/local path.

Google browser login is not enough for the integration canary. The `Account Login` task must also ensure the local desktop OAuth session has the scopes required by Gmail, Docs, Sheets, and Drive-backed proof:

1. Resolve the current managed `deviceId`, then read the account credential for `allen@aglit.ai` from the managed account secret or restored package-local account file.
2. Sign in to Google visibly in the managed browser profile as `allen@aglit.ai`.
3. Generate a Google OAuth consent URL from the desktop runtime, preferably through SDK IPC. Use `GET /oauth/google/auth-url` for the default full workspace scope set, or pass explicit `scopes` if debugging a narrower mailbox flow.
4. Open the returned `authUrl` in the same managed browser profile, select `allen@aglit.ai`, and approve consent for the requested scopes.
5. Required full workspace scopes are: `openid`, `userinfo.profile`, `userinfo.email`, `drive`, `drive.file`, `documents`, `spreadsheets`, `presentations`, `gmail.modify`, and `gmail.send`.
6. For mailbox-specific debugging, generate `GET /oauth/google/auth-url?scopes=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fgmail.modify%2Chttps%3A%2F%2Fwww.googleapis.com%2Fauth%2Fgmail.send`, then verify with `GET /oauth/google/mailbox-status?email=demo%40example.com&scopes=<same-scope-query>`.
7. Treat OAuth as complete only when the desktop OAuth store has an active Google session for `allen@aglit.ai` with the required scopes and the Google Docs, Gmail, and Google Sheets tools can run without prompting for additional Google permission.
8. If Google shows an expected consent or additional-access screen for the demo account, continue through it. Stop only for missing credentials, MFA, CAPTCHA, admin block, or a consent screen for the wrong account.

## Web Stream Checks

During the ordered tasks, open the desktop stream from the same scoped web session and verify:

- WebRTC is the active live path, not stale frame fallback.
- At least one `video` element has `srcObject`, non-zero `videoWidth`/`videoHeight`, and advancing `currentTime`.
- Remote mouse movement and clicks affect the desktop.
- Clicking inside the desktop or app stream does not disconnect WebRTC, remount the stream, drop to frame fallback, or reset the chat/task session.
- The action bar is fixed to the right side of the stream and stacks controls vertically downward.
- A floating or draggable action bar is a failure unless that behavior is explicitly part of the release being tested.
- The stream does not flicker, repeatedly remount, swap between unrelated sessions, or flash blank frames during task launch and tool approval.
- The chat page remains stable while a task is sending messages, streaming progress, or waiting for approval.

## Mobile Stream Checks

During the ordered tasks, open desktop and terminal streams from the mobile app and verify:

- Native bridge auth completes before protected stream/session calls.
- No post-auth 401 appears for `/remote-access/api/auth`, chat auth, WebRTC offer/answer, terminal, or session asset routes.
- Desktop/app stream is full-screen, landscape, no sidebar, no cropped live video, and no controls overlapping the stream.
- Tapping or clicking inside the stream does not disconnect WebRTC, remount the stream, drop to frame fallback, or reset the chat/task session.
- The action bar is fixed to the right side of the stream and stacks controls vertically downward; a floating or draggable action bar is a failure unless explicitly requested for that release.
- Terminal stream is full-screen, accepts keyboard input, shows output, and keeps controls visible after resize or rotation.
- Mobile and web can view the same stream concurrently when validating concurrent viewers.

## Terminal Checks

The terminal check must happen from the same managed device on both web and mobile:

- Open the terminal surface.
- Run `pwd` or `date`.
- Verify output appears, input remains focused, and the terminal stays interactive.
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
- `web-terminal-stream-sidebar.png`: web terminal stream with shell/sidebar behavior as designed.
- `mobile-desktop-fullscreen.png`: mobile full-screen desktop stream, no sidebar, fixed right-side vertical action bar.
- `mobile-app-stream-fullscreen.png`: mobile full-screen app stream, no sidebar, click/no-disconnect proof, fixed right-side vertical action bar.
- `mobile-terminal-fullscreen.png`: mobile full-screen terminal stream, no sidebar.
- `desktop-app-chat-tool-approval.png`: desktop app chat page with tool approval metadata.

## Final Table Artifact

Every managed-device canary report must end with concise markdown tables and must also produce a local HTML report. Split the report into a web table grouped by managed-device OS, then separate mobile sections for iOS and Android. Use `Pass`, `Fail`, `Blocked`, or `Not verified` in status cells.

The summary table must include network errors explicitly. Do not hide HTTP failures, console errors, WebRTC offer/answer failures, terminal route failures, stale-tunnel responses, or model-dispatch errors in prose only.

### Web Summary By OS

Use one row per managed-device OS in the web section. If more than one device exists for the same OS, add one row per device and keep the `OS` value explicit.

| OS | Device | Auth | Tasks | Desktop | Browser | WebRTC | Terminal | Accounts Logged In | GitHub | Google | Vercel | Network Errors | Result | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| macOS | Demo Mac `<deviceId>` | Not verified | Not verified | Not verified | Not verified | Not verified | Not verified | Not verified | Not verified | Not verified | Not verified | Not captured | Not verified | Add decoded stream dimensions, concrete failure reason, and links to the inline evidence rows. |
| Windows | Demo Windows `<deviceId>` | Not verified | Not verified | Not verified | Not verified | Not verified | Not verified | Not verified | Not verified | Not verified | Not verified | Not captured | Not verified | Add decoded stream dimensions, concrete failure reason, and links to the inline evidence rows. |
| Linux | Demo Linux `<deviceId>` | Not verified | Not verified | Not verified | Not verified | Not verified | Not verified | Not verified | Not verified | Not verified | Not verified | Not captured | Not verified | Add decoded stream dimensions, concrete failure reason, and links to the inline evidence rows. |

### iOS Summary

Use one row per iOS device or simulator tested. The iOS section must cover cold app launch, native auth restore, scoped workspace bootstrap, chat, desktop/app stream, terminal, task launch, and provider/integration proof when applicable.

| Device | iOS Version | Auth | Tasks | Desktop | Browser | WebRTC | Terminal | Accounts Logged In | GitHub | Google | Vercel | Network Errors | Result | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| iPhone/iPad `<device-or-simulator>` | `<version>` | Not verified | Not verified | Not verified | Not verified | Not verified | Not verified | Not verified | Not verified | Not verified | Not verified | Not captured | Not verified | Add recording/screenshot paths, bridge auth state, and redacted 401/auth details. |

### Android Summary

Use one row per Android device or emulator tested. The Android section must cover cold app launch, native auth restore, scoped workspace bootstrap, chat, desktop/app stream, terminal, task launch, and provider/integration proof when applicable.

| Device | Android Version | Auth | Tasks | Desktop | Browser | WebRTC | Terminal | Accounts Logged In | GitHub | Google | Vercel | Network Errors | Result | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Android `<device-or-emulator>` | `<version>` | Not verified | Not verified | Not verified | Not verified | Not verified | Not verified | Not verified | Not verified | Not verified | Not verified | Not captured | Not verified | Add recording/screenshot paths, bridge auth state, and redacted 401/auth details. |

Then include feature evidence tables with the expected behavior, actual behavior, inline screenshots, network/console errors, and result for each core feature checked. Group evidence under `Web`, `iOS`, and `Android` headings. Screenshot proof must be inline in the rendered report, not path-only. In markdown reports, use image syntax such as `![Demo Mac terminal](./docs/remote-access/screenshots/<file>.png)` in the `Inline Proof` column. In HTML reports, render the image directly with an `<img>` tag or equivalent, and include the path as a caption or link below the image.

| Platform | OS / Version | Device | Feature | Expected | Actual | Inline Proof | Network / Console Errors | Result |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Web | macOS | `<deviceId>` | Desktop/app stream | WebRTC video has `srcObject`, non-zero decoded dimensions, advancing time, click/input works without disconnecting, and the action bar is fixed on the right in a vertical stack. | `<observed behavior>` | `![screenshot](./docs/remote-access/screenshots/<file>.png)` plus verification JSON link when available | `None observed`, `Not captured`, or concrete redacted error/status list | Pass/Fail/Blocked/Not verified |

For every report, create an HTML artifact under `docs/remote-access/` named `canary-report-<timestamp-or-scope>.html` or a similarly specific filename. The HTML report must contain the same web-by-OS, iOS, Android, and feature evidence tables as the markdown result, with screenshots shown inline beside the relevant rows. It must include a compact network error section or column showing the request URL/path, status code, platform, timestamp, and redacted error body for every captured failure.

After generating the HTML report, open it for review:

- macOS: `open /absolute/path/to/docs/remote-access/canary-report-<timestamp-or-scope>.html`
- Linux: `xdg-open /absolute/path/to/docs/remote-access/canary-report-<timestamp-or-scope>.html` when a desktop session is available; otherwise print the absolute path.
- CI/headless: print the absolute path and attach inline screenshots in the chat response or generated artifact.

## Pass Criteria

Each managed device passes only when:

- All four canary tasks launch from the Aglit workspace on web and mobile and complete or fail with clear structured output.
- Chat sends and receives real user and assistant turns in the same session.
- Desktop/app streams are live WebRTC, accept input on web and mobile, stay connected after stream clicks/taps, and show the fixed right-side vertical action bar.
- Terminal opens, runs a command, and stays interactive on web and mobile.
- GitHub, Vercel, Google Docs, Gmail, and Google Sheets checks create real proof artifacts during `Integrations Sanity`.
- Tool approval behavior is scoped to risky actions.
- No secret, token, OAuth credential, managed private key, or raw password is exposed.
- The final result includes the device ID, workspace ID, surface, task IDs, artifact links, screenshots, and pass/fail status.

## Failure Capture

For any failure, save:

- Scoped URL, surface, device ID, workspace ID, task ID, chat session ID, and timestamp.
- Screenshot or recording of the failing screen.
- Browser console errors and network status for public auth, remote auth, chat send, task launch, WebRTC offer/answer, terminal, session assets, and tool approval routes.
- For mobile 401s: redacted evidence of cookie, CSRF, remote session token, signing key, encryption key, and bridge bootstrap state.
- Managed guest logs for desktop app startup, remote access registration, WebRTC host, terminal, and screen capture helper.
- For stream failures: viewer offer creation, host answer submission, ICE state, decoded video dimensions, frame advancement, and input routing.
- For chat/task failures: the target agent timeline proving whether real user and assistant turns exist.
- For integration failures: created artifact IDs/URLs, approval prompts, and the safest cleanup recommendation.

## Local Prod-Parity Setup

- Use this section only for debugging after a production web or mobile canary failure.
- Start or reuse the normal local stack with `pnpm run dev` or the existing `aglit-dev` tmux session.
- For desktop-app debugging, start or reuse the desktop dev runtime with the smallest relevant desktop command or existing `aglit-dev` pane.
- For mobile-app debugging, rebuild/restart the mobile dev client when native auth, keychain, URL handling, bridge, or native module behavior is part of the failure.
- Use `http://app.localhost:8788/devices/:deviceId/workspaces/:workspaceId/...` for validation, not raw tunnel hostnames.
- Local dev should route `/devices/*`, `/remote-access/*`, `/api/*`, and `/auth/*` through the public API worker so it matches prod routing.
- Record local findings as debugging evidence, then retest the same web/mobile path in production before marking a canary pass.
- Rebuild and sync remote app assets after renderer changes:

```bash
pnpm --filter @aglit-ai/desktop-app run build:ui:dev
node packages/public-api/scripts/copy-chat-dist.cjs --dev
pnpm --filter @aglit-ai/desktop-app run build:ui
node packages/public-api/scripts/copy-chat-dist.cjs
```

## Related Skills

- `aglit-remote-qa`: web/mobile/demo/canary QA, screenshots, chat/task/stream/terminal validation.
- `aglit-managed-mac-rollout`: managed macOS Tart rollout and validation.
- `aglit-managed-windows-rollout`: managed Windows rollout and validation.
- `aglit-remote-auth-debug`: email-code auth, public API auth, remote bootstrap, and retry loops.
- `aglit-webrtc-debug`: WebRTC offer/answer, ICE, decoded frames, and input routing.
- `aglit-model-proxy-rollout`: model proxy health and trusted worker checks.
