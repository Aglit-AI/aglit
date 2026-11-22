# Tool approval visual context

Approval-gated tools use one deny-by-default visual-context boundary in the desktop API before a pending approval is persisted, rendered, or relayed to notifications.

## Contract

Every action that crosses the configured approval threshold must provide one of these proof sources:

1. A canonical browser or desktop pre-action preview resolved for the same agent session. The preview must identify the live stream and the exact tab or window, and the action must be a supported visible interaction such as click, type, key, scroll, select, or tap.
2. An explicit `x_aglit_ai_tool_approval_image` that resolves to an existing `/session-assets/<employeeId>/<sessionId>/...` image in the exact executing agent/session scope.

Explicit approval images must be recent, decodable, at least 32 by 32 pixels, and contain meaningful visual variation rather than an effectively solid frame of any color. Agents should attach an image only when its exact session-scoped URI is already available; they must not invent, reconstruct, search for, or create one just for approval. Global `/session-assets/sessions/...` references, cross-agent references, missing files, stale files, future-dated files, and invalid images are discarded as optional context. The normal approval still appears and remains actionable without the image.

Deployment/release and completed-form submission approvals always rely on the explicit image path so the captured app/build state or completed form values can be shown above the standard approval preview. Other opaque actions also require explicit proof whenever no canonical browser/desktop target is available.

## Flow

```mermaid
sequenceDiagram
    participant Agent
    participant Gate as Desktop approval gate
    participant Streams as Live stream registry
    participant Assets as Session asset store
    participant UI as Web/Desktop/Mobile UI
    participant Push as Native notification relay

    Agent->>Gate: Approval-gated tool request
    Gate->>Streams: Resolve agent/session stream + tab/window
    alt Exact browser/desktop action preview exists
        Streams-->>Gate: Canonical visual context
    else No canonical visual context
        Gate->>Assets: Validate explicit scoped image
        Assets-->>Gate: Recent, decodable, nonblank image or rejection
    end
    Gate->>Gate: Deny request if neither proof source is valid
    Gate-->>UI: Pending approval with scoped proof metadata
    Gate-->>Push: Approval notification with same scoped proof
    UI-->>Gate: Approve or reject
    Gate->>Gate: Persist one authoritative decision
    par Resume original execution owner
        Gate-->>Agent: Deliver decision to paused tool call
    and Release same-session dependencies
        Gate-->>Agent: Deliver same decision to every blocked waiter
    end
```

An approval ID can have more than one in-process waiter. The original tool call is the execution
owner; later calls in the same session can wait on that approval as dependencies. Resolution is a
fan-out event: every registered waiter receives the same authoritative decision, while only the
execution owner runs the approved tool. Aborting or cleaning up one waiter must not unregister any
other waiter for that approval.

## Presentation

The approval dialog presents the tool identity, reason, primary preview, and only the approval controls needed for the action. It does not add a redundant “Approval Actions” heading. When an explicit approval image exists, it appears above the standard request/stream preview and its agent/session-scoped URI is preserved end to end.

When a tool has already returned a URI for the exact resource the user is being asked to act on, include `x_aglit_ai_approval_resource: { uri, label }` in the approval-gated call. Copy the returned `/session-resources/...` or `/session-assets/...` URI exactly, including any device selector, and use a short descriptive label such as “Review completed form.” Do not fabricate a URI or substitute an unrelated resource. The link beside the tool reason lets the user inspect the resource under the existing access checks; it neither approves the call nor replaces required visual proof. Audit, when available, is a separate expand control for saved tool evidence.

Native notifications use `<Agent> needs approval (<TASK-ID>)`, keep the approval request in the decrypted body, and expose only `Approve` and `Reject`. Before push delivery, the desktop runtime renders a notification-sized image from the same canonical approval presentation fields. When an exact-session browser or desktop pre-action frame is available, the rendered card embeds that frame; otherwise it renders the request shell without invented visual context. The generated card is persisted under the same agent/session scope and uses the existing per-device encrypted rich-media relay.

The notification image is a headless-browser screenshot of the rendered approval content. Terminal requests reuse the same `TerminalActionTimelinePreview` React body as the chat preview, rather than synthesizing a separate terminal drawing. The screenshot uses a content-sized canvas so multiline commands and available output remain visible; the target and backend-provided reason sit beside the same request metadata. An exact-session proof frame is embedded only after its scoped asset URI passes validation. `sensitive_text` requests omit the command, output, and source frame from notification media; explicit approval images are also omitted from pending approval metadata. Image capture is best-effort: failure does not change the persisted approval decision or available Approve/Reject controls.

The pending approval and its waiter are registered before notification image capture. Push delivery waits at most three seconds for the visual frame and screenshot together, then sends redacted text-only approval content when capture fails or misses the deadline. The underlying browser work retains its own launch/content/screenshot deadlines and may finish later without delaying the notification.

Push registration is fail-closed on one verified encryption identity. The mobile app derives the public key from the private key, writes that private key to the notification extension's native key store, reads it back, and verifies the derived key again before registering the public key. A mismatch prevents registration instead of silently producing generic privacy-envelope notifications.

## Regression coverage

Focused policy coverage verifies canonical browser/desktop target requirements, exact agent/session URI matching, rejection of global and cross-agent scope, freshness, image decoding, minimum dimensions, and nonblank pixels. Product E2E validation must additionally prove:

- a browser or desktop action reaches approval using its real pre-action preview;
- an opaque terminal/deploy action without an image is rejected before presentation;
- the same action with a valid exact-session image renders that image in web/mobile approval UI and native notification media;
- approving and rejecting resume or stop the exact persisted tool execution.
- concurrent execution-owner and dependency waiters both receive one approval decision without
  duplicating or orphaning the approved tool execution.
