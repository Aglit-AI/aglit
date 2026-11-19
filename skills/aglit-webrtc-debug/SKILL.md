---
name: aglit-webrtc-debug
description: Use when debugging Aglit desktop WebRTC streams, frozen frames, black video, high latency, missing click/input control, concurrent viewers, ICE failures, or frame-fallback regressions.
---

# Aglit WebRTC Debug

Use this skill when desktop streams are frozen, black, delayed, not interactive, or falling back to stale frames.

## Invariants

- WebRTC live streams are the default for browser/app/desktop surfaces.
- Frame fallback is for dead sessions or explicit audit/history viewing, not the primary live path.
- Multiple viewers should be able to watch concurrently.
- Do not treat a single warm browser/simulator pass as E2E success.
- Use the stable device alias route; raw tunnel URLs are debug evidence only.

## Verification Ladder

1. Viewer creates an offer.
2. Desktop host receives the request.
3. Desktop host submits an answer.
4. ICE reaches connected/completed, not only checking/connecting.
5. A `video` element has `srcObject`.
6. `videoWidth`/`videoHeight` are non-zero.
7. `currentTime` advances over time.
8. Browser screenshot shows changing live content, not a stale frame.
9. Remote input path is active and clicks affect the desktop.

## Host Checks

- Inspect desktop logs for `RemoteDesktopWebRtcHost`, WebRTC, ICE, capture, and renderer crashes.
- On Mac, native video capture should be ScreenCaptureKit-backed for live WebRTC; frame-backed capture indicates fallback and must be treated as suspect for live validation. Current Electron system audio uses CoreAudio Tap; disabling that path also disables `restrictOwnAudio` support and is only a diagnostic comparison.
- If host answer is missing, desktop renderer may be crashed or hidden/throttled.
- If ICE fails after answer, inspect candidate type, network/firewall/TURN requirements, and Cloudflare transport health.
- If only one viewer works, inspect host-side session/keying and shared capture ownership.

## Performance Checks

- Check CPU, GPU, and memory before changing app logic.
- Restart saturated local dev or guest runtime before diagnosing application behavior.
- Prefer high-quality text-legible streams with responsive input over aggressive CPU/GPU reduction.
- Track initial connection latency separately from steady-state latency.

## Audio checks

- Request available system audio when a supported stream connects. Speaker playback defaults on; its button only mutes or unmutes the viewing client. Keep that local preference out of negotiation and capture keys, and verify mute/unmute preserves the peer, media stream and live video. Microphone sharing stays explicit opt-in.
- Use native system loopback for speakers. An input named BlackHole may contain another viewer's forwarded microphone; neither a virtual label nor the default microphone proves system output.
- A viewer mic must feed an explicit installed virtual cable output, with the remote app recording its paired input. Default speaker playback does not provide microphone redirection. Reject foreign-device targets before touching the primary laptop's output.
- Keep media detached and muted until output routing succeeds. Recheck session ownership after async capture/routing and stop late captures. Audio warnings must preserve live video; if audible autoplay is denied, retry muted and require a user speaker retry.
- A capture timeout cannot cancel macOS native startup or its permission dialog. Keep the native request owned until it actually settles; do not start source-id capture behind an unresolved display-media request. Inspect the normal OS consent surface before retrying a hung capture.
- Chromium remote-audio PCM probes need the actual remote stream attached to a muted media element with normal `play()` before measuring that same stream in WebAudio. Require decoded-sample or jitter-buffer progress; arriving RTP and an advancing WebAudio clock can otherwise produce only underrun zeros. See [Chromium issue 40094084](https://issues.chromium.org/issues/40094084).
- Inspect actual device labels before selecting an exact virtual input: BlackHole can appear as `BlackHole 2ch (Virtual)`. Require one recognized nondefault device and verify the captured device ID. Launch macOS microphone diagnostics through LaunchServices under the already-granted task app identity; never grant SSHD access or open a physical/default microphone merely to expose labels.
- Measure a timed independent host sound against speaker baseline and recovery. Measure the exact virtual microphone input while the actual viewer toggles its physical mic on and off. Keep the measurements and every owned process bounded, and confirm cleanup before another run.
- Source and compiler checks cannot prove that sound reaches the viewer or that a remote app records the forwarded mic. Validate those directions on the actual built desktop and an authorized physical viewer before claiming live acceptance. Never use mobile simulators.

## Viewer telemetry

Use page evaluation to collect:

```js
Array.from(document.querySelectorAll('video')).map(video => ({
  readyState: video.readyState,
  paused: video.paused,
  currentTime: video.currentTime,
  videoWidth: video.videoWidth,
  videoHeight: video.videoHeight,
  hasSrcObject: Boolean(video.srcObject),
}));
```

Capture the same data before and after a wait. Passing requires non-zero dimensions and advancing time.


For bandwidth or cost work, use the existing [viewer WebRTC stats](../../packages/runtime-ui/src/components/chat/live-stream/useWebRtcLiveStreamViewer.ts) to take two samples of cumulative inbound video bytes and the selected ICE pair on the same authenticated viewer. Record elapsed time, playback progress, and both candidate types. A selected local or remote candidate of type relay indicates TURN on that path. Confirm the TURN provider separately. Split at peer replacements, route changes, or counter resets so the byte delta stays on the right route.

Report per-viewer video bytes separately from transport totals. Browser playback time and signaling events establish availability or activity. Host and Tailscale byte counters include every flow on their measured connection. Samples of those counters cannot establish historical viewer-hours or per-video bandwidth. If existing diagnostics lack the required fields, record the limit. Prefer aggregate samples from existing stats when adding a meter is expressly requested. Keep session identifiers, candidate addresses, credentials, and SDP out of cost reports. Reconcile hosted media with the provider’s billed egress using [Staging cost measurement](../staging-cost-measurement/SKILL.md#kv-and-realtime-collection).

## Aglit docs

Before starting, skim [AGENTS.md](../../AGENTS.md) (map + hard rules) and the
[docs topic map](../../docs/README.md). Find this skill's topic in
[docs/INDEX.md](../../docs/INDEX.md) and check [memories](../../docs/agent-guidance/memories.md)
for known pitfalls. Add new durable findings to memories, not to AGENTS.md.
