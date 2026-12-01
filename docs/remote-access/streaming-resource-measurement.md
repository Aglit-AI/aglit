# Measuring desktop streaming resource cost

The persistent desktop publisher owns one capture and one media peer for its active device/display source. Cloudflare Realtime forwards published media to viewers. Viewer input attachments are data-channel/control relationships; their count is not an encoder count. A viewer on the captured machine adds local decode/compositor work, so aggregate machine CPU cannot isolate publisher cost.

```mermaid
flowchart LR
  Capture[OS display capture] --> Publisher[Persistent publisher media peer]
  Publisher --> SFU[Cloudflare Realtime SFU]
  SFU --> ViewerA[Viewer decode and render]
  SFU --> ViewerB[Viewer decode and render]
  Publisher --> Heartbeat[Existing 60 second diagnostic heartbeat]
  ViewerA -. input control .-> Publisher
  ViewerB -. input control .-> Publisher
```

## Diagnostics

The persistent renderer's existing heartbeat collects media stats without opening an HTTP endpoint, adding a timer, changing encoding parameters, or restarting capture. Concurrent samples are skipped, and samples from a replaced peer/session are discarded. Stats failure is diagnostic only and must not reconnect the publisher.

Each sample includes publisher session, peer count, video sender count, capture track count/settings, and outbound video RTP stream count. Each video sender also reports its encoding count, degradation preference, and each encoding's active flag, RID, bitrate/frame-rate limits, and resolution scale. These are read from `getParameters()` without modifying the sender; configuration limits are not measured throughput or hardware-encoder proof. RTP streams are not necessarily distinct encoders: inspect codec and sender configuration before attributing simulcast, retransmission, or extra encodings. Per-report-ID outbound fields retain timestamp, SSRC, encoded/sent frame counters, bytes, total encode time, FPS, dimensions, codec parameters, encoder implementation, and quality limitation reason. Missing browser fields remain null; never infer hardware encoding from codec name alone. Counts are local to this publisher instance, not a fleet-wide process inventory.

For two samples of the same publisher session and RTP report ID, compute encoded FPS as delta framesEncoded / elapsed seconds, encode milliseconds per frame as 1000 * delta totalEncodeTime / delta framesEncoded, and bitrate as 8 * delta bytesSent / elapsed seconds. Reject negative/reset counters and zero frame deltas. Capture frameRate is a track setting, while outbound frame rate measures delivery/encoding. Static screens may intentionally produce fewer frames than the capture limit.

The shared peer collector also reports inbound decode time, decoded/dropped frames, dimensions and decoder implementation for existing disconnect diagnostics. This is not a continuous viewer render-cost measurement; pair receiver stats with video playback counters and visible behavior.

## Discovery logging

Discovery summaries coalesce unchanged fields per scope. Changes and viewer attach/detach events are logged immediately. Fewer log lines do not establish lower CPU cost.

## ScreenCaptureKit preflight cost

A valid shareable-content cache hit skips the explicit preflight. A cache miss or forced refresh checks permission without prompting; macOS still enforces permission at actual capture. Compare repeated captures on the same surface when measuring preflight cost.

## Validation procedure

1. Record the publisher session, RTP counters, capture settings, encoder implementation and per-process CPU over the same interval. Separate the publisher, OS capture, WindowServer, browser GPU and viewer. macOS process CPU is a percentage of one core.
2. Use one owned background viewer on the authenticated product route. Serialize checks that use the same display. Never foreground a recursive desktop self-view.
3. Compare the same capture content and interval with and without the owned viewer. Record receiver decode counters, rendered and dropped frames, visibility and receiver lifecycle. A hidden tab flag alone does not show that the receiver stopped.
4. Verify text clarity and responsive input with a recording and matching dispatch evidence. Close the owned viewer afterward; leave other viewers and runtime processes alone.
