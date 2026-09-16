# Mobile notification navigation and actions

Speech notifications use `<Agent> says (<TASK-ID>)` when a public ticket exists;
reply notifications use `<Agent> replied`. Resolve the sender name from the
code-owned agent in the event's workspace, including employees who are not the
workspace's primary assistant. A progress emitter may omit its display-name hint;
that must not replace an available scoped employee name with application branding.
The speech/reply text remains the body and existing
session-scoped proof remains attached. Task-status completion notifications retain
their separate `finished task` convention. Speech deduplication includes its content
rather than reserving the entire task's completion key.

The title changes passed focused source syntax checks; actual notification delivery
and mobile presentation remain pending runtime validation and deployment.

Mobile notification taps and native action buttons use two deliberately separate paths.

```mermaid
sequenceDiagram
  participant OS as iOS / Android
  participant App as Mobile app
  participant API as Public API worker
  participant Notify as Notification capability worker
  participant Desktop as Scoped desktop runtime

  OS->>App: Tap notification
  App->>App: Decrypt payload and restore device session
  App->>App: Render notification snapshot immediately
  App->>API: Open canonical device/workspace/chat route
  API->>Desktop: Authenticated scoped chat request
  Desktop-->>App: Persisted session timeline

  OS->>API: Reply / Approve / Reject with one-time capability (app.aglit.ai)
  API->>Notify: Exact-path service binding
  Notify->>Notify: Validate request shape and device routing scope
  Notify->>Desktop: Worker-signed request + opaque capability
  Desktop->>Desktop: Validate capability action/session/device scope
  Desktop-->>OS: Metadata-free success or failure
```

The notification-action route is an explicit, metadata-free capability exception. Its public URL
remains on `app.aglit.ai` so mobile auth and cookie origin never change. The Public API delegates
only the two exact notification paths through a Cloudflare service binding to the isolated
notification capability worker. That worker accepts only the documented capability operations,
requires a short-lived bearer capability and idempotency key, routes by the notification's
`deviceId`, and returns only the action result. Neither public worker can approve an action itself:
the notification worker signs the upstream request for the consolidated desktop gate, and the
desktop validates the opaque credential against its stored action, session, workspace, device, and
tool scope before any side effect.

For chat navigation, the native app uses the notification's explicit `deviceId`, `workspaceId`,
`sessionId`, and `agentId`. It injects the actual notification title/body as a temporary session
snapshot so the user never remains behind an indefinite “Opening chat” overlay while remote auth
and persisted history recover. The snapshot is replaced by the real timeline through the normal
device-scoped runtime path.

Input-needed notifications expose only the native `Reply` text action. Tapping the notification
body opens the exact scoped chat, so a redundant `View Session` action is intentionally omitted.
This keeps the compact iOS action presentation readable and lets the operating system render its
native monochrome controls without an oversized two-action sheet.

Completed-task notifications use the same scoped native `Reply` text action. The encrypted
notification payload carries a short-lived, one-time capability limited to that task session;
submitting the reply persists the user's follow-up, queues it for the existing session, and resumes
the session when it is paused. Plain chat-completion notifications remain non-actionable.

Notification attribution comes from the persisted owner of the session that produced the event.
A task's assigned agent is a fallback only, because delegated task records can continue to
reference the parent/orchestrating agent after a specialist session has been launched.

## Managed physical-iPhone bridge

Managed macOS hosts with a USB iPhone use two host services with different privilege boundaries:

```mermaid
flowchart LR
  VM[Managed guest VM] -->|token-authenticated HTTP<br/>192.168.64.1:51873| Bridge[User LaunchAgent<br/>host iOS bridge]
  Bridge -->|localhost<br/>127.0.0.1:49151| Tunnel[Root LaunchDaemon<br/>pymobiledevice3 tunneld]
  Tunnel -->|USB RemoteXPC| Phone[Physical iPhone]
```

`ai.aglit.ios-tunneld` is installed once as a root-owned system LaunchDaemon because iOS 17+
RemoteXPC tunnel creation requires root. It binds only to loopback, runs in the foreground under
launchd, and uses `RunAtLoad` plus `KeepAlive`; normal deploys and QA must never prompt for sudo.
The existing `ai.aglit.host-ios-bridge` and watchdog remain user LaunchAgents. They are the only
services exposed to the guest VM, and the bridge retains its token-authenticated host-only binding.

The managed Mac deploy verifies both the system tunneld service and bridge health before preserving
an existing runtime-only installation. If tunneld is missing, deployment attempts the idempotent
installer through non-interactive sudo. A host without prior root provisioning fails closed with
the exact one-time bootstrap command instead of silently leaving screenshots and notification
actions unavailable.
