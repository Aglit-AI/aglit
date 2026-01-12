# Aglit AI Chrome Extension (MVP)

This is a minimal MV3 extension scaffold for Chrome automation and telemetry.
It provides:
- A popup with debugger attach/detach
- JavaScript execution via `chrome.scripting` or DevTools `Runtime.evaluate`
- Basic network log capture via DevTools Protocol

## Local Install (Unpacked)

1. Open Chrome and go to `chrome://extensions`.
2. Enable **Developer mode**.
3. Click **Load unpacked**.
4. Select this folder: `packages/chrome-extension`.

## Notes

- `chrome.debugger` requires explicit user approval the first time it attaches.
- Network logs are in-memory only (last 500 events).
- This extension is not yet wired to the desktop app backend.
