---
name: Control a live remote desktop
kind: code
target: packages/desktop-app/src/components/chat/live-stream/useWebRtcLiveStreamViewer.ts
description: A connected WebRTC desktop stream accepts real pointer and keyboard input.
---

# Control a live remote desktop

## Preconditions

- Use an existing authenticated production remote-chat route and its live desktop stream.
- Keep the same stream/session identity for the entire journey.
- Choose a harmless remote target that visibly reacts to a click and accepts text.

## Journey

1. Open the desktop stream and wait until a fresh remote video frame is visibly rendered.
2. Record viewer telemetry showing the remote video track and input data channels are ready.
3. Send a remote coordinate click that visibly changes the remote desktop state.
4. Focus a remote text target and type a unique marker generated for this run.
5. Confirm the exact marker appears in the remote target.

## Required evidence

- A before screenshot and an after screenshot from the real remote stream.
- The unique typed marker visible in the after screenshot.
- Host-side evidence that pointer and keyboard events for this run were dispatched.
- Viewer evidence for reliable/volatile data-channel readiness and `interaction.isReady`.

Connecting WebRTC, decoding frames, clicking local stream controls, unit tests, and component
screenshots do not satisfy this journey by themselves.

## Repeated startup failures

The shared viewer quietly retries the first two transient startup failures. From the
third failure it displays a safe connection-failure notice while the same startup
retry loop continues. The notice survives retries and clears on successful media or
a change of stream target. Raw transport errors remain in viewer diagnostics;
credentials and tunnel URLs must not be displayed in the notice. The window-level
repair loop waits while startup is active, so showing the notice cannot create a
second competing reconnect loop. This notice explains failed startup; it does not
identify an auth, tunnel, host, or ICE root cause without runtime evidence.
