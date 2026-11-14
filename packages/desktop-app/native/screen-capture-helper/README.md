# Screen Capture Helper

macOS Screen Control executable for background window/display capture, input,
guarded system prompts, and the embedded Open Computer Use MCP protocol.

## Building

```bash
AGLIT_DESKTOP_ENVIRONMENT=dev node packages/desktop-app/scripts/build-screen-capture-helper.js --dev
```

Use explicit `dev`, `staging`, or `production` identity, independently of optimization.
The build prepares the hash-pinned Open Computer Use 1.1.3 source and statically
links its library into this executable. It requires macOS 14 and Swift 6.2.
Company signing is required for the persistent service and MCP transport.
The upstream npm executable remains immutable; it is not the macOS permission owner.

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
`~/Library/Application Support/<Screen Control name>/<Screen Control name>.app`.
Desktop reconnects after an update. A changed signed helper payload replaces the
bundle and restarts the agent. The service discards each client's streams and
releases held input when that client disconnects.

Screen Recording and Accessibility belong to the same environment-specific
Screen Control identity. Signed clients fail closed when its grant is missing.
No parent/upstream app's grant substitutes for the executing process's grant.
`--capture-connect permission-status` returns protocolVersion, environment,
bundleIdentifier, bundlePath, servicePid, accessibilityTrusted, screenCaptureGranted,
allGranted and the compatibility screenRecording string. Only explicit local setup
uses `request-screen-recording` or `request-accessibility`; status/capture never prompt.
`--capture-connect computer-use` starts an isolated MCP session using that same
installed executable. Library permission diagnostics use process-local preflight;
no unrelated upstream app or persisted TCC record can produce permission success.
No Locked Use broker is launched. Chromium display capture continues to use
Electron's permissions and capture path.

For signed staging verification, call the existing authenticated loopback
`/__aglit/runtime/desktop-capture-ready?backend=swift` probe and check that the
LaunchAgent serves the capture. Check the connection's service PID and signed
helper hash before and after the ordinary staging update. Source checks alone do
not establish OS grant persistence or native capture/input acceptance.
