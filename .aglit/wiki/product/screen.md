---
type: feature
title: The screen
description: From the Console or the phone you can see a computer's display and use it.
tags: [screen, remote, desktop]
---

Opening a computer shows its screen. You can click, type, and scroll as if you were sitting there. That picture comes from the Computer Use app on that machine. The Console and the phone are the windows. They are not a second copy of the desktop.

Remote use works when [Anywhere Access](anywhere-access.md) is on for that installation, you are signed in, and your keys match that computer. The person at the computer turns the switch on. A remote viewer cannot turn it on for them.

```mermaid
flowchart LR
  You[Console or phone] --> Picture[The screen]
  Picture --> App[Computer Use on that computer]
  App --> Display[The real display]
  You -->|click and type| App
```

Touch, a trackpad, and a mouse all have to work on these shared screens. A wide row should swipe on a phone, scroll sideways from a trackpad, and show a scrollbar you can drag with a mouse.

## Related

- [Computer Use](computer-use.md)
- [Anywhere Access](anywhere-access.md)
- [Mobile](mobile.md)
