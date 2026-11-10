# Talking avatar integration

ChatDialog keeps the standard header and ChatInputPanel. In speech mode a black
switch floating at the bottom right just above the standard composer covers only the timeline. It defaults off and
resets when the chat or speech mode changes. The mounted timeline retains its
scroll position; while covered it is invisible, inert and hidden from accessibility.
Live-stream navigation thumbnails remain outside the covered area. In voice mode
they use snapshots rather than creating additional WebRTC viewers.

Use AvatarScene from ./AvatarScene.tsx. Its AvatarSceneProps contract takes:
- asset: AvatarAsset (shared contract in packages/types/src/storybook-avatar.ts).
- background?: { color: string; url?: string }.
- speaking: boolean, listening: boolean (actual user speech, not an open microphone).
- processing?: boolean (actual pending assistant work).
- inputActivityAt?: number (epoch timestamp of latest user text).
- audioLevel?: number | null (output speech amplitude 0–1).

Asset formats:
- VRM: { name, format: 'vrm', url }. Uses the existing VRM 0/1 renderer.
- GIF pair: { name, format: 'gif', url: idleGif, talkingUrl: speakingGif }.
- Image: { name, format: 'image', url }.
- Sprite atlas: add spriteSheet: { columns, rows, idleFrame, blinkFrames }.
- Optional mouth: { x, y, width, height } in image percentage coordinates for
  a single portrait/GIF without a dedicated speaking asset.

Provide transparent GIFs/PNGs. talkingUrl takes precedence over the generated
mouth overlay. GIF/image selection switches with actual speech playback;
VRM uses its aa expression. Null amplitude uses the default mouth envelope.
The renderer honors reduced motion and uses authenticated SecureMedia loading.
No separate microphone, TTS connection or speech session is created.

The mouth rectangle is only an optional image/GIF fallback. VRM files provide
their own facial expressions and never use these coordinates. An authored
talkingUrl also replaces the overlay. Keep the rectangle for the current Lucas
GIF defaults, which still rely on it for speech-driven mouth movement.

Automatic states are optional activity bindings, not the complete animation
catalog. Users can create named actions backed by their own GIF/image URLs and
play them with p1_avatar play_action. Built-in wave/nod/bounce motions are small
renderer effects; importing a VRM avatar does not currently import arbitrary VRM
animation clips.

ChatDialog uses AvatarScene directly and passes the selected asset from its
scoped storybook settings. Default Lucas assets belong to the preset catalog,
not to a character-specific scene component.
For persisted agent-controlled changes the existing p1_avatar tool supports
get/set_avatar/set_background/set_voice/create_action/play_action, import_asset,
download_asset and export;
use its scoped state through useStorybook when adding a settings integration.
Do not add a second asset loader or voice transport.

Example:
<AvatarScene
  asset={{ name: 'Custom', format: 'gif', url: '/models/idle.gif', talkingUrl: '/models/talking.gif' }}
  speaking={speechPlaying}
  listening={microphoneRecording}
  audioLevel={speechOutputLevel}
/>

The actual chat reads persisted p1_avatar state through useStorybook only while visible. Its default Lucas GIF is bundled with runtime-ui so it does not depend on a Desktop-only /models public folder. Custom asset URLs continue through SecureMedia.

The default office plate is bundled as src/assets/avatars/lucas-office-v1.png.
Its image-generation prompt and provenance are in lucas-office-v1.prompt.txt next
to the asset. The background is opaque; the Lucas GIF keeps its own transparency.
Both defaults resolve through avatarAssetSource, including web and mobile builds.

Customization requests retain employee, chat and device scope through executeTool.
Web and mobile clients connected to a host use that host's p1_avatar provider.
A phone-local runtime must advertise/implement the tool before offering mutations;
do not infer local-native tool availability from the renderer's supported formats.
New Chat shows Voice while empty, or Send for text/attachments. Existing chat keeps
Voice alongside Send when a draft or attachment exists.


## Consistent default personas
The computer name generator chooses from the explicit masculine/feminine catalog
in types/employee-persona-defaults.ts. Names are persisted once, never rerolled on
render. generatedEmployeeVoiceGender recognizes only this catalog; custom names
are not assigned a gender. Explicit employee voiceGender and realtimeVoice win.
The same gender chooses defaultStorybookForEmployee and the existing Codex voice
catalog (masculine=breeze, feminine=maple). Saved per-chat p1_avatar set_voice wins
on the next voice call. The scene reads through the same tool, including when
the avatar is toggled off. A missing avatar tool never disables ordinary voice.
Male Lucas uses the approved transparent GIF; female Lucas uses its matching
transparent GIF encoding of its portrait and the same output-driven animated mouth. Happy is a default
1200ms bounce action; play_action keeps speech mouth movement active.
Persisted custom avatars/backgrounds/actions remain untouched.


AvatarBackdrop is shared by the chat body while the avatar is visible. It spans
the stream-thumbnail row and the covered timeline, with one bottom-aligned, cover-scaled white-and-blue illustrated office
image; header and composer keep their standard surfaces. The backdrop wrapper ends before the footer so it cannot tint the standard chat input. The child AvatarScene
receives a transparent background to avoid a second crop or a seam. Older hosts
that return the original unconfigured gray Lucas snapshot are normalized to the
office default. Explicit configured scenes and custom backgrounds are preserved.


New ordinary employee profiles now persist withEmployeeVoiceDefaults before saving,
rather than inheriting a hardcoded Cartesia female ID. Duplicate display names
retain the original selected gender through persisted provider settings. Both Lucas
defaults use real transparent GIF assets; the v3 male and female idle GIFs contain actual open/closed/open blink frames.
Speech still uses the runtime output-driven mouth, not authored visemes.
Raw Live2D model3.json/moc3 models are not supported by the current renderer contract;
set_avatar rejects that format rather than interpreting it as a GIF or VRM.

## Expression states

AvatarAsset.states optionally maps idle, looking, listening, thinking, happy,
frowning and surprised to { url, mouth? }. Missing states use the original asset;
custom assets, talkingUrl, mouth, backgrounds and persisted actions are preserved.
State URLs use the same authenticated asset resolver as the base avatar.
New Lucas defaults use versioned v3 GIFs from aligned generated atlases. Their idle
loops hold open eyes 4300ms, closed eyes 140ms, then open eyes 900ms. Other state
GIFs are single-frame expressions, not claimed animated clips. Original assets
remain available. Atlas artwork/provenance is alongside the GIFs.

Quiet idle blinks, with a brief gaze every 12 seconds. Actual user speech or the
latest user text gives listening; text recognition expires after 1800ms.
Processing gives a 1400ms thinking expression after 900ms, repeating after 4800ms
of neutral processing. Stopping processing cancels it immediately. Reduced motion
disables automatic gaze/thinking and uses a static GIF poster.
Named Happy/Smile, Frown/Sad and Surprised actions choose expressions when present.
An explicit action URL keeps its established override. Actual output speech always
uses the base avatar/talkingUrl and its output amplitude mouth, even with a live mic.
No new controls, voice transport or animation dependencies are added.

Source/asset inspection and bounded compilation do not establish product acceptance.
Record actual dev.aglit.ai evidence and remaining gaps in the current rolling dev-swarm PR.

Expression GIFs stay mounted and preload through SecureImage; the previous decoded portrait remains visible until its replacement loads. Listening holds for 450ms across syllable gaps to avoid rapid pose changes. The waist-up Lucas cutout is bottom-aligned to the scene edge and illustrated foreground ledge, rather than positioned as a full-body figure on the floor. Explicit custom voices still take precedence over the youthful Breeze/Maple defaults.

Lucas male v5 is the approved full-body trainer design. All eight atlas cells share an identical 233×510 opaque silhouette bound after extraction. Idle uses neutral/blink/neutral only; looking/listening/thinking contain no Happy/frown/surprised frames. Emotion art is selected exclusively by explicit named agent actions. His calibrated mouth is x48.5%, y38.1%, width7%, height2.2%. Female v5 now uses a matching hat-free developer design with dark hair and a ponytail. Both defaults preserve customized assets and explicit voices.

Female v5 is cropped identically across its eight generated atlas cells (248×500 at x70,y30 within each 362×543 cell), retaining head/feet padding and transparent alpha. Idle holds neutral 3600ms, blink 160ms, neutral 960ms (verified exported GIF delays). Looking/listening/thinking and explicit emotions are separate expressions; only idle is a multi-frame GIF. Mouth calibration: x44.4%, y34.8%, width7%, height2.2%. Older bundled female v3 references normalize to v5 without replacing custom state URLs or mouth coordinates.
