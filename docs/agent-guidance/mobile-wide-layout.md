# Wide mobile viewports and iPhone Duo

The shared New Chat page keeps mobile presentation when `detectMobileEmbed()`
identifies a native wrapper, regardless of viewport width. Ordinary browser
windows retain the existing 960px compact breakpoint. A delayed mobile bridge
re-evaluates presentation through `aglitMobileBridgeReady`. Desktop-only layout
applies at every width and retains aspect ratio, zoom, pan, rotation and exit.

## Native usable-region layout

`MobileAdaptiveViewport` surrounds the app content, the on-device computer's
full-screen modal, and opaque `MobileAppModal` content. It retains the same React
subtree while updating its size; it does not change WebView sources, keys,
credentials, employee/chat selection or native runtime identity.

On iOS 27.1+, `MobileUsableRegionView` reads UIKit reserved regions in its own
coordinates during `updateConstraints` and `layoutSubviews`. UIKit invalidates
tracked constraint reads when regions change. Region frames already contain
the system's margins. An active division or occlusion constrains content to one
contiguous usable rectangle. The current side is preferred until it is less
than half the area of the largest alternative. When the fold disappears, the
view expands into the available area, keeping clear of any camera region.

The presence of a division region, including an inactive one, identifies the
folding surface. No device name, hardware dimensions or orientation is used.
Without a division, existing safe-area behavior is retained. Earlier iOS,
Android, and binaries without the native manager retain the existing content
path. Transparent modal backdrops retain their existing full-screen behavior;
they are not cropped by the shared modal wrapper.

Content geometry is expressed relative to the measuring container, so it follows
native resizing while a geometry event is in flight. Clipping applies only to a
constrained pane. The native observer is noninteractive and has no auth or
runtime capability. Existing screen/window startup is preserved; resizing uses
local view bounds rather than the launch-time `UIScreen.main.bounds` value.

## Desktop input during resizing

The mobile WebRTC interaction hook observes the interactive container's layout
size. A size change cancels pending touch/trackpad work, releases a held remote
button at its last recorded point and suppresses the interrupted touch sequence
until fingers lift. Pan is re-clamped without resetting zoom or reconnecting.
Ordinary desktop-browser interaction is unchanged.

The directly controlled on-device desktop invalidates held presses and in-flight
control measurements when its surface dimensions change. Geometry invalidation
keeps the registered controls, focused field and keyboard ownership intact.
Existing current-media-bound coordinate mapping remains authoritative.

## Toolchain and acceptance

Build the native addition with Xcode 27.1 / iOS 27.1 SDK or later. Availability
checks preserve deployment to earlier iOS versions. Apple's SDK compatibility
modes differ: iOS 26 SDK builds remain in a compatibility window, iOS 27 SDK
builds resize with a reserved status-bar strip, and iOS 27.1 SDK builds can use
the full display. An installed binary's SDK must be verified separately.

Sources: [Apple preparation guide](https://developer.apple.com/iphone-duo/prepare/),
[Duo design guidance](https://developer.apple.com/design/human-interface-guidelines/designing-for-iphone-duo),
[UIKit reserved regions](https://developer.apple.com/documentation/uikit/uiview/reservedregion).

Focused validation covers Swift geometry/bridge typechecking against the iOS
27.1 SDK and React Native headers, Objective-C bridge syntax, React Native
component typechecking, changed TS/TSX syntax and Xcode project-file validity.
These checks do not establish native product behavior or regression acceptance.

Physical acceptance must cover outer display, flat inner display, portrait and
landscape, partial book/laptop folds and Split View. During transitions check
an unsent draft, keyboard show/hide, desktop-only mode, zoom/pan, held drag,
accurate corner/center clicks, native dialogs and exit controls. Confirm the same
chat and desktop connection survive without a WebView reload or a second
session. Check a normal iPhone, earlier iOS and Android for regressions. No
physical Duo acceptance or app build has been performed for this change.
