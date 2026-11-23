# New chat first-message handoff
> Readable guide: [Chat](../../.aglit/wiki/product/chat.md). This file remains the working note.


Text submission chooses its presentation before session initialization: a 360px window on floating-chat viewports and the embedded chat panel on compact viewports. The pending surface displays the submitted user turn and active state; it never fetches a provisional session or opens a second full-screen chat.

```mermaid
sequenceDiagram
  participant Composer
  participant Preview
  participant Runtime
  participant ConversationStore
  participant Chat
  Composer->>Preview: Show submitted message and active state
  Composer->>Runtime: Initialize session (focus false)
  Runtime-->>Composer: Canonical session and agent
  Composer->>ConversationStore: Seed user turn with device/workspace/agent/session scope
  Composer->>Runtime: Dispatch with stable client message ID
  Composer->>Chat: Open canonical chat with scoped initial conversation
  Composer->>Preview: Hide pending surface
  Runtime-->>ConversationStore: Acknowledge/echo original turn
```

The pending surface hands off before dispatch acknowledgement. Its submission guard remains held until dispatch settles. Empty or delayed hydration must preserve the original client message, and the authoritative echo merges by client message ID. Dispatch failures retain the retryable launch and restore the submitted draft without overwriting a newer draft.

Timeline activity and streaming/layout updates follow the end only while the viewport is already there or an existing follow animation is running. User wheel/touch input cancels that animation. Scheduled follow work rechecks the current position before scrolling, so a user who scrolls up between an update and its animation frame keeps their reading position.