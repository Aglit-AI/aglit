# Aglit AI Chrome Extension

This is the single MV3 extension used by both the dev and production desktop apps.
It provides:
- A popup with debugger attach/detach
- JavaScript execution via `chrome.scripting` or DevTools `Runtime.evaluate`
- Basic network log capture via DevTools Protocol

## Local Install (Unpacked)

1. Open Chrome and go to `chrome://extensions`.
2. Enable **Developer mode**.
3. Click **Load unpacked**.
4. Select this folder: `packages/chrome-extension`.

## Packaging (Chrome Web Store)

- Zip this folder and upload to the Chrome Web Store.
- The manifest version is the extension version.

## Notes

- `chrome.debugger` requires explicit user approval the first time it attaches.
- Network logs are in-memory only (last 500 events).
