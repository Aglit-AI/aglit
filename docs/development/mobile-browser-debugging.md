# On-device browser debugging

The mobile mini computer uses the existing in-process Vitre transport on iOS
(WebKit) and Android (System WebView). It does not start an Appium, CDP, Node or
paired-Mac server on the phone.

Privileged JavaScript is enabled by default, as explicitly requested on November
3, 2026. `browser_evaluate` executes a JavaScript expression with the page's
existing authority and awaits a Promise result. Wrap statements in an IIFE and
return bounded JSON. This is not a protected-field sandbox: scripts can read
page secrets and change controls outside the ordinary click/type protections.
The existing task risk/approval gate, exact owned tab, originating native RPC,
one-use script-matched challenge, cancellation and background lease still apply.
Cancellation stops the pending result; it cannot undo already submitted page
code or stop a JavaScript loop. Do not blindly retry an unknown mutation outcome.

Call `browser_capabilities` on the actual installed app. It reads native
`tools/list`; an old framework that lacks `evaluate` reports no available debug
actions. The generated request schema and native framework must be packaged as
one coherent source set. Existing chats retain their validated local_tool fallback.

| Action | Coverage |
| --- | --- |
| `browser_evaluate` | Privileged page expressions, Promise results; 32,000-character input and 64,000-character JSON result |
| `browser_debug_console` | Bounded console messages, errors and unhandled rejections after first debugger call; object arguments summarized without invoking getters |
| `browser_debug_network` | Page fetch/XHR status, method, sanitized URL and duration after first debugger call, plus resource timing; no headers/bodies, workers, WebSockets or native protocol capture |
| `browser_debug_frames` | Direct child frame metadata and opaque references; same-origin frames evaluable, cross-origin contents unavailable; frame eval may be restricted by CSP |
| `browser_debug_scripts` | DOM script elements and document-scoped references; excludes dynamic imports, removed scripts and eval-generated code |
| `browser_script_source` | Current inline DOM text, or an explicitly re-fetched same-origin external script (may differ from executed bytes); streaming cap 1 MiB and paginated result |

Page observations are untrusted and can be forged or changed by the website.
Capture starts on the first debug action in that document/frame, not before page
load. Console/network buffers hold 100 entries with eviction counts. Navigation
invalidates document references; detached/replaced frames and script elements
fail closed. Source reads do not bypass CORS or follow redirects.

There are no breakpoint/stepping tools or general cross-origin frame debugger.
Full development inspection remains external: Safari Web Inspector for iOS,
and Android WebView DevTools/CDP (Chrome DevTools MCP's Android workflow is
experimental). Appium MCP context switching is not itself a console/network or
source debugger. These external tools are not production on-device adapters.

For a frozen mobile build, run the canonical runtime API generator, then
`scripts/mobile/prepare-browser-debugger-cohort.cjs --base <cohort-generated-file>
--generated <canonical-generated-file> --output <separate-overlay-file>`.
This copies only the generated tool input type and operation request schema,
preserving other cohort operations such as the System prompt repair. Include
`browserDebugging.ts`, `ComputerBrowser.tsx`, `provider.ts`, `toolTrust.ts`, and the
matching platform Kotlin host; do not overwrite newer provider/model fixes with
an old cohort. Native compilation and actual product acceptance are separate
requirements; local DOM fixtures and bundled helper checks do not establish
phone readiness.

## Native Console account and device bootstrap

The browser's renderer origin and the native account API origin can differ.
Public account reads, inventory, shared subscriptions and chat layout must use
the native-configured account origin, while the page and its assets stay on the
requested Console origin. A route bootstrap must not overwrite that account
origin with its own runtime API path.

The native browser may discover employees before it has selected a device.
After selection, request that exact device's retained native session before
validating the remote surface. Missing approval still uses normal verification;
neither account membership nor browser readiness grants device access. Private
signing and encryption keys remain in the native vault.

Qualify the actual native browser library separately from the JavaScript bundle.
A rebuilt manager shell can otherwise retain a library that advertises neither
evaluation nor debugging, even when its current source enables them.

## Browser action parity

The mobile agent uses Vitre/WebKit or Android System WebView instead of the desktop
Chrome extension. Both mobile adapters enable navigation, snapshot, click, text
entry (including selects), and element-presence waiting. `browser_wait_for`
accepts a CSS selector from an inspected page or known page contract and a bounded
`timeout_ms` (1–10000, default 10000). Waiting does not establish visibility or
clickability. It uses the existing task cancellation and native execution lease;
no reload or WebView remount is needed.

Browser page actions, including evaluation and debugger inspection, request fresh
pixels through the same owned-window preview path. Tab inventory and capability
queries do not request page captures. Native capture availability remains platform
and build dependent; a preview label alone does not prove a captured frame.

Desktop-only gaps remain: native Chrome/extension APIs, native DevTools protocol,
breakpoints/stepping, general cross-origin frame access, native uploads/download
management, and unrestricted operating-system interaction. Mobile JavaScript can
perform page scrolling and DOM operations with its existing page authority; that
does not make trusted keyboard events or external-app controls available. Call
`browser_capabilities` on the installed build before relying on debugger support.


## CRD on iOS without service workers

An authenticated iPhone Simulator WKWebView reproduced an empty remote-device
area while the same Google account in Chrome showed eight named online hosts.
The production JavaScript debugger captured CRD's notification-service
constructor failing on `navigator.serviceWorker.addEventListener`. WebKit omits
this API from ordinary iOS WKWebViews without the relevant managed entitlement.

The native document-start compatibility script runs only on
`https://remotedesktop.google.com` when no native service-worker container exists.
It provides an inert event target for CRD's unconditional notification listeners.
Registration and readiness reject with NotSupportedError; there is no worker,
offline cache, push delivery, notification permission, or invented host status.
Native service-worker implementations and other origins are untouched.

With the exact script, the authenticated simulator's real directory RPC returned
eight hosts with names and online status; the actual DOM rendered eight names,
eight Online labels, and no Offline labels. Selecting Agle reached its Enter PIN
screen. CRD still reports the explicitly unsupported worker registration as a
nonfatal console error. This qualifies the device-list compatibility fix in
WebKit, not full native-app MCP, physical-iPhone, or connected-desktop acceptance.

Real iOS service workers require Apple's managed browser capability (or a
restricted app-bound-domain configuration). The inspected current Dev ad-hoc
profile includes neither `com.apple.developer.web-browser` nor
`com.apple.developer.WebKit.ServiceWorkers`. Adding the managed key to source
does not confer provisioning approval. App-bound domains restrict navigation and
script/cookie APIs for other sites, so that is not a general-browser replacement.

See [Apple's browser requirements](https://developer.apple.com/documentation/xcode/preparing-your-app-to-be-the-default-browser)
and [WebKit app-bound domains](https://webkit.org/blog/10882/app-bound-domains/).

## Photo permissions and browser eligibility

iOS omits the broad read/write photo-library usage description. The
expo-media-library plugin explicitly sets photosPermission to false so native
regeneration does not restore it. Native photo import uses PHPickerViewController
(currently one image per selection), and saving an image requests add-only
permission through NSPhotoLibraryAddUsageDescription. Existing imported copies
and selected-file grants remain unchanged. This source change requires a new
native binary; installed builds retain their existing declarations.

Removing this permission alone does not qualify the app for the browser
entitlement. iOS now registers HTTP/HTTPS schemes and routes OS-delivered web
links directly into the selected local computer's browser (or the default local
computer when none is selected), without model inference or a tool grant.
The scene delegate retains initial HTTP/HTTPS and Aglit custom-scheme URLs in
memory for the native bridge. Readers wait for initial scene connection (with a
bounded background-launch fallback), so React can recover a link delivered
before its listener attaches.
Ordinary HTTP/HTTPS links, including Console links, render web content in the
browser; explicit Aglit custom schemes select native account/chat/invitation
routes. Cold web-link launch does not restore a saved
remote chat over the requested page. Pending links are scoped to the native
computer account and do not carry across an account switch.

Ordinary iOS browser navigation now accepts explicit HTTP as well as HTTPS;
typed addresses still default to HTTPS. Workspace-preview restrictions and
HTTPS-only Aglit cookie injection are unchanged. Android's existing HTTPS
admission is unchanged. HTTP pages can be saved in browser history/bookmarks;
sensitive callback URLs remain excluded.

The launch layout is unchanged. One shared default example is now “Open the
browser and search the web for me.” This assistant-based entry has not been
accepted by Apple as satisfying the on-launch browsing requirement. A follow-up
to case 30000005028854 describes the exact flow and asks for that determination
and any supported service-worker-only route. Formal compliance certification
must wait for Apple's answer and rebuilt-app cold/warm URL-opening acceptance.


## App-link fallback without Universal Links

The iOS source no longer claims applinks:console.aglit.ai in Expo configuration
or either native entitlement file. APNs, communication notifications, Sign in
with Apple, NFC, Keychain and app-group declarations are retained. Android's
Universal Link and invitation behavior is unchanged.

Invitations retain their existing “Open in Aglit app” custom-scheme link, which
is available even before web sign-in. Shared chat/new-chat and scoped task URLs
offer an explicit app handoff in ordinary iOS browsers, including at the login
return page before website authentication. “Continue in browser” keeps normal
web authorization and carries openInBrowser=1 in the return target to avoid a
second handoff after sign-in; this flag grants no access. Handoff targets include
only validated route identity and mode, never login tokens or follow-up text.
Native notification callbacks and existing scoped notification targets are
unchanged.

Inside Aglit's WKWebView, only a user-activated app link from the HTTPS Console
origin may open a native Aglit route. Workspace previews, third-party frames,
script navigation and instruction/token parameters cannot use this handoff.
iOS invitation restoration consumes explicit custom-scheme intent, rather than
mistaking an ordinary default-browser HTTP request for a native invitation.
The native scene buffer also retains custom-scheme links for cold app launch.
Native parsers accept the isolated aglit-ai-dev scheme for internal Dev builds;
a Console app button inside Dev returns to Dev rather than opening production.
Public website links continue to target the production scheme.

Validation: the actual development website in Chrome with iPhone identification
rendered invitation, shared-chat and task app links before website sign-in.
A shared-chat URL carrying dummy loginToken/followup parameters produced a
native URL containing only its original route IDs. Native AppDelegate and
MobileVitreModule passed real Swift typechecking against the retained 16-source
native cohort on Brian. This is not rebuilt-app cold/warm launch or notification
acceptance, and it does not grant real service-worker capability.
