# Generated audio playback

When a user asks to listen to a generated or downloaded song, call
`p1_system` with `action: "play_audio"` and the local audio `path`.
`copy_to_session` defaults to `true`: the tool preserves an independent copy
under the active agent session's `artifacts/audio/<unique-id>/<filename>`.
It returns a scoped `sessionAssetUri` and publishes a file stream that the
shared browser/mobile chat renders as an audio player. Share that URI in the
reply so clicking the link also opens an authenticated audio preview.
An active agent/session is required; copying errors fail the tool before
publishing playback. Repeated filenames do not overwrite prior songs.

```mermaid
sequenceDiagram
    participant Agent
    participant System as p1_system play_audio
    participant Assets as Session assets
    participant Chat as Browser/mobile chat
    Agent->>System: local path
    System->>Assets: copy into active agent session
    System->>Chat: publish file stream with scoped asset URI
    System-->>Agent: sessionAssetUri, audio ready
    Chat->>Assets: authenticated media fetch
    Chat->>Chat: user taps Play
```

The existing session asset authentication and authorization apply to the
preview and link. No public media route is added. `copy_to_session: false`
remains an explicit opt-out for local-path consumers and does not publish a
remote audio player.

Browser autoplay policies can require a tap. The tool reports that the audio
is ready, rather than claiming the listener heard it. The stream preview
enables Play once its authenticated source is ready, without waiting for
metadata that mobile browsers may defer until a user gesture. Loading and
playback failures are visible in the player. File links use native audio
controls through `SecureAudio`.

Playback still depends on browser codec support. This change does not convert
unsupported source formats. `start_time`, `end_time`, and `duration` remain
legacy event parameters; the file preview plays the underlying audio file.
