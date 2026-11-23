---
type: feature
title: Computer Use
description: The desktop app where an employee uses the signed-in computer and its browser.
tags: [desktop, computer-use, browser]
---

Computer Use is the Electron desktop app. An employee chat on that computer can use the screen, the keyboard, and a connected browser once the person has granted those permissions. The embedded API on the same app is what tools call. The public installer starts this app during setup, and `aglit ui` opens it again later.

`packages/desktop-app` owns the app and that API. Shared screens, including this project Wiki, live in `packages/runtime-ui`.

Browser control is a separate permission from screen capture. Browser setup checks screen capture and input first, then connects the Chrome extension. A missing browser permission is reported; the app does not grant it by itself.

Computer Use is not the Host app. Host manages mini computers on the physical machine. Computer Use is the employee runtime on a computer. The [CLI](cli.md) is the terminal entry to both setup and this app.

```mermaid
flowchart LR
  Person[Person on the computer] --> Desktop[Computer Use]
  Desktop --> API[Embedded API]
  Chat[Employee chat] --> API
  API --> Screen[Screen and input]
  API --> Browser[Browser extension]
```

## Related

- [Anywhere Access](anywhere-access.md)
- [Chat and tasks](chat-and-tasks.md)
- [Host](host.md)
