---
type: feature
title: Host
description: The app that runs on a physical computer and manages its mini computers, including the store builds.
tags: [host, vm, stores]
---

Host is the app for the physical computer. On Mac and Windows it can create mini computers. Each mini computer keeps its own setup, accounts, and configuration. The original computer stays in place.

`packages/host-app` owns Host, including the Mac App Store and Microsoft Store builds. Creating, enrolling, and stopping a mini computer belong to Host. Ordinary Desktop interface edits do not replace that custody: they reuse the mini computer Host already created.

A compiled Host app is not proof that a guest finished setup, that a model answered, or that a stream works. Those are separate checks on the running guest.

```mermaid
flowchart TB
  Physical[Physical computer] --> Host[Host app]
  Host --> Guest[Mini computer]
  Guest --> Desktop[Computer Use on the guest]
```

## Related

- [Computer Use](computer-use.md)
- [Packages](../code/packages.md)
