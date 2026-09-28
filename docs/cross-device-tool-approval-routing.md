# Cross-device tool approval routing

Approval decisions belong to the chat that produced the pending tool request, not the employee currently selected in the web UI. The saved open-chat descriptor (or persisted conversation context) supplies the owner device, while the pending request supplies its agent, session, and execution identifiers. Identifiers select a route; they do not grant access.

```mermaid
sequenceDiagram
    participant UI as Web or mobile chat
    participant Client as Runtime API client
    participant Proxy as Remote-access proxy
    participant Owner as Owner device runtime
    UI->>Client: Approve or reject(request ID, agent ID, session ID)
    Client->>Client: Require saved session-to-device binding
    Client->>Proxy: Decision with owner device/workspace scope
    Proxy->>Owner: Authenticated device-scoped request
    Owner->>Owner: Match pending request agent and session
    Owner-->>UI: Decision or denial
```

The client rejects a remote approval with no saved owner or explicit owner agent rather than defaulting to the selected device or employee. Recent Conversations, Task Board, and pending-chat actions pass the row, summary, or paused request agent identity with the session. The remote transport authenticates separately for the bound device and cannot borrow the selected device's encryption session. The runtime requires the requested agent and session to match the pending entry before resolving it; approve-all only iterates entries in that scope. Both approval and rejection use the same path, including after a device-selection change. Existing OpenAPI query `deviceId` and decision-body session/agent fields remain unchanged.

On an existing chat route, the selected employee is never a provisional chat owner. The authenticated, device/workspace-scoped chat read resolves the session owner before the dialog mounts. Approvals and follow-up sends prefer the matching session's persisted conversation owner over a stale selected employee or paused-request fallback. After a terminal session status, an old executing-tool record cannot keep the composer in Stop mode; the next message remains sendable. A new chat may still use the selected employee to create its initial session.

When an employee switch retains an open chat in the dock, it can preserve an existing saved session/agent/device/workspace descriptor before the exact-session chat read finishes, but only after authentication of that route's device/workspace and initial auth validation. This early handoff does not promote the saved descriptor to an authenticated owner or replace its device. Once the authenticated chat response arrives, all four identifiers must match before promoting the owner; a conflicting response fails closed. Ordinary chat reopens and attention events cannot overwrite the bound device; a missing saved or hydrated binding does not trigger a request against the selected employee. The remote proxy and owner runtime still enforce authorization independently of the locally saved descriptor.

```mermaid
sequenceDiagram
    participant UI as Open owner chat
    participant Dock as Saved chat descriptor
    participant Auth as Authenticated route scope
    UI->>Auth: Validate current owner device/workspace
    alt Matching saved session and owner before chat hydration
        UI->>Dock: Retain same descriptor when selector changes
        Note over Dock: Keep owner unpromoted until exact chat read
    else No matching saved or hydrated owner
        UI-->>UI: Do not hand off or retarget to selected device
    end
```

```mermaid
sequenceDiagram
    participant UI as Open chat composer
    participant Store as Persisted session and dock binding
    participant Runtime as Owner device runtime
    UI->>Store: Resolve existing session device and agent
    alt Owner binding exists
        Store-->>UI: Persisted owner, independent of selected employee
        UI->>Runtime: Queue or stream follow-up to owner device
        Runtime-->>UI: Delivery acknowledgement and composer reset
    else Owner binding missing
        Store-->>UI: No owner device
        UI-->>UI: Refuse remote send; retain draft
    end
```