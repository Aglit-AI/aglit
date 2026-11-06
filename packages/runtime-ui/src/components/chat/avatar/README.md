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
- speaking: boolean, listening: boolean.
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

LucasAvatarScene is the default adapter, exporting LUCAS_AVATAR and accepting an
optional asset override. Replace that asset prop to connect another character.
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
catalog (masculine=cove, feminine=juniper). Saved per-chat p1_avatar set_voice wins
on the next voice call. The scene reads through the same tool, including when
the avatar is toggled off. A missing avatar tool never disables ordinary voice.
Male Lucas uses the approved transparent GIF; female Lucas uses its matching
transparent GIF encoding of its portrait and the same output-driven animated mouth. Happy is a default
1200ms bounce action; play_action keeps speech mouth movement active.
Persisted custom avatars/backgrounds/actions remain untouched.


AvatarBackdrop is shared by the chat body while the avatar is visible. It spans
the stream-thumbnail row and the covered timeline, with one cover-scaled office
image; header and composer keep their standard surfaces. The backdrop wrapper ends before the footer so it cannot tint the standard chat input. The child AvatarScene
receives a transparent background to avoid a second crop or a seam. Older hosts
that return the original unconfigured gray Lucas snapshot are normalized to the
office default. Explicit configured scenes and custom backgrounds are preserved.


New ordinary employee profiles now persist withEmployeeVoiceDefaults before saving,
rather than inheriting a hardcoded Cartesia female ID. Duplicate display names
retain the original selected gender through persisted provider settings. Both Lucas
defaults use real transparent GIF assets; female idle is a portrait GIF with runtime
speech mouth movement, not a claimed blinking clip.
Raw Live2D model3.json/moc3 models are not supported by the current renderer contract;
set_avatar rejects that format rather than interpreting it as a GIF or VRM.
