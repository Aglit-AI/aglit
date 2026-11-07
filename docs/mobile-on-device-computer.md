# Mobile on-device computer

The local computer opens a Linux-like desktop with three apps: Terminal, Files and
Browser. Each opens in a full-screen window with close, minimize and maximize
traffic-light controls. A landscape background remains behind the app windows.
The Browser has an editable URL bar; tapping it selects the current address.
The desktop title bar has no computer-name text, assistant avatar, initial, name or connection badge. Windows contain only app titles and standard window controls; the assistant name belongs to setup and the shared Aglit product UI. Chat, history, composer and tool presentation are the shared product components; the phone does not implement a second chat timeline.
Mobile setup starts only after native Aglit login. If the authenticated account has
no registered remote devices, it opens automatically. The shared Host setup
fields connect ChatGPT first, list the account's actual models, then save the
employee name and instructions. Names are editable sample content; select a currently registered local Dev device for validation, never the retired Lucas target. The employee dropdown's
**New employee** creates another independent mobile computer; it also links the
desktop download and existing persistent-cloud inquiry form.

This is a small Linux-like workspace. It does not boot a VM or install arbitrary
executables. The iOS native integration embeds the actual upstream Codex Rust
app server; the JavaScript adapter only transports its JSON-RPC requests/events
and executes the phone's dynamic tool calls. There is no custom model loop,
API-key field, direct Responses API client, or remote desktop dependency.

```mermaid
flowchart LR
  Product[Existing Aglit App and runtime API] --> Private[Trusted native WebView bridge]
  Private --> Sessions[Canonical sessions and SSE]
  Sessions --> Runtime[OnDeviceComputer]
  Setup[Mobile setup] --> Runtime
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

## Shared product entry

`NativeComputerHostPage` mounts the existing `/setup/local-employee` product entry
in `NativeRuntimeWebView`. The app’s configured UI origin is pinned, navigation
cannot promote an arbitrary page into the native capability, and the controlled
Browser has no product runtime bridge. `window.aglitNativeRuntime` carries closed
canonical requests, bounded responses and SSE frames. The shared desktop/web
transport adapter selects this native capability without changing the original
composer or timeline. Native account-scoped computer capabilities select independent files, configuration, identity and conversations; neither an
ID nor a URL authorizes a remote viewer.

The shell retains the native desktop/browser while the shared UI is open, and
revokes streams when the host closes. Expanding the existing stream preview opens the native desktop; its dock minimize button returns to the same mounted product chat. Development must serve the updated shared
UI from an explicitly configured local origin; the deployed Console cannot gain
this implementation until an authorized release. Native capture and remote
host enrollment/signaling remain separate integration requirements.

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

Normal iOS release packaging invokes the [device-native input builder](../scripts/mobile/release-native-inputs.md) automatically before archiving. It builds and validates the pinned Codex, Vitre and OAuth-proxy device libraries and supplies their compile/link settings to every archive path. The signed app includes their pinned license notices. Simulator libraries cannot enter this release cache; successful simulator QA alone does not establish a release build's provider availability.

For standalone simulator development:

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
module advertises `available: false`; the shared setup marks the provider unavailable and cannot finish agent setup. Expo Go cannot load a new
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
automatically presents the returned OpenAI authorization URL in an in-app Safari sheet, keeping
the native runtime foreground. A second-browser fallback accepts only the current
attempt’s exact loopback redirect and state. Codex verifies PKCE/state and owns
token exchange, refresh and the OAuth session. No device-code account setting is
required. Setup then requires a
completed harness inference with the selected model before showing connected.
Cancellation cancels the native login. No tokens cross into React Native or the
controlled browser. The native Codex home is app-private, protected while locked,
and excluded from backups; it is separate from exported/virtual files. Each native Aglit account has a separate provider directory, shared only by its own mobile computers. Legacy global credentials are not copied into new account directories.

Desktop's pinned helper is CLIProxyAPI 8.0.39. The mobile iOS integration embeds
its Go SDK through a native bridge for Claude, Grok and Muse, while retaining
Codex's embedded harness and the same mini-computer tools. The desktop executable
wrapper uses Node filesystem/process APIs and is not run on iOS. The optional
native archive must be linked for these additional providers to appear as
available. Only Codex has completed native OAuth/inference/tool acceptance;
other provider sign-ins still require device validation. No production or
managed-account proxy route is enabled.

References:

- [Codex app-server protocol](https://learn.chatgpt.com/docs/app-server)
- [Pinned upstream source and license](https://github.com/openai/codex/tree/be2951ea34f0d295ed0becf97079f92fa5f6950e)
- [CLIProxyAPI Go SDK](https://github.com/router-for-me/CLIProxyAPI/tree/ceb045a129d43f805e93a5e4aef3a59b108f34f7/sdk)

## Tools and authorization

Runtime state, desktop/window controls, cancellation, configuration, tool and turn contracts live in
`packages/types/schema/runtime-api.openapi.yaml`. The local transport uses the
generated client, validates its request schemas (including unknown fields) before
side effects. The trusted product WebView also exposes the existing canonical agent, session, chat, cancellation and stream operations through `nativeRuntime.ts`. Unsupported operations and foreign selectors are rejected. A device ID grants no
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
silent edits to a different occurrence. The offline CodeMirror editor uses the same saved
workspace and can create, read, edit, save and export text files.

The offline xterm.js WebView renders the shared transcript and command prompt. There is no separate Run button or command form: keyboard input edits the prompt, Enter executes, and Ctrl+C interrupts through the scoped native terminal. Native execution retains the same virtual filesystem and limits. The bundled `bash` and `sh` commands execute scripts through the same virtual filesystem and shared execution budget; failed exit statuses are reported as tool errors. The terminal embeds Apache-2.0 [just-bash](https://github.com/vercel-labs/just-bash)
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
The Browser supports up to four native WebView tabs, each with its own document,
Vitre references, URL and navigation history. The tab bar opens, selects and
closes tabs; closing the last tab leaves one clean tab. MCP provides
`browser_tabs_list`, `browser_tab_open`, `browser_tab_select` and
`browser_tab_close`. Existing browser actions default to the active tab and
accept an optional `tab_id`; closed or foreign selectors are rejected before
activation. The shared Browser stream and thumbnail follow the active tab.
The build adapter verifies pinned upstream source and patches only a generated
core copy: selecting an option focuses before changing its value and blurs after
input/change; clicking focuses the target before activation. This preserves form
frameworks that track a value on focus and commit it on blur. For a WebKit view
without native focus, the adapter observes the actual DOM focus transition and
supplies only focus lifecycle event types that WebKit withheld. Text fill retains
focus until the next action. Click still checks
visibility, disabled and inert state, and rejects targets removed or disabled by
focus handlers. These DOM actions do not provide full native pointer emulation.
For local website development, write a project under `/home/mobile/<project>` and
open `aglit-workspace://preview/home/mobile/<project>/index.html` with
`browser_navigate`. The native browser serves an immutable snapshot of only that
project, including relative HTML, CSS, JavaScript and SVG assets. Reopen the URL
after edits to refresh. The page has no product/native bridge; its network, frames
and form submission are blocked. This supports static site development, not
package installation or a native development server.

Opening the system browser hands off the URL; the agent cannot control Safari
through that handoff. Files remains mounted when minimized; Browser retains its session while minimized and resets when closed. File HTML previews use a separate isolated surface without a tool bridge.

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
foreground limit. Canonical chat history and each chat’s upstream Codex thread ID persist in an installation-scoped session store. Thread resume preserves separate conversation contexts; only one model turn runs at a time. iOS
exports files through the share sheet; Android shares text; web downloads files.

## Mobile live-stream adapter

`MobileComputerCaptureModule.m` registers a foreground ReplayKit app capture track
with the existing pinned react-native-webrtc 124.0.8 module and Jitsi WebRTC
framework. It shares no desktop credential or Electron runtime. The controller
stops on backgrounding, capture errors, explicit disposal and bridge invalidation;
microphone and camera capture remain off. Only one pending native video sample is
retained. Native sources and ReplayKit must be linked in the app target.

`mobileCapture.ts` returns a normal RN MediaStream that a publisher can add to its
peer connection. The explicit `view-render` source renders the retained desktop
UIView subtree and composites actual WKWebView snapshots, capped at 10 fps and a
1024-pixel long edge. It captures the desktop independently of the overlaid product
UI and works in the simulator. Protected browser/video layers may be absent; this
is view rendering rather than an OS screen capture. There is no diagnostic fallback. Debug simulator builds expose a separately selected moving-bar
source labeled diagnostic; app capture never silently falls back to it. Actual RN
and WKWebView app capture requires a physical iPhone validation gate.

The existing web live-stream viewer, signaling and reliable/volatile input channel
contracts are reusable. Electron's capture and global input injection are not.
Phone input must route through owned mini-desktop state, terminal/editor state and
Vitre browser actions. External viewing requires a real mobile host enrollment
and authenticated session binding; the local inventory client does not grant it.
Provider OAuth grants model access, not remote computer access. The same-phone product UI uses the private generated-client transport for
signaling and the existing WebRTC desktop viewer for actual desktop video and
input. The private native signaling adapter implements the existing viewer’s canonical
create/offer/ICE/events/delete operations, bounded peer leases and owned-session
selectors. Scoped desktop input dispatches only measured, registered controls and
focused fields, with no global iOS input injection. Remote publishing still requires
separate authenticated enrollment and signaling transport.

Build offline renderer assets before Metro or native export with
`node scripts/mobile/build-local-ui-assets.cjs`; the mobile Metro configuration
runs this generator automatically. Both documents bundle their pinned packages
and license notices; neither receives the product API or browser capability.

## Acceptance

Use the task's isolated simulator or an authorized physical phone. Validate the
same React Native mini-computer screen with the native module linked. Required
proof includes Lucas setup, OAuth completion, completed model inference, an
agent-created file visible in Files, terminal-to-explorer updates, saved-file
persistence across relaunch, HTTPS navigation and browser inspection, approved
browser interaction, cancellation, and disconnect. Compilation, signing and a
model list are not end-to-end proof. Record actual results in the task chat.


### Focused simulator workflow evidence (2026-10-24)

The OAuth-backed harness created a three-file static garden website (HTML, CSS,
JavaScript), opened it from the phone workspace, and inspected its computed sum
of 1 through 5 as 15. An existing-chat follow-up edited the JavaScript to sum
1 through 10, refreshed the snapshot, and inspected 55. The workspace and OAuth
session survived simulator app reinstalls. Earlier file create/exact edit/readback
and a saved shell script run returned the actual expected output.

A public Colorado Revenue Online workflow navigated to license/exemption
verification through approved browser clicks. Initially selecting CAN changed
the DOM value while the portal kept its number field disabled. The generated
Vitre focus lifecycle adapter repaired that failure in the simulator with the
shared Product UI covering the native browser. A fresh OAuth-backed Codex turn
selected CAN, observed the enabled field, entered public CSU number `09802381`,
clicked Search and inspected the returned `COLO DEPT OF HIGHER EDUCATION`,
`098023810000`, `Sales/Use Tax Exempt` record. The harness replaced the earlier
blocker report with the real result at `/home/mobile/tax-result-fixed.md`;
persisted file readback matched the portal result. This is a workflow capability
check, not a tax determination or a private customer batch. The canonical HTTPS
portal route `/revenueonline/_/` loaded successfully; the bare `/revenueonline`
route interrupted its frame load and was not counted as a successful navigation.

The shared WebRTC viewer was also exercised directly: launcher open, dock
minimize/restore, yellow traffic-light minimize, and opening the generated report
in Files/CodeMirror. A cancelled request was followed by a successful file write
and readback in the same original chat; returning to New Chat retained the local
stream route. Private input uses the existing WebRTC data channel, and the shared
stream store retains native display bounds across updates.

The original shared viewer also passed direct pointer and keyboard checks in
full-screen mode: opening Terminal, typing `echo stream-input-ok` and pressing
Enter returned `stream-input-ok`. Typing `pwdx`, pressing Backspace, then Enter
ran `pwd` and returned `/home/mobile`. The native input surface retains the
stream-selected field while the viewer keyboard takes native focus. Exiting
full screen restored the original chat header and composer; the extra native
Back/Computer footer was removed. Physical-device input, arbitrary browser
coordinate control, scrolling and all keyboard modifiers remain unverified.

### Fresh OAuth and terminal follow-up (2026-10-25)

A separate fresh simulator installation opened the native Safari ChatGPT sheet
automatically from Continue with ChatGPT. Consent was completed using the
existing authorized allen@aglit.ai Chrome session through Use another browser;
the callback reached the phone harness, which completed its model readiness
turn before showing Account connected. This verifies the fresh native OAuth
callback and inference path; completing credential entry entirely inside the
Safari sheet remains a separate manual check. The original QA installation's
OAuth session and workspace were preserved.

The shared full-screen stream then accepted `ls` at the xterm prompt through its
existing typing control and Enter, returned the workspace listing, and displayed
a new prompt. The separate command form and Run/Stop button are removed. Setup
buttons and ordinary setup fields also register as owned stream input controls.
The follow-up removes the unauthenticated floating login shortcut entirely. Existing login gradients and shared header/footer CSS are unchanged. Setup safe areas are white; the native desktop uses its desktop background and the ordinary shared chat retains its original colors.


### Account-scoped follow-up validation

The isolated native QA application mounts the actual authenticated-native computer
composition with an explicitly supplied QA account. It exercises the shared Host
setup, native provider adapter and product runtime bridge. This composition does
not establish that the production Aglit login, device-catalog bootstrap or
subscription gate passes; those gates remain separate acceptance checks.
The user subsequently completed ChatGPT OAuth in the native phone sheet for the
authorized account. The embedded Codex harness then created a blue website,
opened its workspace preview, edited the heading in a follow-up, ran `ls`, and
returned browser and terminal thumbnails in the existing shared chat. Earlier
Chrome-assisted consent is not counted as phone-only OAuth proof.

The native desktop now expands from the shared wide preview and returns to the
same mounted chat through the labeled Collapse button. Its dock contains the
three apps and clock; the duplicate home back, dock exit and settings controls
are removed. A second Lucas computer was created through New employee and its
Files app contained only the initial Documents, Downloads and README.md entries.
The later Mike checks below cover returning to the original workspace.

The shared Host provider catalog and setup fields are reused. The iOS build links
the desktop-pinned CLIProxyAPI SDK for Claude, Grok and Muse through a native
adapter, while Codex retains its embedded harness and ChatGPT OAuth path. Only
Codex has completed OAuth/inference/tool acceptance. Other provider account
logins and Android native-provider acceptance remain unverified.

Mike's original `tahoe-base` VM also passed a bounded source-development check at
`fd9641d146`: its existing TypeScript 5.9.3 compiler transpiled 87 changed mobile
and shared modules without syntax diagnostics. The isolated guest worktree is
`/Users/admin/Projects/task-worktrees/mobile-mini-computer-dev`; the original
checkout and VM identity were preserved. This is source-development evidence,
not native mobile build proof: the guest lacks Xcode/mobile SDKs, has 4 GiB RAM,
and its physical host had 16 GiB free after the fetch.

### Fresh Mike VM native checks (2026-10-25)

The replacement private QA VM runs macOS 27 with Xcode 27.1 and an iOS 27
simulator. The pinned Go provider archive and native iOS application built there.
The shared provider picker shows only providers supported by the native build;
Grok opens its actual Safari OAuth sheet. Second-provider account sign-in,
catalog and inference remain unverified; the user elected to continue without
completing that sign-in. The proxy now initializes the SDK's management secret
and invalidates a stopping lease before cleanup, retaining its handle for retries.

A task-only native desktop composition outside Git used real account-registry
references without changing `configured` or `provider_connected`. Manual native
checks created files and a two-page website through Terminal, edited and saved
`Documents/mike.txt` in CodeMirror, and read back `Edited on Mike` after app
relaunch. The workspace website rendered in Browser. A separate HTTPS tab could
be opened, selected and closed while preserving the local page. Creating another
Lucas computer produced a clean workspace; selecting the original restored its
site folder and the saved edit.

These checks exercise the native tools and registry independently of provider
login. They do not replace the earlier real Codex/shared-chat evidence or qualify
production Aglit login/bootstrap, browser cookie sharing, or Android providers.
The shared UI build also passed after integrating the latest desktop account
reconnect changes from master.
