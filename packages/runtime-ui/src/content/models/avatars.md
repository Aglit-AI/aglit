# Storybook avatars in voice mode

Start voice mode, then use the person icon to opt into the avatar. Avatar mode is off by default. The storybook frame shares the existing conversation, chat input, approvals and live stream surfaces. Avatar presentation does not acquire another microphone, create another conversation or run a separate speech service.

## Characters and scenes

The default illustrated presentation uses Lucas’s blue-haired, white-hoodie design from the original avatar reference, without bunny ears. The chibi design has tousled blue hair, subtly refined cheeks and eyebrows, and a zip hoodie over a code-symbol T-shirt. No laptop or computer prop covers the character. The default GIF has verified transparent pixels in every frame and a short blink loop, composited over the generated storybook meadow background. The optional sprite renderer reuses the earlier demo’s atlas blinking, gaze and breathing, with mouth movement driven by the existing voice output. Its matching portrait and the recovered original VRM remain available. Use Customize → Avatar to select an image, animated GIF or original VRM file. You can supply an idle asset and a separate talking asset. The talking image/GIF is visible only during confirmed assistant speech; stopping or interrupting speech restores idle. An optional mouth overlay can be configured through the avatar tool using percentage coordinates.

Original VRM 0.x and VRM 1.0 files use their `a`/`aa` expression binds for mouth movement. The shared three-vrm loader supports user-selected VRM 0/1 models, their materials, humanoid bones, expressions and spring-bone updates. Invalid files report an error; models without an aa expression cannot provide that mouth shape. FBX retargeting is outside this mode.

Customize → Background changes the paper color or scene image. Customize → Actions creates named, bounded actions using an optional image/GIF and wave, nod, bounce or no procedural movement. Actions expire rather than replay when a chat reopens. Reduced-motion preferences disable procedural movement and display a frozen GIF frame; the mouth still responds to speech.

## Voice and files

Customize → Voice selects a chat-local Codex voice preference. The existing voice harness validates it against its catalog and applies it on the next call. Provider accounts and voice eligibility retain their existing ownership and capability checks.

Customize → Files imports a file already on the selected computer, downloads the avatar, or exports storybook settings as JSON. Imported assets live in the existing authenticated chat asset directory. For an Internet asset, the agent can use `p1_avatar`'s `download_asset` action with an existing browser tab, then import the returned local file. Public downloads use bounded HTTPS transport. Authenticated-site downloads remain with the existing browser tools; importing an asset never executes it.

The default GIF uses a simple audio-driven mouth overlay; it is an approximation rather than phoneme-perfect video lip sync. Verify mouth placement on the actual clip when replacing it.

## Authoring

Read the packaged [storybook-avatar skill](../../../../root-workspace/skills/storybook-avatar/SKILL.md) for transparent images, matching GIF canvases, mouth placement and action clips. The `p1_avatar` adapter uses the shared runtime-api avatar service for validation and persistence for both agent and user controls. Desktop, Host and Mobile consume the same runtime-ui components and existing authenticated tool transport; the transcript, composer and live streams remain in the game-style dialogue frame below the avatar. Tool operations retain the runtime’s existing approval and authorization policy.

Mobile remote-device calls use the existing authenticated tool route. Standalone This Phone p1_avatar dispatch is not implemented yet; browser layout checks do not establish native phone support.

The source component lab exposes `component-preview.html?surface=storybook`. It uses the real avatar components with simulated speech and a labeled layout fixture; it is not live voice, authenticated stream or physical-device acceptance.
