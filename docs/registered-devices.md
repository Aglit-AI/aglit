# Registered devices

Each employee has a registered primary laptop and may have assigned phones, tablets, printers, or other peripherals. The catalog describes devices and capabilities; workspace assignments determine which devices an employee can use. A device ID identifies a target but never grants access.

## Selection and input

The shared web and mobile viewer offers assigned devices. Screen devices open a scoped stream; peripherals expose their own supported actions rather than a desktop viewer. Authorization and input use the exact workspace, employee, primary laptop, and selected device binding. Switching devices clears the previous device’s frame and rotation state. A stale binding must not receive input, and a phone selection must never show the laptop’s stream.

## Physical phone video

The shared publisher authorizes the signaling session before opening the registered connection. Platform adapters supply framed H.264; the publisher decodes it into a video track for the shared WebRTC and Cloudflare delivery path. Screenshots are for diagnostics and audit, not a substitute for continuous video. Closing the session releases its reader; the last reader stops the owned capture.

- **Android:** The adapter uses the authorized ADB host, port, and serial with the platform-managed scrcpy server. It does not open a scrcpy window, download tools during discovery, or start or reconfigure ADB. Missing setup is reported rather than bypassed.
- **iPhone:** The host bridge captures the exact USB device through AVFoundation and uses hardware H.264 through VideoToolbox. Hosts that expose opaque capture IDs need a trusted exact binding. Missing macOS consent or a missing device is reported; capture never selects another camera.

When checking a change in Staging, use the exact registered phone and verify a live track rather than a cached frame. Check portrait and both landscape orientations, tap and keyboard input, pinch cancellation, and reconnect. Rotation should preserve fullscreen and the session. Switching devices must reject the old input binding and must not reuse the laptop stream. Capture optional physical iPhone and Android evidence for stream-related releases when timing permits.
