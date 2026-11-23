# Generated audio playback
> Readable guide: [Voice](../.aglit/wiki/product/voice.md). This file remains the working note.


> Tool contract update — November 4, 2026: legacy tool calls and acceptance procedures below are historical where they conflict with [current runtime tools and chat continuity](agent-guidance/current-runtime-tools.md). Use native commentary/final answers and current advertised controls; retired tools must not be invoked. Preserve recorded evidence without treating it as current operational guidance.

Immediately after generating or editing requested music, or when a user asks
to listen to a generated or downloaded song, call
`p1_system` with `action: "play_audio"` and the local audio `path`.
`copy_to_session` defaults to `true`: the tool preserves an independent copy
under the active agent session's `artifacts/audio/<unique-id>/<filename>`.
It returns a scoped `sessionAssetUri`, emits a live `play_media` request, and
publishes a file stream that the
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
    System->>Chat: play_media with unique playback ID and scoped asset URI
    System->>Chat: publish file stream for persistent preview
    System-->>Agent: sessionAssetUri, audio ready
    Chat->>Assets: authenticated media fetch
    Chat->>Chat: attempt immediate playback; offer Play if blocked
```

The existing session asset authentication and authorization apply to the
preview and link. No public media route is added. `copy_to_session: false`
remains an explicit opt-out for local-path consumers and does not publish a
remote audio player.

The shared chat handles live audio requests with a visible, dismissible player.
Each new generation/edit can play immediately; duplicate event delivery and
historical chat hydration do not replay audio. Closing the player or chat stops
playback. Browser autoplay policies can require a tap. The tool reports that the audio
is ready, rather than claiming the listener heard it. The stream preview
enables Play once its authenticated source is ready, without waiting for
metadata that mobile browsers may defer until a user gesture. Loading and
playback failures are visible in the player. File links use native audio
controls through `SecureAudio`.

Playback still depends on browser codec support. This change does not convert
unsupported source formats. `start_time`, `end_time`, and `duration` remain
legacy event parameters; the file preview plays the underlying audio file.

## Diagnosed failure

The old `play_audio` path can return success and a local Windows file path
without a `sessionAssetUri` or file-stream player when `copy_to_session` is
omitted. This was confirmed in an existing song chat with a readable PCM WAV
file. A playback receipt does not establish browser playback or prove that
the agent listened to the song. The default session copy and published player
address that delivery gap; use returned scoped asset links for the user.

The root assistant prompt also requires a current `p1_todo` `view` before
`respond_to_user` (Reply to User). All session todos must be completed or
cancelled. Pending work continues; a concrete missing user answer uses
`request_clarification` while preserving unresolved todos. Agents must not
cancel unfinished work merely to permit replying. This is prompt guidance;
it does not add a new runtime rejection to the reply API.

The inherited `music_creation` skill directs agents to play each generated or
edited result immediately. The root prompt and voice guidance explain that
voice clips may contain background music, subject to microphone capture and
echo cancellation; playback is not proof a recording exists. Use scoped
`list_speech_clips` searches to find and inspect the intended recording.

## Focused validation

Thirteen component/helper checks cover copying, native file previews, live
playback, duplicate/history isolation, autoplay rejection and stopping on close.
A local browser harness using the real player and event subscription played a
four-second PCM WAV from start to end automatically (native media readyState 4,
currentTime 4, ended true). That harness substitutes the authenticated-source
boundary; it is not proof of deployment or authenticated playback on Joe.
