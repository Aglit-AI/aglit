# Screen Capture Helper

Prototype macOS helper that uses ScreenCaptureKit to grab background-safe window or display frames for live streaming.

## Building

```bash
cd packages/desktop-app/native/screen-capture-helper
swift build -c release
```

The resulting binary is emitted to `.build/release/screen-capture-helper`. The desktop app resolves that path automatically in dev builds; packaged builds should bundle the binary under `dist-electron/desktop-app/bin/`.

## Protocol (draft)

- Input: newline-delimited JSON commands from stdin.
- `capture` command fields:
  - `requestId` – UUID supplied by the desktop app
  - `target` – `"window"` or `"display"`
  - `windowNumber`/`displayId`
  - `width`/`height` (optional)
  - `timeoutMs` (optional)
- Output: JSON result with base64 PNG payload or error descriptor.

This is an MVP; future iterations will add persistent streaming, multi-frame support, and richer telemetry.
