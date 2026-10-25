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

## iPhone Duo readiness audit (2026-10-25)

The width change above is a presentation fix, not complete iPhone Duo support.
Apple distinguishes SDK compatibility behavior from adaptive layout:

- iOS 26 SDK builds use a compatibility window on the inner display.
- iOS 27 SDK builds resize but retain a reserved status-bar strip.
- iOS 27.1 SDK builds can use the full display. Custom content still needs to
  account for camera and folding regions.

Sources: [Apple preparation guide](https://developer.apple.com/iphone-duo/prepare/),
[Duo design guidance](https://developer.apple.com/design/human-interface-guidelines/designing-for-iphone-duo),
[UIKit reserved regions](https://developer.apple.com/documentation/uikit/uiview/reservedregion).
Xcode 27.1 and the iPhoneOS 27.1 SDK were observed on the development host;
that does not establish the SDK used by an installed or submitted binary.

### Recommended initial behavior

Keep the existing full-width chat and desktop-only interaction. Fully open,
use the available window. During a partial fold, keep the active view within
one usable region instead of spanning important content across the fold.
Choose a stable region while it remains usable; do not repeatedly switch sides
as the hinge moves. When the division disappears, expand back into the window.
Preserve the selected employee/chat, unsent draft, active desktop and stream
connection throughout. Keep desktop aspect ratio and existing zoom/pan controls.
No new split-view feature is required for this baseline.

### Source findings and remaining implementation

- `packages/mobile-app/ios/AglitAI/AppDelegate.swift` creates its window from
  `UIScreen.main.bounds`. Review the Expo-compatible scene lifecycle and use
  scene/window geometry rather than a launch-time main-screen measurement.
  The source pattern alone does not prove a resize failure.
- `packages/mobile-app/App.tsx` measures safe-area content with layout events
  and subscribes to window dimensions. `MobileAuthenticatedWebViewPage.tsx`
  forwards edge insets. This does not represent an interior folding region.
- Neither the authenticated remote WebView nor the private
  `on-device-computer/NativeRuntimeWebView.tsx` reads native reserved regions.
  Apply the same native usable-region container to both paths, including the
  directly controlled on-device computer. Keep this local geometry out of
  runtime authorization and remote desktop input bounds.
- On iOS 27.1+, query active `.occlusion` and `.division` reserved regions in
  the positioning view's coordinates. UIKit tracks reads in `updateConstraints`
  and invalidates them as regions change. Use their frames, which already
  include margins. Older iOS versions retain normal safe-area layout.
- `WebRtcLiveStreamPlayer.tsx` already observes its surface size and visual
  viewport. `useWebRtcLiveStreamInteractions.ts` maps input from current media
  bounds. Reuse those paths; do not hardcode Duo dimensions. Pan clamping runs
  on zoom/pan updates, so explicitly re-clamp it after viewport contraction and
  cancel gestures held across a geometry change before accepting new input.
- Authenticated rotation is already unlocked. Verify login, native modals,
  keyboard avoidance and return-to-chat behavior separately; a physical
  orientation is not a substitute for the actual available window shape.

### Acceptance still required

Use a physical Duo with the development app. Check outer display, flat inner
display, portrait/landscape, partial book and laptop folds, and Split View.
During each transition check a focused composer/draft, keyboard show/hide,
desktop-only mode, zoom/pan, a held drag, accurate corner/center clicks and
the exit control. Confirm the same chat and desktop connection survive without
a WebView reload or a second session. Also check a normal iPhone and older iOS
for regressions. No physical Duo or installed-build acceptance was performed
during this audit; do not mark the app qualified from this document.
