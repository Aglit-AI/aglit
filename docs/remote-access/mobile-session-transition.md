# Mobile new-chat session publication

A newly created chat must publish its session identity before React commits the
render update. `RemoteChatPage` compares the current session ref, updates that
ref, and schedules the state value through `publishRemoteChatSessionId`. Route
replacement and the session-changed bridge notification use the returned
change decision immediately. They must not depend on side effects inside a
React state updater, which React may defer or replay.

```mermaid
sequenceDiagram
    participant Dialog as Chat dialog
    participant Page as RemoteChatPage
    participant React as React render
    participant Route as Remote route
    participant Mobile as Mobile session bridge
    Dialog->>Page: New canonical session ID
    Page->>Page: Reject conflicting concrete route updates
    Page->>Page: Compare and publish session ref
    Page->>React: Schedule session state
    Page->>Route: Replace new-chat with concrete chat
    Page->>Mobile: Notify session change
    React->>React: Commit scheduled render
```

Repeated hydration of the same session does not emit another session-change
notification. Clearing a session uses the same publication rule, while existing
concrete scoped routes continue to reject transient clears and stale sessions.
The helper changes presentation state only; it grants no device, workspace,
agent, or conversation access.

The focused regression defers render updates while checking immediate new-session
publication, duplicate hydration, and clearing. Production navigation and native
Recents acceptance remain separate from that component contract.
