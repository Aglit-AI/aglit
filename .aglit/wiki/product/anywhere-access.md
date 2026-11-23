---
type: feature
title: Anywhere Access
description: Remote use of a computer requires the signed-in desktop account, that installation's identity, and the viewer's keys.
tags: [remote-access, devices]
---

Anywhere Access is the switch that lets other signed-in devices reach this computer. It is not a second account, and it is not app code signing. The person turns it on from the desktop's agent settings after signing in. Remote viewers and tool calls cannot flip that switch.

A remote session needs three things together: the signed-in app account, the destination installation's identity, and the viewer's keys. Turning on an extra verification step revokes existing remote sessions so the next enrollment has to pass a challenge. Turning Anywhere Access off revokes active sessions and rejects a new remote bootstrap.

The Console opens that remote view in the browser. The public API relays it. The desktop app on the destination is what actually runs the session.

```mermaid
flowchart LR
  Desktop[Original desktop settings] --> Setting[Anywhere Access]
  Viewer[Signed-in viewer] --> Keys[Viewer keys and destination identity]
  Setting --> Keys
  Keys --> Relay[Authenticated relay]
  Relay --> Desktop
```

## Related

- [Console and site](console.md)
- [Computer Use](computer-use.md)
- [Architecture](../code/architecture.md)
