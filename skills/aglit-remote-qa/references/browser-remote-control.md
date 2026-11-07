# Mobile browser control of a remote computer

Use this focused check when the question is whether a mobile computer's browser
MCP tools can control a device through the Aglit web console. An authorized
existing emulator or simulator is sufficient for this check; report that
environment explicitly. It does not establish physical-phone acceptance.

## Smallest useful check

1. Use the existing signed-in QA app and normally paired target. Confirm the
   exact employee/device URL before input. For local development, use its
   configured `dev.aglit.ai` route and existing private transport; do not provision
   cloud resources or deploy a production build to obtain proof.
2. Have the mobile agent use its actual browser MCP tools to open that target's
   employee home, wait for live video, and enter fullscreen. A successful
   navigation, ready bridge, or non-zero video dimensions alone is not control.
3. Perform one harmless visible action through the rendered browser controls,
   such as opening the Mac Apple menu. Inspect a fresh emulator/device screenshot
   showing the remote effect. Then close the menu with Escape through the same
   browser input path and inspect a second screenshot.
4. Retain the original tool executions, exact target, app/source revision and
   screenshots in the owning chat. Report pointer and keyboard results
   separately. A controller may inspect the pixels when the agent's tool returns
   only DOM text; distinguish that observation from what the agent itself saw.

A desktop video is opaque to DOM snapshots: the absence of OS menu nodes does not
mean browser control is unavailable. Open the mobile computer's Browser surface
before capturing proof; its native chat preview can show a different stream.
Prefer supported browser coordinate/keyboard tools when available. If an
authorized `browser_evaluate` is used for ordinary page input, dispatch through
the rendered stream surface, not backend control endpoints.

For a contained video, map the observed source coordinate to the displayed image
using its actual dimensions and letterbox offsets:

```js
const rect = video.getBoundingClientRect();
const scale = Math.min(rect.width / video.videoWidth, rect.height / video.videoHeight);
const clientX = rect.left + (rect.width - video.videoWidth * scale) / 2 + sourceX * scale;
const clientY = rect.top + (rect.height - video.videoHeight * scale) / 2 + sourceY * scale;
```

Use the observed screen to choose a harmless coordinate. A normal mouse click
includes mouse events as well as pointer events. Pointerdown/up alone does not
exercise this player's mousedown/mouseup/click path. For keyboard input, focus
`textarea[aria-label="Remote stream keyboard input"]` and use the supported key
path; an evaluated Escape check dispatches both keydown and keyup with the key
and code set to Escape.

Keep action and observation separate rather than holding an evaluation open:
the browser evaluation deadline in the verified build was ten seconds. A timed
out action has an unknown outcome; inspect before repeating. Do not introduce
blanket bridge serialization or concurrency caps merely to run this check.

## Keep unrelated failures separate

- Browser control and chat inference are different acceptance rows. A chat check
  requires an actual assistant reply in the target chat; menu control is not
  proof that inference works.
- If a local-dev chat reports a missing MCP standalone server, inspect the
  selected dev generation for both `mcp-stdio-server.js` and its adjacent
  `mcp-stdio-server.bundle.js`, plus its Node runtime. Restore through the normal
  dev preparation path. Do not rebuild/deploy production or weaken account,
  pairing, identity or OS-authentication checks.
- For explicitly authorized ADB input in the disposable Android QA environment,
  use `adb shell -n` when sending several commands over SSH stdin. Otherwise the
  first ADB process can consume later commands, making failed test input look
  like a product defect. Confirm the visible result rather than the command exit
  status; keep secret input out of logs.
- Stop owned QA processes after the bounded check while preserving app data and
  the requested local-dev runtime.

On November 5, 2026, the Android QA app's actual browser MCP calls opened Mike
(Local Dev)'s Apple menu through `console.aglit.app` and closed it with Escape;
the controller inspected both screenshots. This established the focused pointer
and keyboard check, not physical-iPhone, chat-reply, or production acceptance.
