# Screen Capture Helper

Prototype macOS helper that uses ScreenCaptureKit to grab background-safe window or display frames for live streaming.

## Building

```bash
cd packages/desktop-app/native/screen-capture-helper
swift build -c release
```

The resulting binary is emitted to `.build/release/screen-capture-helper`. The desktop app resolves that path automatically in dev builds; packaged builds should bundle the binary under `dist-electron/desktop-app/bin/`.

## Logging

macOS window and display screenshots go directly to the helper without an additional
Electron screen-permission preflight per frame. ScreenCaptureKit enforces permission
for capture; the helper preflights consent when refreshing its shareable-content
cache. This avoids redundant synchronous TCC work during concurrent captures.

The helper writes protocol messages to stdout and logs to stderr (and to a log file when configured).

- Enable verbose logging with `AGLIT_SCK_HELPER_VERBOSE=1`.
- Override the log file with `AGLIT_SCK_LOG_PATH=/path/to/log`.
- Default log file locations:
  - Dev: `~/Library/Application Support/Aglit AI (Dev)/logs/screen-capture-helper.log`
  - Prod: `~/Library/Logs/Aglit AI/screen-capture-helper.log`

## Protocol (draft)

- Input: newline-delimited JSON commands from stdin.
- `capture` command fields:
  - `requestId` – UUID supplied by the desktop app
  - `target` – `"window"` or `"display"`
  - `windowNumber`/`displayId`
  - `width`/`height` (optional)
  - `timeoutMs` (optional)
- Output: JSON result with base64 PNG payload or error descriptor.

## Remote keyboard delivery

Full-desktop WebRTC input keeps the most recently clicked PID/window binding as its authorization boundary. For 30 seconds after that global click, a still-focused editable control in the same PID/window may receive HID-system keyboard events with physical keycodes. This covers both native `AXSecureTextField` controls and web/native editors whose accessibility value mutation cannot drive the application input stack. A different click clears the authorization, and isolated/background app input never receives this global fallback.

This is an MVP; future iterations will add persistent streaming, multi-frame support, and richer telemetry.

## Packaged macOS lifecycle

Signed Desktop installations use a per-user LaunchAgent for the Swift capture
and input protocol. The helper bundle lives at
`~/Library/Application Support/<Desktop installation>/screen-capture-service/screen-capture-helper.app`.
Desktop reconnects after an update. A changed signed helper payload replaces the
bundle and restarts the agent. The service discards each client's streams and
releases held input when that client disconnects.

macOS evaluates Screen Recording and Accessibility for the service separately.
If the service lacks a grant, Desktop uses its existing app-owned helper for
that operation. Explicit local permission setup requests Screen Recording from
the persistent service and checks that service's grant, rather than treating
the Desktop app's grant as sufficient. The guide names Aglit Screen Capture
Helper for this step. Status checks and background captures never request a
grant; macOS still requires the user's approval. Reconnect Desktop after approval
to leave an existing app-owned fallback. The app never transfers a grant. Chromium display capture continues
to use Electron's permissions and capture path.

For signed staging verification, call the existing authenticated loopback
`/__aglit/runtime/desktop-capture-ready?backend=swift` probe and check that the
LaunchAgent serves the capture. A passing probe alone can also mean the
app-owned Swift fallback worked. Check the connection's service PID and signed
helper hash before and after the ordinary staging update.
