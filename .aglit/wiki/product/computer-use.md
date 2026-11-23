---
type: feature
title: Computer Use
description: The app on the computer where an employee sees the screen, types, and uses the browser.
tags: [desktop, computer-use, browser]
---

Computer Use is the app on the computer where the employee works. You open it on that machine. Once you have allowed it, the employee can see the screen, use the keyboard, and drive Chrome.

The Console and the phone are windows onto that app. They do not do the work themselves. The app on the computer does.

```mermaid
flowchart LR
  You[You on this computer] --> App[Computer Use]
  App --> Screen[Screen and keyboard]
  App --> Browser[Chrome]
  Away[Console or phone] --> App
```

Setup installs the app. Later, `aglit ui` opens it again.

Chrome is its own permission. Setup checks the screen and the keyboard first, then connects the browser. If something is missing, the app tells you. It does not turn the permission on by itself.

This is not the Host app. Host looks after mini computers on a physical machine. Computer Use is the employee runtime on one computer. The [CLI](cli.md) is how you set both of them up.

In this checkout the app and its API live in `packages/desktop-app`. Shared screens, including this wiki, live in `packages/runtime-ui`.

## Related

- [The screen](screen.md)
- [Browser](browser.md)
- [Anywhere Access](anywhere-access.md)
- [Host](host.md)
