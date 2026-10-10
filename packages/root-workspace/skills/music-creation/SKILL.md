---
name: music-creation
description: Generate, edit, and deliver songs or music with immediate playback in the current Aglit browser or mobile chat. Use for requested music creation and revisions, including lyrics or melody changes.
---

# Create and play music

Use the user's requested provider when specified. Otherwise prefer the available
`p1_music` workflow; inspect its capabilities before submitting a job. Use a
matching music website skill when the requested provider requires it or the
primary workflow is unavailable. Keep revisions in the original task and chat.

1. Capture the requested lyrics, style, melody, length, and specific changes.
   For a referenced recording, use `p1_system` `list_speech_clips` and returned
   audio paths. While voice capture is active, clips may include music played in
   the background (including the agent's playback), depending on microphone
   capture and echo cancellation. Search a recent time window with relevant
   transcript/tag filters and inspect the returned clip; playback does not prove
   a recording exists, and the newest clip is not always the intended one.
   Track generation, edits, review, and delivery with concise todos.
2. Generate or edit through supported tool actions. Reuse the same idempotency
   key if retrying an uncertain job submission. Poll the returned job ID with
   `get_job`; retrieve completed audio with `get_asset`. Preserve the original
   and distinguish each revision. Do not substitute transcription or a score
   for a requested audio result.
3. **Immediately after each completed generation or edit, play the result.**
   Call `p1_system` with `action: "play_audio"` and the returned local
   `audio_path` or `asset_path`. Leave `copy_to_session` enabled. Do this before
   further analysis, optional edits, or the final reply; don't ask whether the
   user wants to hear the music they just requested. Respect an explicit request
   for silence or a stopped/paused task.
4. Use the returned `sessionAssetUri` for the song link. The open browser/mobile
   chat attempts playback and shows an audio player. Browser autoplay may need
   one tap; say “Tap Play” only if required. A successful tool receipt means the
   player was requested, not that sound was heard or that the agent listened.
   If delivery fails, inspect the actual file and scoped media/player error,
   recover the same result, and retry playback rather than regenerating music.
5. Inspect truncation flags and the requested edit boundaries. Keep listening
   review separate from playback delivery. ASR and note transcription are
   diagnostics, not proof that a vocal melody or lyric edit sounds correct.
   Never claim to have listened unless an available audio-capable tool actually
   analyzed the audio. Disclose a draft or an unverified requirement honestly.
6. Check current todos before Reply to User. Complete verified steps with
   matching evidence. Leave genuine review blockers open and use clarification
   only for a concrete missing user answer/action; do not cancel unfinished work
   merely to reply. When all todos are done or legitimately cancelled, deliver a
   concise message with the playable song link and any material limitation.
