# Windows desktop-stream audio

The Windows guest must expose a working render endpoint before its desktop
publisher can capture system audio. New customer VirtualBox guests explicitly use
HDA/STAC9221, the Windows Audio Session backend, enabled audio and speaker output.
Creation reads back `audio="was"`, `audio_out="on"` and `audio_in="off"` from the
exact enrolled VM before accepting setup. This affects new creation only; existing
VM configuration, identity and resource journals are preserved.

VirtualBox host audio input stays disabled. Turning it on captures the physical
host microphone; it does not inject the remote viewer's WebRTC track into the
guest's selected recording endpoint. No microphone permission or driver
installation is part of this change.

## Shared stream integration still required

The task **Fix desktop stream audio proxying** owns shared publisher, viewer and
signaling changes. These files are reference points, not Windows-task edit targets:

- `remoteDesktopMediaProfile.ts` currently requests `audio: false` for the
  persistent publisher.
- `runtime-supervisor-capture-source.ts` returns only `video` from
  `buildDesktopDisplayMediaSelection`. The supervisor calls that function without
  audio intent. For Windows, an authorized request for system audio must request
  audio in the renderer and grant `audio: 'loopback'` in Electron. Omit the audio
  property when it is not requested. Preserve the existing source/origin/scope
  authorization; a media flag is not authority.
- The legacy `RemoteDesktopWebRtcHost.tsx` path can request speaker audio and
  accepts viewer audio when `sendViewerMicrophoneAudio` is true. Its
  `webRtcRemoteAudioPlayback.ts` helper plays that track through an ordinary
  audio element with no selected output sink. Playback is not microphone
  injection. Do not treat an incoming track, a successful `play()` promise or
  RTP packet counters as proof of guest recording-device delivery.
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
