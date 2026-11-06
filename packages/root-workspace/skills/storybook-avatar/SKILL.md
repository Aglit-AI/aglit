---
name: storybook-avatar
description: Create and customize speech-reactive storybook avatars in voice mode using GIFs, images or original VRM files; set voice and background, author actions, import, download and export assets.
---

Use `p1_avatar` in the user's existing agent/chat/device scope. User controls and agent calls invoke this same tool. `get` returns the persisted scene; `set_avatar`, `set_background`, `set_voice`, `create_action`, and `play_action` change it. `import_asset` copies a user-selected local GIF, PNG, JPEG, WebP or VRM into this chat's asset directory and returns its authenticated URL. Follow with `set_avatar` or `set_background`. `export` returns a download URL for the scene JSON. `download_asset` downloads a public HTTPS asset into this chat and returns its authenticated URL and local path. For a site requiring login, download through the existing browser tools and then import the returned file. Never execute a downloaded asset.

Prefer GIFs and still images for a live storybook. Retain original VRM bytes when switching to 3D. Keep avatar rendering separate from the Codex voice harness: do not start another microphone, TTS service or chat. A voice selection changes only this chat's cosmetic preference and applies at the next voice start; it cannot grant voice capability or change the provider account.

## Preparing a character

Use the existing Lucas GIF/image when available. Do not replace it with an unrelated generated character. Ask for the exact asset if unavailable. For a new character use an authorized image source or the image-generation workflow. Preserve its license/attribution and reference proportions.

Export a transparent PNG/WebP idle frame and optionally a transparent talking GIF. Keep the canvas, camera, baseline and character size identical between idle, speech and action images so switches do not jump. GIF transparency has a single alpha threshold: use PNG/WebP for soft edges or export frames over the intended background to avoid halos. Avoid background colors baked into a character intended to overlay arbitrary scenes.

Create a short seamless idle loop (breathing/blink), a separate talking loop, and named action clips. Use a small palette and a modest canvas (for example 512 px); confirm loop timing, edges and file size on the actual screen. For GIF conversion with FFmpeg use palettegen followed by paletteuse; retain a lossless source. No conversion tool is implicit: use the installed media tool or document the missing dependency.

`set_avatar` accepts `{name, format: image|gif|vrm, url, talkingUrl?, spriteSheet?, mouth?}`. A talkingUrl is visible only during confirmed assistant speech; otherwise the idle asset is restored immediately. With no talking asset, optional mouth percentages `{x,y,width,height}` place a simple open-mouth overlay on a still image. Tune coordinates on the actual character (center x/y, maximum width/height); never guess them for an unknown face. An untouched GIF is a valid fallback but cannot be accurately lip-synced internally.

## Sprite demo adapter

The optional Lucas sprite uses the earlier demo’s layered atlas approach inside the real shared renderer, with gaze, blinking, breathing and mouth output. It is a 2.5D sprite renderer, not a Cubism model3/moc3 loader. Pass `format: image` and `spriteSheet: {columns, rows, idleFrame, blinkFrames}` with zero-based frame indexes in row-major order. Use equally sized cells and align the neutral and blink faces. Mouth percentages refer to a single cell. Keep a matching GIF/portrait fallback. The bundled transparent Lucas atlas is two columns by one row, idle frame 0, blink frame [1], and mouth center (52.7,68.1), width 6, height 3. The default is its matching transparent GIF; the default background is storybook-meadow.webp.

Avatar persistence, validation, downloads and actions live in `runtime-api/src/node/avatar`; the first-party tool adapter supplies the authenticated profile and chat scope. All three clients use the same `runtime-ui` stage, dialogue, controls and existing Codex voice harness. Do not create another model/audio loop.

## Mouth and actions

The shared presentation hook drives the mouth from assistant output amplitude. Native speech start/end events fall back to a bounded rhythmic envelope when amplitude is unavailable. Silence, interruption and stop close it; microphone activity must not move the assistant mouth. The shared three-vrm loader normalizes VRM0/VRM1 expressions and drives `aa`, blinking, humanoid pose and spring-bone updates. A model must supply a mouth expression to animate that shape. FBX retargeting is outside this mode.

`create_action` accepts a clip `{name, motion: wave|nod|bounce|none, durationMs: 200..30000, url?}`. An optional GIF/image replaces the character for the bounded action. `play_action` uses its saved name; expired actions must not replay after reopening. The default scene has no actions or action buttons. Agents can create optional actions only when requested. Procedural wave/nod/bounce move the whole character; they are not skeletal VRM animations. Reduced-motion settings disable procedural movement and display one frozen GIF/image frame; speech-driven mouth movement remains available.

## Verify

Save through the tool, then `get` the same agent/session/device to confirm persisted state. Open voice mode, verify the person icon toggles the avatar, and confirm chat input, approvals and live streams still work. Verify idle, actual assistant speech, interruption, action expiry, close/reopen and failed-asset recovery. Capture screenshots of the actual product with source/profile provenance; label a fixture or preview honestly. Do not claim live voice or physical-phone acceptance from simulated speech.

## Entry point and runtime access

The Desktop product and its source browser view are named **Aglit Computer Use**. Start with the normal chat composer’s voice button. Avatar mode is opt-in: only after voice mode is entered does the person icon appear; pressing that icon shows the avatar. Do not send users directly to a forced avatar/voice preview URL or enable the avatar automatically. Unavailable voice must report the selected account’s missing capability rather than hide the voice button or claim microphone capture.

For avatar operations, use `p1_avatar` through the existing scoped tool transport: local authenticated `POST /agents/{employeeId}/tools/execute` (MCP `tools/call` envelope) or the generated RuntimeAPI `executeTool` method in native/mobile clients. The remote route is declared in `remote-api.openapi.yaml`; use the authenticated encrypted device channel with the original agent/session/device binding. A local filesystem path for import refers to the runtime device, not automatically the phone. Mobile remote-device sessions use these routes and the shared UI. The standalone “This Phone” native dispatcher does not yet register p1_avatar; do not advertise local on-phone avatar tool support until that adapter is implemented and verified. Physical mobile acceptance is separate from browser layout checks.


Validate through https://aglit.app and its normal signed-in Console. Do not substitute a localhost browser bridge or component preview for acceptance. Preserve account and device authorization.
