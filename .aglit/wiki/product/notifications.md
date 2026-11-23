---
type: feature
title: Notifications
description: The Console and the phone tell the signed-in person when something needs them.
tags: [notifications]
---

Notifications are for attention, not a second copy of the chat. When something needs the signed-in person, the Console and the phone can show it. The stream follows that person. A request cannot pick a different user id and watch their notifications.

```mermaid
flowchart LR
  Event[Something needs you] --> Check{Is it an attention the product allows?}
  Check -->|Yes| You[Your Console and phone]
  Check -->|No| Quiet[It stays in the chat or the task]
```

Not every tool result becomes a notification. The chat still holds the full story.

## Related

- [Chat](chat.md)
- [Tasks](tasks.md)
- [Mobile](mobile.md)
