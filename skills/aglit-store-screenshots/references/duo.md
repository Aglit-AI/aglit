# iPhone Duo: readiness and recognition

This is native compatibility plus truthful store metadata, not a screenshot-size trick. Check current [Apple preparation guidance](https://developer.apple.com/iphone-duo/prepare/) and [submission guidance](https://developer.apple.com/news/?id=kkphp5qo) before implementation. Apple documents an optimized-for-Duo badge when Duo screenshots are submitted. No official faster-review promise was established in the October 2026 research; do not advertise one.

Use Apple's app-resizability skill when available (`xcrun agent skills export --help`, then export into an owned directory). Read its relevant references and the app framework's actual version before changing lifecycle APIs. A scene manifest without a working scene-owned window/startup path can leave an Expo/React Native app blank; do not copy APIs from a newer Expo SDK into an older one.

Native acceptance requires an iOS 27.1 SDK build and the real Duo simulator/device: folded/unfolded and both orientations; unsent drafts and selected chat/computer survive resizing; native login/setup/modals remain operable; desktop click/type/collapse, browser tabs, terminal and editor continue working. Check asymmetric safe areas on both sides. Use current window/view bounds and local display scale, reactive layout and stable runtime/WebView identity. Review app lifecycle, incoming OAuth/universal links and notifications before claiming an adapter is complete. A source audit or compile alone is not this proof.

Capture app-in-use screenshots from the native Duo simulator/device for its outer and inner displays. The October 2026 [screenshot specifications](https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications/) list:

| Display | Portrait pixels | Landscape pixels |
| --- | --- | --- |
| Outer | 1398 × 2034 | 2034 × 1398 |
| Inner | 2007 × 2853 | 2853 × 2007 |

Re-read the live placement specifications before upload. Resized standard-phone captures or marketing composites do not substitute for native Duo validation. Retain app-in-use native captures as the main evidence and keep any promotional framing honest and compatible with the store's current rules.

Use the current App Asset Library `IPHONE_DUO` placement groups, with dimensions discovered from reference data; see [Store delivery](store-delivery.md). Verify upload processing, the selected version/locale placement, review/submission state and actual product-page recognition. Do not report “Duo supported” or “recognized” while only source changes or prepared images exist. Preserve an existing App Review submission unless replacing it is explicitly authorized.
