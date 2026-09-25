# Scoped navigation authentication

Scoped document navigation uses the public worker's consolidated deny-by-default boundary before any device tunnel, bootstrap, cached fallback, or application shell. A browser-storage token is not a document-request credential: the browser must deliver a valid session cookie, or complete the existing login/session-sync flow.

```mermaid
sequenceDiagram
  participant Browser
  participant Boundary as Public authentication boundary
  participant Login as App login entry
  participant Device as Authorized device surface
  Browser->>Boundary: GET scoped document
  alt Missing or invalid request authentication
    Boundary-->>Browser: 302 no-store to /?login=1&redirectTo=original URL
    Browser->>Login: Load login entry
    Login->>Login: Validate authentication and sync host cookie
    Login-->>Browser: Return to original device/workspace route
    Browser->>Boundary: GET document with session cookie
  end
  Boundary->>Device: Dispatch only after authentication
  Device->>Device: Enforce requested scope authorization
```

Only GET HTML document navigation receives the redirect. API paths, non-document fetches, downstream failures, and authorization denials preserve their normal JSON/status contract. The redirect has no response body and retains the exact requested path/query rather than selecting a default device. Both the login Location and redirectTo are origin-relative: reverse-proxy transport origins must never become browser destinations. The login page resolves the return path against its own origin before applying destination validation. Identifiers are routing context, never credentials. The existing HomePage post-login flow validates the redirect destination and performs session sync before navigating.

## Device-switch credential ownership

Browser authentication single-flight is keyed by the client instance, encryption storage scope, and explicit device/workspace authentication scope. A browser-wide client ID alone must never coalesce authentication across devices. Starting authentication for a different scope supersedes the prior flight, whose completion cannot clear the new flight.

The manager checks captured scope after asynchronous key reads and authentication, inside the serialized credential update before key storage, and after storage before publishing session state. Crypto storage captures its destination synchronously when storage begins; an in-progress write can finish only in its original scope. A stale request returns no bootstrap and cannot publish credentials or generated-key notifications into the current device.

```mermaid
sequenceDiagram
  participant Route as Device/workspace route
  participant Auth as Authentication manager
  participant Store as Scoped credential storage
  Route->>Auth: Authenticate scope A
  Route->>Auth: Switch and authenticate scope B
  Auth->>Auth: Supersede A; start separate B request
  Auth->>Auth: Discard stale A response
  Auth->>Store: Verify B scope; persist B keys
  Store-->>Auth: Keys persisted to captured B storage key
  Auth->>Auth: Recheck B scope; publish B session
```

These ownership checks do not change server authentication or authorization.

Local product check (2026-09-16): owned background tab `694855063` on `console.aglit.app` switched the actual Chats employee selector Mike → Agle → Mike → Agle → Mike. Each selected device matched the resulting route and header; filtered authentication diagnostics recorded HTTP 200, matching stored/server encryption keys, and runtime readiness in 515, 688, 324, and 497 ms respectively (execution `e941e7c7-d431-44c0-901a-9c9d90a6f0bc`). The final Mike stream settled to a playing 1440×900 video with no missing-bootstrap error (`7df3e76f-69e4-435a-a159-9786aef3cb95`). A real reload retained the Mike route/header and resumed a playing 1440×900 video without a missing-bootstrap error (`b813bb16-e7cf-40a1-8e80-c2af42f3acf6`); the exact owned tab was then closed (`29f6c866-6bb0-4483-b487-1d57f5241253`). This is real navigation/runtime evidence, not a deterministic reproduction of overlapping authentication requests. No screenshot is claimed: concurrent browser capture metadata was inconsistent, while explicitly targeted JavaScript readback retained the owned tab and correct route.

Tasks employee selection intentionally uses the employee filter within the current device scope (`selectTaskEmployeeDevice`), so clicking its scoped-looking employee link does not exercise device authentication. Use the Chats employee selector for the device-switch gate.

## Runtime checkpoint (2026-09-08)

Unauthenticated requests to the existing `https://console.aglit.app` product origin confirmed:

- Scoped Tasks GET with HTML/document headers: `302`, empty body, `Cache-Control: no-store`, relative login Location retaining device `6274c588cc041450` and workspace `5c380cb04542b8c3a1d56ae108cd7c7d`. Inspected `/tmp/agle2194-document-headers.txt` (tool execution `b2227ed2-c3f9-468a-b521-c592c4670ce6`).
- `/api/users/me/devices` with the same HTML/document headers: `401 application/json`, missing-authentication error. Inspected `/tmp/agle2194-api-headers.txt` and `/tmp/agle2194-api-body.txt` (executions `150b3c93-51fc-4e1b-b23b-b802e1ad2425`, `55e38bb5-22c2-4029-86bc-0c0f7b6c70e1`).

A real owned browser tab also confirmed authenticated cookie access `200` versus omitted-cookie `401` (execution `0780eafa-9033-4fbd-aad6-9916d4e084cf`). The Tasks deep link rendered, but the login-entry return settled on Chats (navigation `03700f0d-4d98-468a-9704-88ce37cea889`; inspected screenshot `/session-assets/aglit-agle-agent/task-1290fb71-562f-408d-a3fe-7dffc06dc18f-7d191360-d500-49bc-84f3-d4154bde5182/browsers/694853306/screenshots/view-1788891080828.png`). HomePage now keeps its completion guard set after successful form submission/navigation, preventing the default-workspace effect from racing the intended destination. After the guard correction, the real login-entry navigation retained the Tasks destination (execution `a4383f58-022f-49fa-b9bd-ce97ffa6b9b4`). A later browser read confirmed Tasks still present, one navigation redirect, and document status 200. Inspected rendered Tasks proof: `/session-assets/aglit-agle-agent/task-1290fb71-562f-408d-a3fe-7dffc06dc18f-7d191360-d500-49bc-84f3-d4154bde5182/browsers/ext-task-1290fb71-562f-408d-a3fe-7dffc06dc18f-7d191360-d500-49bc-84f3-d4154bde5182/screenshots/view-1788891737013.png`. Sequence video and the remaining negative/production gates are still pending. The return utility's focused TypeScript check and both changed web files' formatting checks passed; no unit tests ran.

These HTTP checks are supporting evidence only. Browser verification remains pending due to shared-device saturation and the existing verification reservation. No deployment has been performed. The return utility passed its focused TypeScript check (`--types node` avoids the repository's unrelated implicit uuid type issue); the worker's focused compiler check also passed at 18:54 UTC, exit0 with an empty diagnostics log (`e3747d48-cd75-4012-b987-b7303b034d8a`, `/tmp/agle2194-worker-tscheck.log`). The temporary package-local config was removed after the check. HomePage-rooted TypeScript validation passed at 19:09 UTC with WEB_TYPECHECK_EXIT=0 (execution `f38e6819-7ec4-44b9-915a-1bca48c1983a`); its temporary config was removed. At 19:09 UTC device CPU was 91.2%; active workloads included the packaged runtime, Python, Terminal, WindowServer, and a clang build. No additional browser tab or recording was started. Remaining verification stays pending for a free shared-device verification window: unauthorized-scope denial, original alternate-device metadata, and recorded invalid-session/login/exact-return sequence. Production unauthenticated acceptance additionally requires explicit deployment authorization after local gates pass. Do not treat API generation as type checking. Reload retained the Tasks route but showed `Some employee tasks could not be loaded` in inspected screenshot `view-1788891966117.png` (browser execution `47b27270-8423-4192-ac35-80e182aae225`). Public API and all-source error-log tools returned zero entries (`7078135a-9583-4be5-aab7-53215aae79db`, `f2b6fca0-d479-42e7-bc5f-6b0d8c26191c`); this does not establish the cause. The next product check must capture the failing task request/status on an owned tab and verify the settled refreshed page. Both owned verification tabs and temporary terminals were closed.

Production check at 2026-09-08 18:34 UTC still returned `401 application/json` and the original Missing authentication body for an unauthenticated scoped HTML document. Inspected `/tmp/agle2194-prod-document-headers.txt` and `/tmp/agle2194-prod-document-body.txt` (executions `b282624a-d51f-43ef-8bd9-36124355866c`, `85e1123c-c014-4e02-8051-4a0c4e275e63`). Production acceptance has failed; the local change has not been deployed.

Invalid-session check at 18:38 UTC: local scoped document GET with a deliberately invalid `aglit_session_id` returned an empty `302`, `no-store`, and the exact relative Tasks return path. Inspected `/tmp/agle2194-invalid-cookie-headers.txt` (execution `59d2c1c8-766c-474c-b1ca-6ddacecb77e7`). This verifies invalid-cookie denial/redirect, not a complete interactive expired-session login sequence.

At 18:44–18:47 UTC, the local task-data failure was no longer present: an actual document reload reported `type: reload`, HTTP 200, unchanged Tasks route, no error banner, and rendered current task cards. Fresh inspected proof is `/session-assets/aglit-agle-agent/task-1290fb71-562f-408d-a3fe-7dffc06dc18f-7d191360-d500-49bc-84f3-d4154bde5182/browsers/ext-task-1290fb71-562f-408d-a3fe-7dffc06dc18f-7d191360-d500-49bc-84f3-d4154bde5182/screenshots/view-1788893117558.png` (execution `6b49952e-0713-4164-b93a-4278c1296bc1`). No separate task-data code change was made in this task.

Authenticated production Tasks navigation also passed: document200, Tasks content, no task-load error, correct device/workspace (`465b2f3f-7f5d-4a7d-8aad-35fa87c333dc`). Inspected production proof is the same scoped screenshot directory's `view-1788893221919.png` (`1e319a7e-4d93-446d-ac15-6966e1abd590`). This does not resolve the unauthenticated production401 failing gate above. Owned tab694853515 was closed after proof.

## Browser transport checkpoint (19:14 UTC)

The background verification open returned tab `694853520`, but its deferred result (`5a3cdd66-1161-43f4-8c52-ed5047a279ca`) associated target and proof with a different task session. That proof was not used. An explicitly targeted view then failed with `Native host request timeout` (`d86ca71e-baa7-4797-aa1e-3f9994a37bc2`); an explicitly targeted unauthorized-scope fetch failed before yielding response evidence with `Native messaging timeout` (`252cfe51-be66-4896-b7b1-9e8aad90e2a8`). The scope check is still unverified. Coordinator messaging also failed with `The task continuation is already owned by another provider or expired lease`. Resume the existing tab only after canonical browser transport/session ownership is healthy; do not consume the other task's proof or bypass background targeting. No acceptance todo was completed or cancelled.

## Pending real-product acceptance

Verify authenticated refresh and deep-link entry, missing/expired-cookie login return to the same device/workspace, unauthenticated API 401 JSON (including HTML Accept), unauthorized scope 403, and absence of scoped shell/metadata/tunnel access before authentication. Inspect browser cookie delivery without exposing credentials. Investigate the reported alternate device metadata independently of the return URL. Capture fresh browser proof plus corresponding runtime responses on local and production surfaces before marking the task complete.
