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

Live production stdout showed identical source-discovery summaries every 5–6 seconds from 01:02:34 through 01:04:21 UTC on 2026-09-08 (`063b6248-127f-415d-bc82-79f8486a5fcd`). The same sample showed one publisher session, one source scope, and five attached input viewers, but no encoder counters. The actual supervisor stdout was resolved through its open file descriptors (`8432a764-1a2d-435a-8fe7-3e017f3f8659`) to `~/Library/Logs/Aglit AI/managed-startup.out.log`.

The local renderer now coalesces identical discovery summaries per orchestration scope to once per minute. Changed summary fields, publisher session changes, and individual attach/detach events retain immediate logging. Five-second orchestration polling and input reconciliation are unchanged. Retained summary state is pruned when a requested scope disappears and cleared when the publisher heartbeat stops. This reduces repeated diagnostic output; no measured CPU benefit or live deployment is claimed. The focused renderer-file ESLint command returned exit 0 and the terminal returned to its prompt (`8c08898c-a2fb-49e7-9b76-9f14e4a7a568`). Acceptance still requires a live before/after log interval plus stream/input proof once the coordinated runtime is ready.

## ScreenCaptureKit preflight cost

A bounded TCC log on 2026-09-08 (`/tmp/agle-tccd-recent.log`, inspected with `a6408523-fbcd-47e1-b2db-4af4e892326f`) attributed two Screen Recording request bursts to helper PID 1098, followed by replayd checks and signature verification. Authorization succeeded (`authValue=2`). The helper had been alive for over three hours; these events do not establish helper respawn, permission denial, or an infinite retry loop. Mixed retained application generations were observed, but causation was not established.

`getShareableContent` now returns content from its existing 120-second cache before performing `CGPreflightScreenCaptureAccess`. A cache miss or forced refresh still checks consent before enumeration and never prompts. No authorization result is cached; macOS continues to enforce permission at actual capture. This removes the redundant explicit preflight from content-cache hits, not the OS checks incurred by starting a capture stream. Existing keep-alive stream sessions remain explicitly keyed; one-shot captures still create and stop their own stream.

```mermaid
flowchart TD
  Request[Shareable content request] --> Cache{Valid content cache and no forced refresh?}
  Cache -->|Yes| Return[Return cached content]
  Cache -->|No| Preflight[Nonprompting permission preflight]
  Preflight -->|Denied| Error[Return permission error]
  Preflight -->|Allowed| Enumerate[Enumerate and cache content]
  Return --> Capture[Actual capture remains OS permission enforced]
  Enumerate --> Capture
```

Swift syntax parsing exited 0 (`985d7883-b8cc-4ecf-911c-387e2c1fb25f`). This is supporting validation only. The modified helper has not been loaded into the running packaged runtime, and no CPU reduction or real capture pass is claimed. The remaining gate is coordinated local helper build/load, repeated real captures on the same owned product surface, matching bounded TCC request counts, and inspected fresh capture proof. Preserve the active publisher, input helper, browser profile, and provider processes during that gate.

## Serialized validation handoff

The 2026-09-08 01:56 UTC production log slice contains eight identical source-discovery summaries between 01:56:00.886 and 01:56:38.826 (37.940 seconds), followed by an immediate requested-viewer count change from six to four at 01:56:44.152. The heartbeat at 01:56:37.212 reports one source scope and four attached input viewers, but no RTP/encoder counters (`5ce03108-0641-45e1-a8c6-a6c6e977e53e`). This independently confirms repeated diagnostic output in the running version; it does not establish multiple encoders, capture duplication, or a CPU improvement. The local coalescing change must retain the immediate count-change event while suppressing unchanged summaries.

AGLE-2180 owns visual verification for the current two-task batch. This task must not open a competing viewer or recording. The coordinator resumes this same task when the slot is available. Acceptance remains open until the coordinated local runtime exercises the saved changes and supplies:

- Two publisher samples with the same session/report IDs and corresponding process measurements, sufficient to calculate outbound FPS, bitrate and encode time per frame.
- Matched viewer decode/playback measurements with and without the owned viewer, plus the hidden/active lifecycle transition. Separate receiver decode cost from OS capture and compositor cost.
- A before/after discovery-log interval demonstrating coalescing of unchanged summaries and immediate changed-summary logging.
- A recording of the actual authenticated product stream showing readable text, responsive interaction and matching persisted input dispatch evidence, plus an inspected session-scoped proof reference.
- The separate helper cache-hit/capture gate described above if that helper change is included in the validated runtime.

No new server, deployment, Chrome restart, or publisher restart is authorized by this handoff. Do not repeat already-passing source checks without a new change or failure; the missing evidence is real runtime behavior.

## Live publisher measurement (2026-09-08 07:05 UTC)

The existing supervisor now emits the saved diagnostics and coalesced discovery logs. No runtime was started or restarted during this measurement. Open descriptors link supervisor PID 5050 and renderer PID 33920 to managed-startup.out.log (`91ded59c-0390-49db-91a7-915e4ff861a9`).

Two inspected heartbeat samples at 07:04:09.321 and 07:05:09.302 UTC share publisher session `aee1f3f7557c8344fce8959609a7004173049abf49bfc36501022b08cc9c318e` and RTP report `OT01V1278186648` (`277aa8a0-94dc-4388-99f2-6fc5499f6b24`). Both report one publisher peer, one video sender with one encoding, one capture track and one outbound video RTP stream, with eleven attached input viewers. Capture is live/unmuted at 1440×900 with a 15 FPS track setting. Codec is VP8 and encoder implementation is libvpx; this establishes software encoding, not a demonstrated encoder fault.

Across 59.978936 seconds, encoded/sent frames increase 150483→151277 (794 frames), bytes increase 231007808→231764010 (756202 bytes), and total encode time increases 1134.623→1138.959 seconds. Derived delivery is 13.24 FPS, approximately 100.86 kbit/s video payload and 5.46 ms encoding per frame. Quality limitation reason is none; ICE candidate pair succeeds with 12–18 ms RTT. These prove outbound activity, not nonblack pixels or receiver decoding.

The same inspected log shows unchanged discovery summaries at 06:57:13.700, 06:58:16.899, 06:59:19.669, 07:00:22.585, 07:03:30.993 and 07:04:33.629 UTC, consistent with minute coalescing instead of the earlier 5–6 second repeats. Immediate changed-summary behavior and matched CPU improvement remain unverified.

Nearby process snapshot (`a1971c68-c081-4f74-8276-4154b619f71d`) reports renderer 33920 at 7.5%, replayd at 10.6%, WindowServer at 19.8%, Chrome GPU 61652 at 1.2% of one core. Aggregate system metrics report CPU 20.4% and memory 67% (`ee5495e5-b4ee-4c43-a9fa-c7604247acc6`). This is not a controlled before/after workload. No duplicate capture or encoding is demonstrated, so no media settings or active attachment lifecycles were changed.

Latest coordination restricts this task to capture/publisher ownership and prohibits new viewers until the serialized viewer handoff. Remaining gates: paired receiver/playback and hidden/active measurements, actual readable stream/input recording and dispatch evidence, changed-summary immediacy, and native helper cache-hit/capture proof. All three todos remain open; publisher counters alone do not complete the combined publisher/viewer measurement todo.

## Validation procedure

1. Record current publisher session, RTP reports, capture settings, encoder implementation, and process CPU together. Separate publisher renderer, OS capture/replayd, WindowServer, browser GPU and viewer renderers. macOS process CPU percentages are fractions of one core, not the whole machine.
2. Use one owned background viewer on the stable authenticated product route. Retain its exact tab ID, renew the supported automation activity lease, and serialize same-display checks with other tasks. Never foreground a recursive desktop self-view.
3. Record inbound frame/decode deltas, rendered/dropped frames, visibility, client activity and receiver lifecycle across visible/hidden transitions. A hidden-tab flag alone does not prove the receiver stopped.
4. Compare the same capture content and interval with and without the owned viewer. Do not close user viewers or restart Chrome/the supervisor. Close the exact self-test viewer after evidence capture.
5. Preserve text clarity, input and responsiveness. Change media or lifecycle behavior only after measured attribution; validate the resulting sequence with a recording plus dispatch evidence.

## Current investigation status (2026-09-07)

Supporting CPU snapshot: publisher PID 45210 23.6%, replayd 32.2%, WindowServer 55.5%, Chrome helper/GPU PID 62596 60.7%. This snapshot does not attribute causality. Existing publisher heartbeats show a shared source and multiple input viewers but did not include encoder counters.

At 2026-09-08 00:02:40 UTC, a fresh OS sample reported 515 processes, 75 runnable processes, 3,440 threads, load averages 180.48/128.66/102.28, 42.36% user CPU plus 57.63% system CPU (0% idle), 14 GB used, 81 MB unused, and 5,629 MB compressed. First-sample `top` per-process CPU values were zero and are not attribution evidence. A subsequent `ps` sample measured local Electron main PID 10583 at 102.9% of one core, WindowServer 83.9%, packaged main PID 99653 at 73.4%, replayd 64.9%, fseventsd 55.1%, Chrome GPU 52.4%, public worker PID 69420 at 43%, and publisher PID 45210 at 32.3%. These establish machine-wide contention; they do not isolate SFU, encode or per-viewer decode cost. Evidence: `24b98c57-0728-47e2-b9fa-7ec1d30f0756` and `882d088d-abdd-43e5-82f8-92fef57f6a3e`.

A second owned background production tab (694852927) rendered only the Aglit loading logo. The exact screenshot was inspected: `/session-assets/aglit-agle-agent/task-14174657-4c3a-4f10-93e8-14c3710228a0-69a1e345-332b-4e8e-bd1d-efe02df5c355/browsers/694852808/screenshots/view-1788825392514.png` (capture `f5090ccb-9e4a-4395-aa88-28269b480ffa`). Script and DOM reads failed native messaging; same-tab local navigation exceeded 45 seconds. This is startup/blocker evidence, not stream completion proof. The exact second tab was closed. AGLE-2172 received the process attribution and viewer ownership handoff.

At 2026-09-08 00:53 UTC, publisher PID 45210 used 11.8% of one core, replayd 20.0%, WindowServer 34.6%, and Chrome GPU PID 61652 24.1%; tccd used 89.3% and packaged main PID 99653 68.3%. Evidence: `548cd4f4-d8e8-4dab-8892-4529885f6d43`. This unmatched workload snapshot is not a before/after improvement or encoder attribution. Tab 694853143 again showed only the loading logo in the inspected image `/session-assets/aglit-agle-agent/task-14174657-4c3a-4f10-93e8-14c3710228a0-69a1e345-332b-4e8e-bd1d-efe02df5c355/browsers/694852989/screenshots/view-1788828879239.png` (capture `328a4a18-4a52-4a5b-b46f-c30989bd3bb9`). Browser readiness inspection failed; no video receiver or input behavior is established. The existing local-development owner received this blocker and a request to notify this task when the real product and serialized measurement slot are available (`4c7341ec-ed82-4b26-8431-ad425b5dada9`). Measurement, removal of confirmed redundant work, and behavior validation remain open. On resumption, the local-development owner explicitly kept the measurement slot closed at 2026-09-08 01:00:52 UTC because authenticated routing alignment and browser capture remain unresolved (timeline inspected via `214636a8-8b35-4ad6-a4d0-300dc53fe841`). Sender encoding configuration has been added to the existing diagnostic sample for subsequent attribution; it has not yet been exercised by a live publisher. The focused publisher-file ESLint check returned exit 0 and the terminal returned to its prompt (`0da8e381-f609-46f9-ada1-832e05ab419e`); it emitted the repository's ESLintIgnoreWarning. This supports source validation only and does not satisfy the live measurement gate.

At the 2026-09-08 00:52 UTC resume, `ps` reported publisher PID 45210 at 37.6%, replayd 40.1%, WindowServer 78.7%, packaged main PID 99653 at 66.2%, and local Electron PID 70303 at 26.3% of one core (tool `d00d678e-162f-4551-b4bb-46534772402c`). This is another contention sample, not encoder attribution. Owned background tab 694853143 in window 694852989 reached `https://console.aglit.ai/remote-access` and showed only the loading logo. The exact frame was inspected through `fdcafdf9-6e20-4890-a4e2-602c94177fbc`: `aglit-ai://session/sessions/task-14174657-4c3a-4f10-93e8-14c3710228a0-69a1e345-332b-4e8e-bd1d-efe02df5c355/browsers/694853143/live-stream/browser/694853143/frame-1788828884186-2zarba.png`. Same-tab local product navigation failed with native-messaging timeout. A deferred close result confirmed that exact tab was closed (`c61a4449-5dcf-4eff-98d9-0c5a23d686ee`). No desktop self-view was started, encoding settings were unchanged, and publisher/Chrome processes were preserved. Coordination was queued through `64a43178-11e9-4a0b-a7e2-a157cd6cadb4` for publisher diagnostics and serialized viewer verification.

Production proof remains open: owned background tab 694852925 hit a busy debugger twice and a native-messaging timeout; the exact tab was closed successfully. The packaged app rejects execute-js diagnostics. No live encoder measurements, before/after improvement, input validation or screenshot proof has been established. The new heartbeat code requires the parent-coordinated local runtime validation; this task does not authorize a deploy or a publisher restart.
