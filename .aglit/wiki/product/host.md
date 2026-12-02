---
type: feature
title: Host
description: The app on a physical computer that creates and looks after the mini computers inside it.
tags: [host, vm, stores]
---

Host is the app for the physical computer. On a Mac or a Windows PC it can create mini computers. Each mini computer keeps its own setup, its own accounts, and its own copy of Computer Use. The physical computer stays as it is.

```mermaid
flowchart TB
  Physical[Physical computer] --> Host[Host]
  Host --> Guest[Mini computer]
  Guest --> Desktop[Computer Use on that mini computer]
```

You create, enroll, and stop a mini computer in Host. Editing the desktop app does not replace that. The desktop app uses the mini computer Host already made.

A Host build that compiles is not the same thing as a guest that finished setup, answered a chat, or showed its screen. Check those on the guest that is actually running.

The Mac App Store Host lives in `packages/host-app`. Windows distributes Desktop directly, with OpenVMM in the standalone Windows build.

## Related

- [Computer Use](computer-use.md)
- [Anywhere Access](anywhere-access.md)
- [Packages](../code/packages.md)
