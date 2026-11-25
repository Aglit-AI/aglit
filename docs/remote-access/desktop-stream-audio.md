# Desktop stream audio

Desktop streams use the authenticated direct WebRTC session for both audio directions.
Media travels directly between viewer and host over DTLS-SRTP;
the provider-terminated fanout paths stay disabled by `remote-media-transport-policy.ts`.

- **Speaker audio** requests native desktop loopback only after the viewer enables sound.
  The speaker preference participates in the viewer binding key: enabling it replaces a
  video-only capture instead of only unmuting an element with no audio track. Playback
  starts in the button gesture so browsers can authorize sound. Native capture requests
  `restrictOwnAudio` to avoid sending forwarded microphone playback back to the viewer.
  The host admits one native system-audio capture at a time, bound to the WebRTC session
  that started it. Every connection that wants sound for the same display shares that
  capture (`nativeScreenControlAudio.ts`) and gets its own clone of the track. When the
  connection that owns the capture closes or reconnects, ownership passes to another
  connection that still wants sound, so a second viewer or a reconnect does not silence
  the others.
- **Viewer microphone** requests local microphone permission only after the viewer enables
  sharing. The host accepts the track only for that explicitly authorized session and
  routes it with `setSinkId` to one installed, recognized virtual cable output. It never
  plays forwarded microphone audio through the host's default or physical speakers.

## Host setup

Native speaker capture on recent macOS uses Electron's CoreAudio Tap path. The packaged
app includes `NSAudioCaptureUsageDescription`; allow **System Audio Recording** on the
remote computer. An unpackaged app launched by a terminal/IDE can require that launcher's
permission. An ended audio track is unavailable, even when video capture succeeds.
See [Electron desktop audio capture](https://www.electronjs.org/docs/latest/api/desktop-capturer/).

Making viewer audio available as an OS microphone requires an installed virtual audio
cable. WebRTC itself does not create a recording device.

**On-demand install.** When a viewer shares their microphone and the remote computer has
no cable, the host calls `remote-desktop:setup-microphone-cable`
(`electron/microphone-cable-setup.ts`) and then waits for the device to appear:

- **Mac** installs the bundled, Developer ID-signed **Aglit Microphone** driver into
  `/Library/Audio/Plug-Ins/HAL` and restarts the CoreAudio server (sound pauses briefly).
  macOS shows its administrator prompt on the remote computer; the viewer can answer it
  through the stream.
- **Windows** downloads the official VB-CABLE pack from vb-audio.com (pinned SHA-256,
  vendor signature checked) and runs its silent installer elevated. The Windows consent
  prompt is on the secure desktop, which the stream does not show: someone at the computer
  must approve it unless Aglit already runs elevated. VB-Audio asks for a restart to finish.
  VB-CABLE is donationware from www.vb-cable.com; deployments to organizations whose users
  never see it need a VB-Audio licence.
- One install runs at a time. A declined or failed attempt is not prompted again for ten
  minutes. Default audio devices are never changed by Aglit; confirm on Windows that the
  installer left the default playback and recording devices alone.

Recognized cables:

- On Mac, use a single BlackHole or Soundflower device. Select that device as the input
  in the remote app (or the remote computer's recording settings).
- On Windows, use a single VB-CABLE endpoint: Aglit sends to **CABLE Input**; the remote
  app records **CABLE Output**. The separately named CABLE-A/B Input endpoints are supported.
- Multiple matching outputs are rejected rather than choosing an arbitrary destination.
  Hidden device labels, denied output permission, an absent cable, or unsupported
  `setSinkId` produce a microphone warning. Retry after making the route available.

Normal Mac guest setup installs the verified official BlackHole 2ch package inside the
remote guest; see [fresh OS setup](../agent-guidance/fresh-os-bootstrap.md). Streaming
keeps the computer's default audio devices unchanged. Keep the microphone cable separate
from system speaker output. Speaker capture never
falls back to an audio input: an installed cable may carry another viewer's microphone,
so neither its name nor the default input establishes that it contains system sound.
Unsupported or denied native loopback produces a warning while video remains available.

### Local macOS development identity

For certificate-free local development, prepare the Dev bundle with `CSC_NAME=-` and
`SKIP_CODE_SIGNING=0` (or unset `SKIP_CODE_SIGNING`). This explicit Dev-only mode seals the
renamed app and its helpers after bundle changes, checks the expected app identifier and
recursive signature validity, and reuses an unchanged valid seal. `SKIP_CODE_SIGNING=1`
still skips signing. Packaged release signing is unchanged; a live Dev bundle is preserved
until its owned processes stop. Ad-hoc Dev verification permits the intentional resource
and runtime symlinks outside its cache; certificate-signed verification remains strict.

Concurrent task worktrees must use distinct, stable `AGLIT_DEV_BUNDLE_ID` values, for
example `ai.aglit-dev.desktop.audio20261020`, and can set `AGLIT_DEV_ELECTRON_NAME` to a
matching task-specific display name. Keep these values in both preparation and launch
environments. Two active Dev apps with the same bundle ID can show one recording row
whose stored code requirement belongs to the other app. Change the task's identity only
after its exact owned processes stop; preserve other owners' running apps.

After changing a Dev signature, macOS can retain a recording permission tied to its old
code requirement. Quit that exact Dev app and remove/re-add it through **Privacy & Security
→ Screen & System Audio Recording**, then relaunch it. Also approve **System Audio Recording
Only** when requested. A visible old enabled row does not establish access for the new
signature. Keep the granted bundle unchanged during the audio check; future changed ad-hoc
builds may need the same normal regrant. Approve any subsequent native screen/window-picker
consent normally; the recording rows alone do not prove a successful capture.

```mermaid
sequenceDiagram
  participant Viewer
  participant Peer as Direct WebRTC peer
  participant Host
  participant Cable as Virtual audio cable
  participant App as Remote desktop app
  Viewer->>Viewer: Enable sound (play/unmute in gesture)
  Viewer->>Peer: Negotiate speaker capture
  Host->>Peer: Desktop video + native system audio
  Peer-->>Viewer: Remote audio/video tracks
  Viewer->>Viewer: Enable mic and grant permission
  Viewer->>Peer: Negotiate and send microphone track
  Peer-->>Host: Authorized viewer audio track
  Host->>Cable: Select explicit output, then attach/play track
  Cable-->>App: Recording input selected by remote app
  Host-->>Viewer: Audio warning if capture/routing unavailable
  Note over Viewer,Host: Audio warnings preserve live video and input
  Viewer->>Viewer: Disable mic/disconnect: stop exact owned tracks
  Host->>Host: Disconnect: mute, pause and detach cable playback
```

Both controls default off. Late microphone acquisitions are stopped after cancellation
instead of attaching to a replacement peer. Missing capture/routing and permission failures
show an audio warning and release unused microphone tracks; they do not terminate the video
stream. Retry with the relevant audio control after correcting the remote permission/route.

The direct transport already supplies encrypted endpoint media. Any future replacement must
also preserve authenticated device/session scope and avoid server media termination before
claiming the same encryption boundary. RustDesk currently has an
[open microphone-forwarding change](https://github.com/rustdesk/rustdesk/pull/16474)
that excludes web/iOS sending; Guacamole's
[proxy architecture](https://guacamole.apache.org/doc/gug/guacamole-architecture.html)
terminates desktop media at its gateway. Neither removes our cross-platform audio routing
and embedded-viewer integration work.
