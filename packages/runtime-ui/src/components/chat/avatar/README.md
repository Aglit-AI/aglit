# Talking avatar integration

ChatDialog keeps the standard header and ChatInputPanel. In speech mode a black
switch floating at the top right below the header covers only the timeline. It defaults off and
resets when the chat or speech mode changes. The mounted timeline retains its
scroll position; while covered it is invisible, inert and hidden from accessibility.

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
get/set_avatar/set_background/create_action/play_action and import/export;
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
