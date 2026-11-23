---
type: feature
title: Browser
description: An employee can use Chrome on the computer after screen capture and input are already allowed.
tags: [browser, computer-use]
---

Browser control is a separate permission from the screen. The employee can click and type in Chrome through the browser extension. Setup checks screen capture and input first, then connects the extension.

If the browser permission is missing, the app says so. It does not grant the permission by itself.

```mermaid
flowchart LR
  Chat[Employee chat] --> API[Computer Use]
  API --> Screen[Screen and input]
  Screen --> Extension[Browser extension]
  Extension --> Chrome[Chrome on that computer]
```

The page you are reading in the Console is not that Chrome window. The Console is your view. The browser the employee drives is the one on the computer.

## Related

- [Computer Use](computer-use.md)
- [The screen](screen.md)
- [Chat](chat.md)
