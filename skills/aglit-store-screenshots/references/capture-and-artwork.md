# Capture and artwork

## Platform targets

Check current official specifications for the exact product, device class and locale before export/upload. These are useful starting points, not compatibility flags or application layout constants:

| Target | Example capture/design size | Export pixels |
| --- | --- | --- |
| iPhone large | 440 × 956 CSS | 1320 × 2868 |
| iPhone medium | 393 × 852 CSS | 1179 × 2556 |
| iPad portrait | 1024 × 1366 CSS | 2048 × 2732 |
| Android phone artwork | capture at a real phone width; 360 × 640 artwork | 1080 × 1920 |
| Mac App Store | independently framed native desktop capture | 1280 × 800, 1440 × 900, 2560 × 1600 or 2880 × 1800 (16:10) |
| Microsoft Store desktop | independently framed Windows app capture | PNG, at least 1366 × 768; confirm the listing's current rules |

Sources: [Apple screenshots](https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications/), [Google Play assets](https://support.google.com/googleplay/android-developer/answer/9866151?hl=en), [Microsoft MSIX images](https://learn.microsoft.com/en-us/windows/apps/publish/publish-your-app/msix/screenshots-and-images). Microsoft has product-specific guidance: read the MSI/EXE, MSIX or PWA page matching the actual listing. Do not assume a mobile promotional poster is an allowed Windows screenshot. [Duo](duo.md) has separate native requirements.

## Capture without staging UI

Use documented CUA controls and capture APIs. Keep one owned browser tab, reapply its viewport before capture, and save original bytes. The regular browser screenshot returns JPEG. A documented `tab.screenshot({clip:{x,y,width,height}})` avoids stale default dimensions or blank margins. Inspect actual pixels and dimensions rather than trusting a filename.

When the tool exposes permitted CDP screenshot capture, this produced sharper real UI crops without changing the app:

```js
// Through the selected CUA tab's documented cdp capability, after inspecting it.
const result = await cdp.send('Page.captureScreenshot', {
  format: 'png', clip: { x, y, width, height, scale: 3 }
});
// Save Buffer.from(result.data, 'base64'); never print the image data.
```

Verify that the PNG dimensions are `width × scale` and `height × scale`. This is a higher-resolution responsive capture, not physical-device proof. If Browser Use is resolving a paused document response, raw CDP can be unavailable; do not bypass its isolation or spin on the same request. Use the normal screenshot path and record its resolution, or resolve/close the owned incomplete preview through normal controls.

Chrome does not inject the native WebView flag. At tablet widths a dialog may show a desktop backdrop that the native app does not have. Use actual native capture or existing fullscreen controls when the responsive view misrepresents the intended screen. Do not inject flags, mutate styles, or add a fake status bar. Native Mac/Windows scenes use the real app through its original host's supported UI connection.

Crop useful content only after a privacy audit. Preserve the original capture and crop coordinates. Show enough context for the feature being claimed; in particular, retain the actual stream/panes in stream and multiple-chat scenes. Capture each platform independently; never stretch an iPhone image into a tablet or desktop layout. Inspect visible content and public copy for staging labels such as “Demo data,” “Sample,” “Test,” or “QA”; prefer revising owned app content and recapturing. Explicitly authorized image edits follow [Art direction and repairs](art-direction.md), with original and edited sources recorded separately. The artwork helper frames the selected source and does not perform raster repairs.

## Reusable renderer and descriptions

`scripts/prepare-artwork.py` copies already-audited screenshots into a fresh outside-Git directory and writes reproducible HTML compositions, a contact sheet page, descriptions and a provenance manifest. It does not control the product or invent completed capture/upload states. Example input:

```json
{
  "scenes": [{
    "id": "desktop",
    "headline": "Your computer.\nIn your pocket.",
    "description": "See your desktop and keep working from your phone.",
    "alt": "Aglit showing an owned desktop stream and its collapse control.",
    "evidence": "Owned task URL; click, type, expand and collapse verified.",
    "limitations": [],
    "captures": [{
      "device": "iphone", "source": "/absolute/path/desktop.png",
      "captureKind": "responsive-ui", "viewportCss": [440, 956],
      "clipCss": [0, 0, 440, 956], "captureScale": 3,
      "canvas": [440, 956], "exportScale": 3, "layout": "poster"
    }]
  }]
}
```

Run with `python3 <skill>/scripts/prepare-artwork.py <input.json> --out <fresh-output-directory>`. Each capture supplies its own canvas and scale; desktop posters use a landscape layout, and `layout: "screen"` keeps a clean capture without headlines/branding. Windows screenshots use `screen` with a native Windows source; keep its description as separate copy. Duo sources must be native, with their real capture provenance.

Serve only that artifact directory on loopback using an owned short-lived server, open the generated HTML through CUA, set the exact export viewport, inspect that images loaded, and capture to the manifest's expected export path. Avoid stale artwork after regenerating HTML: use a new revision URL or normal reload and inspect the image's actual source/dimensions. No independent browser driver is needed. Capture the contact sheet page after exports exist.

The helper escapes copy and embeds actual images; it does not redraw product UI. Ordinary format conversion and proportional sizing are allowed. Save Windows exports as PNG. Inspect individual originals and final-sized images as well as the contact sheet. Verify actual output sizes, hashes and visual audit state in the manifest after capture; leave missing, blocked or unaudited outputs explicit. Package only selected audited files. Restore viewport overrides and stop the artifact server at completion.
