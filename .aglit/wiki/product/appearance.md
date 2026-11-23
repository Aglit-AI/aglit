---
type: feature
title: Appearance
description: Light, dark, or follow the device. The same colors are used on the desktop, the site, and the phone.
tags: [appearance, design]
---

You can use a light appearance, a dark one, or follow the device. A saved choice wins over the device. System follows the device.

The desktop, the website, and the phone use the same list of colors. A screen should not invent its own white, black, or one-off hex. It uses the shared roles: the page, the text, the accent, and the colors that mean success, warning, or danger.

```mermaid
flowchart LR
  Choice[Light, dark, or system] --> Palette[One shared list of colors]
  Palette --> Desktop[Desktop]
  Palette --> Site[Site and Console]
  Palette --> Phone[Phone]
```

Pictures, recordings, and app icons keep their own colors. A voice waveform and a cursor stay the colors they were drawn in. A dialog has its own surface, so it does not turn transparent when it opens over the page.

The color list in this checkout is the shared palette the apps generate from. The role names and the rules for using them stay in the working note under `docs/`.

## Related

- [Console and site](console.md)
- [Mobile](mobile.md)
- [Computer Use](computer-use.md)
