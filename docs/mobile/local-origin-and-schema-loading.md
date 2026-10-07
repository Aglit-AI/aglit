# Local mobile origin and schema loading

Development clients select the local hosted surface using the same origin resolver on
physical iPhone and other devices. Physical iPhone must not preserve a production
surface merely because local networking needs recovery. The configured canonical
HTTPS origin remains the WebView target; transport and certificate provisioning are
separate responsibilities. Production origin resolution is unchanged.

Native endpoint, environment, domain, and OAuth settings use explicit
`process.env.EXPO_PUBLIC_*` accesses before platform selection. Expo cannot bundle
computed environment-property names. The resolver retains platform, shared, then
default precedence for iOS, Android, macOS, and Windows. A focused regression runs
the actual Expo Babel transform and checks that all 45 public settings become
bundled environment references, with no unresolved `process.env` access. This
corrects configuration delivery; effective phone endpoints still require runtime
verification after Metro reconnects.

The current Metro launcher defaults to production-shaped endpoints even without
`--prod`. The runtime honors the launcher's explicit production environment when selecting
the hosted surface, including in a development build. Selecting local endpoints
continues to use `console.aglit.app`; `__DEV__` alone must not rewrite an explicitly
selected production API's web surface to a hostname the phone cannot resolve.

For local physical-device validation, start the existing Metro pane with explicit
local endpoint selection and a phone-reachable canonical API origin:

```sh
AGLIT_PUBLIC_API_URL=https://console.aglit.app/api \
AGLIT_LOCAL_PUBLIC_API_ORIGIN=https://console.aglit.app \
EXPO_PUBLIC_ENVIRONMENT=development AGLIT_METRO_MAX_WORKERS=1 \
pnpm --filter @aglit-ai/mobile-app run dev:metro-only --local-endpoints --port 8081 --host lan
```

Reuse one server. If an existing server has incorrect launch-time settings, stop
that exact owned tree and restart its existing pane; starting another launcher
against an occupied port does not update the running process environment. After
Metro reconnects, use normal React Native JavaScript reload and verify effective
endpoints in the phone runtime. Source edits and debugger reconnection alone do
not prove that an already initialized configuration module has changed.

Physical phones sharing Metro with Android's localhost reverse forwarding require
`--host lan`. The default localhost mode forces `REACT_NATIVE_PACKAGER_HOSTNAME`
to localhost even when the bridge preserves the phone's `Host` header. The manifest
then directs iPhone to its own localhost for the bundle. LAN mode honors each
request's hostname, retaining Android's reverse-forwarded address and the iPhone's
bridge address. Use the same port on the bridge and Metro because Expo's manifest
uses Metro's port for the bundle URL. Verify the manifest's `launchAsset.url` from
each phone-facing host before retrying the development client.

When Device Farm Wi-Fi cannot reach the Mac's IPv4 PAC listener, use the existing
device ingress through the exact USB tunnel IPv6 host and phone addresses. Configure
the phone's Wi-Fi proxy manually; CFNetwork cannot parse an IPv6 proxy authority
inside a PAC. The ingress still forwards `console.aglit.app:443` to the existing local
HTTPS stack without terminating TLS. The phone must trust that stack's development
CA through normal iOS certificate provisioning.

For a normal Google login through this manual USB proxy, the optional
`--google-oauth-direct --metro-port=8081` argument allows only the fixed Google OAuth, token, and
login-resource HTTPS authorities declared in the ingress script. Those connections
go directly to Google with TLS unchanged. The option requires IPv6 ingress and
defaults off; other destinations, ports, and peers remain rejected. Application
authorization and session checks remain in force. Stop the owned ingress and restore
the phone's original Wi-Fi proxy settings after validation.

The generated tool registry stores full definitions only in `TOOL_SCHEMAS`.
`TOOL_SCHEMAS_BY_PROVIDER` indexes those same definitions by reference. Consumers
must treat generated definitions as shared schema data. Regenerate only this artifact
with `node scripts/sync/sync-tool-interface.js --schemas-only`, or use the normal
generator to refresh all tool interface artifacts.

On September 7, 2026, AGLE-1962's physical Web Inspector measured a 7,124,741-byte
Vite schema response taking 46.8 seconds. Removing the duplicated registry reduced
generated TypeScript from 2,344,912 to 1,311,494 bytes. A request through
`https://console.aglit.app/` then returned a 3,697,066-byte transformed module. All 28
tool definitions and provider lookup values were compared before and after and
remained identical. This byte reduction does not establish a phone load-time win:
physical authenticated chat and stream-control validation remain open in AGLE-1962.

The local-origin change passed nine focused resolver tests. It also requires fresh
physical-device verification before deployment; a previous login screenshot does
not validate the changed resolver.

## Native session handoff

The native app loads a temporary HTML form with the configured hosted origin as
its base URL and submits the existing session-sync contract. Hidden form fields
are HTML-escaped, including session credentials and the scoped destination. The
browser supplies the normal same-origin POST header. This avoids Android WebView's
`postUrl` path, which ignores custom headers and therefore drops a manually supplied
`Origin`. Both platforms retain the same server origin, session, and CSRF checks.

```mermaid
sequenceDiagram
  participant Native as Native app
  participant WebView
  participant Auth as Session-sync auth boundary
  Native->>WebView: Same-origin form with session and CSRF credentials
  WebView->>Auth: Form POST with browser-generated Origin
  Auth->>Auth: Validate allowed origin, session, CSRF, and redirect
  Auth-->>WebView: Session cookies and scoped redirect
  WebView->>Auth: Authenticated scoped application request
  WebView-->>Native: Requested concrete chat loaded
```

The native requested-chat target survives intermediate `about:blank`, hosted-root,
and session-sync document load events. Those events belong to the handoff, not a
user navigation away from the requested chat. The final scoped URL reconciles the
target normally; navigation to another application destination still clears it.
This preserves the explicit device, workspace, session, and agent inputs through
the form and redirect without using a route identifier as authorization.

On September 9, 2026, the installed Pixel XL development build adopted the changes
from the existing Metro runtime and opened production AGLI-13 through its supported
native deep link. The exact requested chat remained mounted, with Mike and Eglit,
live conversation updates, and the composer. Its desktop video decoded at
1440×900 and advanced from 70 to 73 frames (media time 37.856 to 41.009 seconds).
Fullscreen physical capture was clipped, so this establishes chat and video decode
behavior, not a completed fullscreen visual gate. After correcting Metro's manifest
host, the physical iPhone adopted the same production endpoints and opened the
original AGLI-13 chat through native `Linking.openURL`. Its Mike desktop video
reported 1440×900, advanced media time from 66.537 to 69.041 seconds, and delivered
ten video-frame callbacks. Its landscape screenshot also exposed the shared
fullscreen clipping problem; both phones require a fresh visual gate for that fix.
These checks use installed development builds with Metro; they are not evidence of
a mobile release deployment.

## Native system bars and embedded chat

The authenticated WebView paints edge-to-edge and passes measured native safe
insets into the shared web layout. iOS obtains its per-edge values from the native
safe-area probe. Android uses the native status-bar height and the difference
between the full-frame root and the reported application window; its navigation
bar size is not hardcoded. When a horizontal occlusion is reported, both sides
reserve that measured width because window dimensions do not identify the bar's
side. A future native per-edge inset API can reclaim that conservative margin.

The physical Pixel XL measured a 24-point status bar and a 48-point navigation bar.
After Metro adopted the change, AGLI-13's actual composer occupied vertical points
615.43–655.43, above the navigation bar starting at 683.43. The physical screenshot
showed the complete attachment, composer, checklist, and send controls, with the
header below the status bar. This validates portrait chat; landscape control and
fullscreen stream gates remain separate.

Android's edge-to-edge installed build does not shrink the WebView viewport when
the soft keyboard opens, despite `adjustResize`. The embedded view therefore uses
the native keyboard-avoidance component while the keyboard is visible. Visibility
is tracked explicitly so keyboard-hide coordinates cannot retain a system-bar gap.
The focused-composer physical gate must verify both keyboard-open usability and
restoration after dismissing the keyboard.

## Paired bridge runtime recovery

The physical host had a current bridge script paired with an older
`iphone-bridge-reliability.js`. Starting Metro forwarding failed with
`trackConnections is not a function`; Metro itself remained healthy but its
inspector listed no devices. Use the existing paired runtime installer rather
than copying individual bridge files:

```sh
node packages/desktop-app/scripts/iphone/install-host-ios-device-bridge.js \
  --target-host <physical-development-host> --update-runtime-only
```

This refreshes all required helper files and restarts the bridge while retaining
its LaunchAgent settings. Verify bridge health, matching installed/source helper
hashes, and the native app process afterward. Then restore forwarding through
`p1_iphone` `start_metro_proxy` with the current target and tunnel addresses.

During this recovery the app retained PID 52872, and both the physical iPhone and
Pixel XL subsequently reappeared in the existing Metro inspector. The focused
real-socket disconnect/shutdown test passed. This proves transport recovery only;
it does not prove authenticated app behavior or the remaining control matrix.

## Standalone physical QA preparation

Production web fullscreen CSS was adopted through normal native reload on both
physical devices. Android's native bridge offsets each landscape action rail by
its explicit left/right safe-area variable; the Pixel's 48-point system bar no
longer covers the exit/type controls. Both landscape directions retained the
original chat and advancing 1440×900 desktop video. The physical keyboard gate
also restored the original composer and bottom inset after keyboard dismissal.
These are development-client gates; standalone installation remains separately gated.

For an existing debug-signed Android app, a production-signed APK cannot update
in place while retaining authentication. The explicit local QA mode uses a
non-debuggable `qa` variant with embedded JS and the existing debug signing key:

```sh
node packages/mobile-app/scripts/deploy-android.js --qa-debug-signing \
  --apk --build-only --skip-git --no-bump --skip-clean
```

This produces `android/app/build/outputs/apk/qa/app-qa.apk`. The normal release
variant and production signer are unchanged. QA mode rejects store/EAS paths,
artifact overrides, and track selection; its artifact is for local installation
only. The physical stream evidence gate and release secret scan still apply.

Runtime-only bridge updates now preserve the installed video adapter and native
capture pair. The installer first compares executable adapter lines (allowing
comment-only changes); it rejects a changed adapter contract or a missing native
executable and requires the full signed capture installation in those cases.
It does not report native capture permission/readiness as validated by a JS update.
The physical host retained both phone Metro connections after this update.

The canonical iPhone `set_orientation` action adds `LANDSCAPE_RIGHT`; its bridge
maps that value to the existing WDA opposite-landscape token. Generated runtime
schema artifacts must be loaded before the SDK accepts the new enum. An older
runtime must reject it rather than silently choosing another orientation.

For a manual USB proxy, `--metro-port=8081` permits HTTP requests and WebSocket upgrades only to the proxy host’s exact IPv6 Metro origin. This lets the development client load its bundle and Metro updates while all other HTTP destinations remain denied. Restore the original iOS proxy settings after QA.
