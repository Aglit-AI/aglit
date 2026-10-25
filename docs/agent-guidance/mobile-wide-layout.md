# Wide mobile viewports

The shared New Chat page keeps mobile presentation when `detectMobileEmbed()`
identifies a native mobile wrapper, regardless of viewport width. The 960px
compact breakpoint still applies to ordinary browser windows. A delayed native
bridge re-evaluates presentation through `aglitMobileBridgeReady`.

This lets a foldable phone or tablet use its available width while keeping chat
full width and opening the selected controllable desktop in desktop-only mode.
Desktop-only layout rules apply at every width; the desktop preserves its aspect
ratio and existing zoom, pan, rotation and exit controls.

For product acceptance, check narrow portrait, wide portrait and landscape;
cross the 960px boundary with chat open and again with desktop-only mode open.
Check desktop input and returning to chat after resizing. Responsive browser
checks do not establish physical foldable-device qualification.
