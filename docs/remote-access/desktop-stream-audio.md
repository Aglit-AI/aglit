# Desktop stream audio

Desktop WebRTC streams support two independent audio directions:

- **Speaker audio** captures host system output with the desktop stream and publishes it as a
  remote audio track. The viewer keeps the media element muted for autoplay until the user enables
  speaker audio, then unmutes that same element.
- **Viewer microphone** captures an audio track in the viewer only after the user enables the
  microphone. The host accepts that negotiated track only for sessions that requested microphone
  audio, plays it through a dedicated audio element, and detaches it when the WebRTC session closes.

```mermaid
sequenceDiagram
  participant Viewer
  participant Peer as WebRTC peer
  participant Host
  Viewer->>Peer: Enable speaker audio
  Host->>Peer: Publish desktop video + system audio
  Peer-->>Viewer: Remote MediaStream
  Viewer->>Viewer: Unmute playback element
  Viewer->>Peer: Enable microphone + publish mic track
  Peer-->>Host: Viewer audio track
  Host->>Host: Play track through host audio element
  Host->>Host: Pause and detach audio on session cleanup
```

Both controls are deny-by-default. A disabled speaker remains muted, and an unexpected viewer audio
track is ignored unless the session explicitly requested microphone forwarding.
