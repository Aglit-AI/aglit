---
type: feature
title: Anywhere Access
description: The switch on this computer that lets your other signed-in devices reach it.
tags: [remote-access, devices]
---

Anywhere Access is the switch on this computer that lets your other signed-in devices reach it. It is not a second account. It is not the signature on the app.

You turn it on in the desktop app, after you have signed in. Someone viewing from another device cannot flip the switch for you. A tool the employee runs cannot flip it either.

```mermaid
flowchart LR
  You[You, on this computer] --> Switch[Anywhere Access on]
  Switch --> Need[Signed in, this installation, viewer's keys]
  Need --> Session[A remote session]
  Session --> App[Computer Use on this computer]
```

Three things have to be true together. You are signed in. This installation is the computer you mean. The device you are viewing from has its keys. Turn on an extra verification step and the remote sessions that were already open end, so the next one has to pass that check. Turn Anywhere Access off and current sessions end. A new remote start is refused.

The [Console](console.md) is the window. The desktop app on this computer is what runs the session.

## Related

- [Computer Use](computer-use.md)
- [Console and site](console.md)
- [The screen](screen.md)
- [Employees](teams.md)
