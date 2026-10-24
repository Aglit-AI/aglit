# Mobile on-device computer

**This phone** opens a Linux-like desktop with three apps: Terminal, Files and
Browser. Each opens in a full-screen window with close, minimize and maximize
traffic-light controls. A landscape background remains behind the app windows.
The Browser has an editable URL bar; tapping it selects the current address.
Lucas is available separately from the desktop menu and each window’s title bar.
Setup follows the desktop sequence: choose and name a computer, connect a model
account, and name the assistant (Lucas by default). **Connect later** allows
exploring files and browsing before signing in.

This is a small Linux-like workspace. It does not boot a VM or install arbitrary
executables. The iOS native integration embeds the actual upstream Codex Rust
app server; the JavaScript adapter only transports its JSON-RPC requests/events
and executes the phone's dynamic tool calls. There is no custom model loop,
API-key field, direct Responses API client, or remote desktop dependency.

```mermaid
flowchart LR
  Setup[Mobile setup] --> Runtime[OnDeviceComputer]
  Runtime --> Client[Generated Runtime API client]
  Inventory[Public API client: local inventory] --> Runtime
  Runtime --> Bridge[Native in-process Codex app server]
  Bridge --> OAuth[Codex ChatGPT OAuth]
  Bridge --> Provider[Model inference]
  Bridge -->|dynamic tool call| Client
  Client --> MCP[In-process MCP server]
  MCP --> Files[Virtual filesystem and simple editor]
  MCP --> Shell[just-bash browser runtime]
  MCP --> Browser[Vitre MCP and WebKit]
  Browser -. manual handoff .-> Safari[System browser]
```

## Native harness

`scripts/mobile/build-codex-embed.py` builds Apache-2.0 upstream Codex revision
`be2951ea34f0d295ed0becf97079f92fa5f6950e`. Its source, dependencies and output
stay in a caller-selected external build directory. It preserves the upstream
lockfile and dependency replacements. It does not download Litter's GPL bridge
or an iSH/Alpine runtime. Litter's use of an embedded upstream app server was a
useful feasibility reference; no Litter implementation was copied.

The one source adaptation registers only supplied dynamic tools on iOS. Native
shell, patch, filesystem, MCP and extension executors are excluded from the tool
router. Codex still owns its normal authentication, history, streaming, tool loop
and context management. The C boundary uses bounded in-memory channels. It does
not expose a socket, HTTP listener, credential export, or arbitrary RPC surface.

With Rust and the iOS targets installed:

```sh
python3 scripts/mobile/build-codex-embed.py --build-dir /absolute/owned-build-dir --check
python3 scripts/mobile/build-codex-embed.py --build-dir /absolute/owned-build-dir
```

The resulting static library is linked through the Aglit app target's
`AGLIT_MOBILE_CODEX_LDFLAGS` setting; set
`AGLIT_MOBILE_CODEX_SWIFT_FLAGS=-D AGLIT_CODEX_EMBEDDED` for that build. For example,
append these arguments to the existing simulator `xcodebuild` command, substituting
the printed library path:

```sh
'AGLIT_MOBILE_CODEX_SWIFT_FLAGS=-D AGLIT_CODEX_EMBEDDED' \
'AGLIT_MOBILE_CODEX_LDFLAGS=/absolute/build-output/libaglit_mobile_codex.a -lresolv -liconv'
```

Package the generated `licenses/Codex-LICENSE` and `licenses/Codex-NOTICE` with any
distributed build. Without the native library and compilation flag the
module advertises `available: false`; setup offers local exploration and
explains that native sign-in needs the harness build. Expo Go cannot load a new
native library. Android and web currently support local exploration only.
Device builds use `--target aarch64-apple-ios` and require separate qualification.

The iOS adapter also forces direct tool exposure instead of code-mode execution:
upstream model metadata can request `code_mode_only` despite disabled feature
flags. Both code-mode host/prewarm and native subprocess tools are disabled.
This keeps model metadata and upstream inference intact while routing all computer
actions through the app-server dynamic-tool bridge.

## OAuth and desktop proxy reuse

**Continue with ChatGPT** invokes Codex's `account/login/start` with
`chatgpt`. Codex starts its temporary loopback PKCE callback listener; the app
presents the returned OpenAI authorization URL in an in-app Safari sheet, keeping
the native runtime foreground. A second-browser fallback accepts only the current
attempt’s exact loopback redirect and state. Codex verifies PKCE/state and owns
token exchange, refresh and the OAuth session. No device-code account setting is
required. Setup then requires a
completed harness inference with the selected model before showing connected.
Cancellation cancels the native login. No tokens cross into React Native or the
controlled browser. The native Codex home is app-private, protected while locked,
and excluded from backups; it is separate from exported/virtual files.

Desktop's pinned helper is CLIProxyAPI 8.0.39. Its Go SDK is a plausible shared
provider/OAuth layer, but the current desktop wrapper launches an executable and
uses Node filesystem/process APIs; that wrapper cannot run on iOS. The proxy
handles provider transport and OAuth, while the installed Codex CLI remains the
harness. This implementation first reuses Codex's own OAuth and native harness.
A future multi-provider mobile port can embed the Go SDK and retain the same
mini-computer tools; no production or managed-account proxy route is enabled.

References:

- [Codex app-server protocol](https://learn.chatgpt.com/docs/app-server)
- [Pinned upstream source and license](https://github.com/openai/codex/tree/be2951ea34f0d295ed0becf97079f92fa5f6950e)
- [CLIProxyAPI Go SDK](https://github.com/router-for-me/CLIProxyAPI/tree/ceb045a129d43f805e93a5e4aef3a59b108f34f7/sdk)

## Tools and authorization

Runtime state, desktop/window controls, cancellation, configuration, tool and turn contracts live in
`packages/types/schema/runtime-api.openapi.yaml`. The local transport uses the
generated client, validates its request schemas (including unknown fields) before
side effects, and rejects every other runtime operation. A device ID grants no
access. The public client provides local inventory in process; it does not enroll
a remote-access device, publish a tunnel or upload credentials.

Files are virtual paths. Writes stay under `/home/mobile` and `/tmp`; there are
no symlinks or translations into arbitrary native paths. Limits are 500 entries,
256K characters per file and 2M total content characters. Persistence writes an
inactive snapshot slot before switching a small Keychain pointer, retaining the
previous snapshot if a save fails. Files and configuration survive relaunch.

File and terminal tools use the official TypeScript MCP SDK with linked in-memory
transports. Its closed request schema comes from the generated Runtime API. The
`files_write` supports an optional expected-content guard used by the editor, so
intervening agent edits cannot be overwritten silently. The `files_edit` operation
replaces text only when it occurs exactly once, avoiding
silent edits to a different occurrence. The simple editor uses the same saved
workspace and can create, read, edit, save and export text files.

The terminal embeds Apache-2.0 [just-bash](https://github.com/vercel-labs/just-bash)
3.6.0 through its browser entry. A selected set of Unix commands supports pipes,
redirection and small Bash scripts, with no network, Python, JavaScript execution
or native process capability. Each command executes in a fresh in-memory filesystem
seeded from the saved workspace, then commits writable files through the same
serialized persistence transaction used by the editor. Changes outside the home
and temporary directories, symlinks, oversized output and oversized files are
rejected. Commands have bounded source, work, output and foreground execution.
`codex exec "…"` sends a turn to the embedded harness. For example:

```sh
mkdir project
echo "Hello from my phone" > project/hello.txt
cat project/hello.txt | wc -w
codex exec "Create a CSV in /home/mobile/Documents with a weekly plan"
```

The controlled browser embeds MIT [Vitre](https://github.com/ggoggam/vitre) revision
`ab7a25ba1811cd2f7abb0cb9bf8eb317d5a71ef1`, including its actual MCP server,
snapshot references and iOS WebView controller. Only snapshot, navigation, click,
type and wait actions are enabled; arbitrary evaluation, cookies and messaging
tools are excluded. Click/type require native confirmation. Sensitive fields
require manual input. The WebKit data store is ephemeral and separate from Aglit
and provider sign-in. Native navigation enforces HTTPS, including redirects.
Opening the system browser hands off the URL; the agent cannot control Safari
through that handoff. Files and Browser remain mounted when their windows are closed or minimized. File HTML previews use a separate isolated surface without a tool bridge.

Build the native framework using JDK 21 or later:

```sh
python3 scripts/mobile/build-vitre-embed.py --build-dir /absolute/owned-build-dir
```

This builds only Vitre's core, agent and MCP modules for iOS, without Android or
Compose tooling. Add its printed framework directory to the app target's framework
search paths. Set `AGLIT_MOBILE_VITRE_SWIFT_FLAGS=-D AGLIT_VITRE_EMBEDDED` and
`AGLIT_MOBILE_VITRE_LDFLAGS=-framework AglitVitre`. Include the generated
`licenses/Vitre-LICENSE` and the JavaScript dependencies' licenses in distributions.
Without the framework, browser MCP reports unavailable and manual Safari handoff
remains available. Android's Vitre bridge still requires a native implementation.

Turns stop on backgrounding or closing the computer and have a three-minute
foreground limit. Conversation context is ephemeral; files remain saved. iOS
exports files through the share sheet; Android shares text; web downloads files.

## Mobile live-stream adapter

`MobileComputerCaptureModule.m` registers a foreground ReplayKit app capture track
with the existing pinned react-native-webrtc 124.0.8 module and Jitsi WebRTC
framework. It shares no desktop credential or Electron runtime. The controller
stops on backgrounding, capture errors, explicit disposal and bridge invalidation;
microphone and camera capture remain off. Only one pending native video sample is
retained. Native sources and ReplayKit must be linked in the app target.

`mobileCapture.ts` returns a normal RN MediaStream that a publisher can add to its
peer connection. Debug simulator builds expose a separately selected moving-bar
source labeled diagnostic; app capture never silently falls back to it. Actual RN
and WKWebView app capture requires a physical iPhone validation gate.

The existing web live-stream viewer, signaling and reliable/volatile input channel
contracts are reusable. Electron's capture and global input injection are not.
Phone input must route through owned mini-desktop state, terminal/editor state and
Vitre browser actions. External viewing requires a real mobile host enrollment
and authenticated session binding; the local inventory client does not grant it.
Provider OAuth grants model access, not remote computer access. Same-phone UI
should use the private generated-client transport directly rather than encoding
and decoding its own screen. Remote publishing is not implemented by capture alone.

## Acceptance

Use the task's isolated simulator or an authorized physical phone. Validate the
same React Native mini-computer screen with the native module linked. Required
proof includes Lucas setup, OAuth completion, completed model inference, an
agent-created file visible in Files, terminal-to-explorer updates, saved-file
persistence across relaunch, HTTPS navigation and browser inspection, approved
browser interaction, cancellation, and disconnect. Compilation, signing and a
model list are not end-to-end proof. Record actual results in the task chat.
