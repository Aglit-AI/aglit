# Windows desktop-stream audio

The Windows guest must expose a working render endpoint before its desktop
publisher can capture system audio. New customer VirtualBox guests explicitly use
HDA/STAC9221, the Windows Audio Session backend, enabled audio and speaker output.
Creation reads back `audio="was"`, `audio_out="on"` and `audio_in="off"` from the
exact enrolled VM and verifies its HDA controller in the already validated native
configuration before accepting setup. VirtualBox omits the default HDA codec
attribute when serializing; do not require a literal `codec="STAC9221"` attribute.
This affects new creation only; existing VM configuration, identity and resource
journals are preserved.

VirtualBox host audio input stays disabled. Turning it on captures the physical
host microphone; it does not inject the remote viewer's WebRTC track into the
guest's selected recording endpoint. No microphone permission or driver
installation is part of this change.

## Shared stream integration still required

The task **Fix desktop stream audio proxying** owns shared publisher, viewer and
signaling changes. Its chat ID is `01a15ad4-9729-7533-875d-40bdfd320de4` on Allen's
Mac; report shared needs in the Windows chat, without messaging it or waiting for
cross-host access. These files are reference points, not Windows-task edit targets:

- `remote-media-transport-policy.ts` requires direct encrypted WebRTC and keeps
  provider media fanout disabled. Preserve that security boundary. The persistent
  provider publisher's `audio: false`, video-only Electron grant and video-only
  transceiver are inactive code observations, not evidence of the current direct
  stream's failure. Do not enable that path to recover audio.
- In the direct path, `useWebRtcLiveStreamViewer.ts` already sends
  `captureSpeakerAudio` and `sendViewerMicrophoneAudio`, creates a receive audio
  transceiver, and adds viewer microphone tracks when enabled.
  `RemoteDesktopWebRtcHost.tsx` passes speaker intent to `getDisplayMedia` and
  Electron's pending capture target. `main.ts` already grants `audio: 'loopback'`
  for that intent and omits audio otherwise. The host adds captured media tracks
  to the peer; the viewer aggregates audio and video tracks. Check this actual
  path, its selected endpoint and runtime version before changing negotiation.
- `RemoteDesktopWebRtcHost.tsx` accepts viewer audio when
  `sendViewerMicrophoneAudio` is true. Its `webRtcRemoteAudioPlayback.ts` helper
  plays that track through an ordinary audio element with no selected output
  sink. Playback is not microphone injection. Do not treat an incoming track, a
  successful `play()` promise or RTP packet counters as proof of guest
  recording-device delivery.
- `WindowsAudioCaptureHelper` records WASAPI loopback/microphone audio to WAV
  files. It is not a streaming injection bridge and must not be started with
  microphone capture as a substitute for viewer forwarding.

```mermaid
flowchart LR
  V[VM application audio] --> E[Guest Windows render endpoint]
  E --> L[Authorized Windows loopback capture]
  L --> P[Shared publisher audio sender]
  P --> W[Remote viewer speaker]
  M[Viewer synthetic or explicitly permitted microphone track] --> R[Scoped WebRTC receiver]
  R --> S[Explicit virtual render sink paired with selected guest recording endpoint]
  S --> C[VM application recording input]
```

The receiver needs an explicit existing virtual render/capture route in the VM,
or an equivalent native injection backend. WASAPI capture endpoints are read
sources, not buffers into which an application can write arbitrary samples.
An ordinary hardware microphone cannot be turned into an injection destination
by its device ID. Do not guess a pair from similar device names, fall back to
default speakers/microphone, silently select a different recording device, or
install a driver without the required separate authorization.

The shared contract needs to bind each receiver to the exact viewer/session and
selected route, report unavailable routes honestly, and release the old route on
mute, device removal, switch, reconnect and teardown. Unknown fields must be
rejected before side effects. Device changes need a new explicit selection;
mute/reconnect must not revive an old microphone source or leak a stale track.
Full-duplex routing must keep received viewer audio out of the outgoing system
loopback to avoid echo back to the viewer.

Concrete shared requirements, to implement schema-first in the owning task:

| Boundary | Required semantics |
| --- | --- |
| Route selection | Distinguish viewer microphone source, guest virtual render sink and guest selected recording endpoint. Browser device IDs and native Windows endpoint IDs are different namespaces; do not compare them or derive pairs from names. Use an explicitly verified route and revision bound to the existing authenticated device/session. |
| Capability/status | Report unavailable guest endpoint, unavailable injection route, denied permission and failed capture separately from a connected video peer. A stale selected device must fail closed. Never claim that a speaker playback element is a recording route. |
| Lifecycle | Serialize route changes and bind asynchronous completion to the current connection and route revision. Close the old route before unmuting its replacement; stale reconnect/device-switch work must not resume an old sink. |
| Duplex isolation | Keep received microphone playback out of system loopback; speaker mute must not grant microphone access. Retain direct DTLS/ICE/TURN transport and existing scope authorization. |

The current direct viewer uses `getUserMedia` audio processing constraints without
an explicit microphone `deviceId`. Device-switch acceptance therefore requires
the owning task's selected-source contract as well as a native guest input route.
The capture-sharing key already includes both speaker and viewer-microphone flags;
preserve that separation when extending route selection and cleanup.

## Required product acceptance

On the original registered host and its verified live guest, use distinct bounded
synthetic tones in each direction. Inspect receiver spectra/level and packet
counters in addition to the audible/visible product state. No ambient capture or
new microphone permission is needed for a synthesized viewer track.

| Case | Required evidence |
| --- | --- |
| VM to viewer | Guest-generated tone reaches the actual viewer audio receiver, with a live audio sender and increasing received audio bytes. |
| Viewer to VM | Different synthetic tone reaches the VM application's explicitly selected recording endpoint, not just a playback element. |
| Full duplex | Both tones arrive at their destinations; viewer input does not echo into the outgoing speaker stream. |
| Speaker mute | Viewer output stops and resumes as requested without losing video. |
| Microphone mute | Guest recording endpoint becomes silent; unmute restores only the current permitted/synthetic source. |
| Reconnect | Fresh scoped tracks/routes work in both directions; old tracks and sinks are closed. |
| Device switch/removal | New explicit endpoint works, old endpoint is silent, missing endpoints fail closed without opening the physical microphone. |

Do not mark these cases passed on the basis of compilation, native configuration
readback or a browser-only loopback. A missing original guest blocks this matrix.

## References

- [Electron display-media request handler](https://www.electronjs.org/docs/latest/api/session#sessetdisplaymediarequesthandlerhandler-opts)
- [Microsoft WASAPI endpoint directions](https://learn.microsoft.com/en-us/windows/win32/coreaudio/wasapi)
- [Microsoft loopback recording](https://learn.microsoft.com/en-us/windows/win32/coreaudio/loopback-recording)
- [Oracle VirtualBox audio options](https://docs.oracle.com/en/virtualization/virtualbox/7.2/user/vboxmanage.html)
- [Oracle VirtualBox audio configuration serialization](https://github.com/VirtualBox/virtualbox/blob/main/src/VBox/Main/xml/Settings.cpp)
