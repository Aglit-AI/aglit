# Private Aglit development client

The separate iOS identity is `ai.aglit.mobile.dev`, displayed as **Aglit (Dev)**
with a DEV badge. Its signed native shell opens an embedded development UI first,
then switches to `https://metro.aglit.app` when the private server is reachable.
Native changes require a new internal TestFlight build.
The Dev shell automatically connects to its fixed private Metro origin on normal launches; no debugger launch or environment opt-in is required. `AGLIT_DEV_AUTO_CONNECT_METRO=0` is an explicit standalone QA override. The installed bundle is the offline fallback, not evidence that HMR adopted current source. Verify both the actual Metro bundle and WebView Vite document before reporting a source fix available. Changes to this native connection adapter or installed callback schemes require one new signed Dev build.
Metro watches the existing checkout, including shared UI changes. This is a
private development environment with its own accounts and storage.

## Local services

All service listeners bind to `127.0.0.1`. Tailscale Serve forwards tailnet TCP
443 to the local TLS gateway on 58443, preserving `aglit.app` in the address bar.
Cloudflare supplies DNS and, when local sender credentials are absent, the real
email connection described below. No Cloudflare Tunnel or Funnel is used. DNS
points apex and wildcard names to Agle's Tailscale address. Existing
explicit legacy DNS records are separate and are not changed by these helpers.

- `scripts/dev/tailscale-dev-gateway.cjs <private gateway.json>`: TLS and hostname
  routing over HTTP/2 with bounded stream concurrency; rejects production proxy
  shortcuts and production redirects.
- `scripts/dev/start-private-dev-api.cjs`: local Wrangler Worker, new signing
  keys, isolated KV/R2/DO persistence under
  `~/.aglit-ai/development/private-dev-api`, and real email delivery by default.
- `scripts/dev/start-private-dev-web.cjs`: existing website, app and Desktop Vite
  configurations, isolated caches, source aliases and private HMR routing.
- `packages/mobile-app/scripts/prepare-development-client.cjs <new output> --build <number> --native-ref <commit>`:
  snapshots authored native files from the selected committed baseline into a fresh Pipeline directory; replaces Dev
  bundle identifiers, app group, callback scheme, icon and pinned Metro URL.
  JavaScript source remains linked to the checkout. This does not build/upload.
- `packages/mobile-app/scripts/start-development-client.cjs <prepared output>`:
  owns loopback port 57882 with development-only endpoints. The first client request
  starts a watching Metro on a private port; it stops after 15 minutes without a client.
  `/status` answers without starting it. The first live bundle after a stop can take
  about two minutes; the Dev app keeps its built-in interface until then.
  Expo CLI 54.0.24 omits the actual bind host despite `--localhost`; this helper
  supplies loopback to its server in this process only. Revalidate the adapter
  when upgrading Expo. Verify the real listener, not just the advertised URL.

The private web runner defines `__AGLIT_HOSTED_LOCAL_APP__=true`. This selects
public account bootstrap for the configured local app hostname, instead of the
legacy Desktop-injected-device bootstrap. The default remains the existing
local development behavior; this setting changes routing, not authorization.

The private web runner starts each surface on first use. A surface with no connection
for 30 minutes is left out through the same warm backend swap that bounds its memory.

The installed launch agents are `ai.aglit.development.{tls-gateway,private-api,
private-web,metro}`. Their logs and generated native outputs live under the
owning Pipeline directory. Restart only the relevant owned agent after a helper
change. Ordinary source changes use Vite HMR or Metro Fast Refresh.

Live-development WebViews admit a trusted top-frame reload requested by Vite after a server restart, revoking and re-handshaking only the document capability. Production retained-document navigation stays unchanged; native account/computer state and running work remain owned by the native runtime.

A prepared Metro working directory can still serve live source through symlinks.
Check the real path of the entry, App and changed module before diagnosing a
source mismatch. A running packager status does not prove updates compile: inspect
the current bundle response and HMR update stream. React Native's Metro HMR client
does not reconnect its closed socket after a Metro restart. A connected Vite
WebView does not establish native Fast Refresh adoption: after restarting Metro,
reload the native Dev runtime and confirm its current host revision and actual
changed behavior before asking for acceptance. The private gateway records bounded
`private-dev-hmr-socket` upgrade/close receipts separately for Metro `/hot` and Vite;
an upgrade alone does not prove that a phone applied an update. Manifest request
receipts include only the numeric native app build when its User-Agent supplies it.
The private native entry also checks RN's actual HMR client after startup and
on foreground, enabling it or initializing it only when RN reports missing setup.
Its full-refresh hook uses Expo's signed-build reload API. A disconnected client
surfaces a Dev alert with Reload native source instead of silently keeping stale
code. `hmr-enabled` records setup, while `hmr-applied` records React Refresh's
completion callback; neither is a voice/browser acceptance receipt. An instance
whose refresh path is already broken needs one native reload to receive this
repair. The private voice UI detects a host older than revision 6 before starting
audio and explains that native source has not updated.
Keep source mappings for shared
crypto exports in Metro. Do not add `@refresh reset` to the computer registry hook
or dispose an unchanged native binding when Fast Refresh reapplies its effects.
Metro's disabled package-export resolver must still honor the crypto package's
explicit `react-native` export entries. Missing a newly added shared subpath can
leave `/status` healthy while the iOS bundle returns HTTP 500. Check the current
real bundle response after a config change, then reload only the owning Metro
LaunchAgent so its native source mapping is actually adopted.
The binding includes the `openLocalHost` implementation, not just the computer
and account. A changed host implementation must be adopted through its owned
cleanup/rebind; retaining the old closure can leave voice negotiation working
while newly delivered transcript and tool handling code is never used. Verify
the changed action after adoption; an HMR update receipt alone is insufficient.
Phone-local voice uses the existing native WebRTC and background audio-session
adapters. The WebView displays status; the original local Codex thread owns
transcripts, turns, tools and approvals. Backgrounding a retained document does
not revoke its native call. Native errors and device-level End stop that exact
audio owner directly, without waiting for foreground WebView event delivery.

`[NativeVoiceTiming]` provides Dev-only bounded receipts: `host-bound` revision 6,
offer, account/thread readiness, negotiation and the first native transcript,
turn and tool-request event types. These contain no conversation IDs, speech,
SDP or credentials. Require a current host receipt and actual speech/tool results
before attributing a user's call to the edited source.
Dev renderer startup errors appear before React loads, with the failed module or
exception and a retry button. A 15-second startup timeout also exposes this panel;
it clears when React mounts after a slow load. Native realtime failures after SDP
have a separate bounded `[NativeVoiceError]` receipt, with URLs, email addresses
and long token-like values removed. Neither receipt is an acceptance pass.
Voice lifecycle receipts also POST over the existing private diagnostic route:
`voice/web/<launch>` identifies a renderer document and `voice/native/<launch>`
identifies a Metro native launch. No USB connection is needed. These ephemeral
labels carry no device/account/chat identity. The renderer reports the native
host revision, readiness, whether recognition text arrived, and sanitized errors;
the native host reports thread/negotiation/turn stages. Speech and SDP are excluded.
The gateway retains its bounded diagnostic window; renew the existing window
with SIGUSR2 during a reproduction rather than restart a device's control service.


The console renderer's HTML adapter (`serve-private-dev-renderer.cjs`, port
58885) defaults to the existing Desktop Vite server on 58884. The Worker still
owns authenticated document injection and API routing; source modules and the
HMR WebSocket retain their existing private gateway routes. Preserve Vite's
dependency cache. Prebundle linked CommonJS leaves used by the browser (such as
`@aglit-ai/runtime-api/provider/codex-voice`) rather than bundling React workspace
source, which would prevent its hot updates.

The private gateway strips inline data-URL source-map comments from source module
responses before compression, using a bounded streaming transform. Vite's original
local listener retains the debugger maps, and optimized dependencies retain their
external map references. This changes no executable module or Fast Refresh code.
For the November 4 new-chat regression, NewChatPage's compressed source fell from
216,966 to 52,636 bytes when its inline map was excluded. Wire size and bundle
preparation time are separate from measured on-device chat latency.

Keep `ai.aglit.development.renderer`, the full bundle watcher, disabled during
source iteration so each edit does not also rebuild the entire renderer.
Previously opened bundled tabs retain their hashed assets; reload once to enter
HMR. An unavailable Vite server returns a source-recovery response instead of
silently presenting stale bundled UI. `AGLIT_PRIVATE_RENDERER_MODE=bundled` is an
explicit adapter mode for separate bundle acceptance; it requires an available
bundle and does not start its builder. Native mobile Metro fallback is separate.

For an explicitly authorized simulator on another laptop, keep Metro's native
bundle on that laptop while using the existing private development endpoints:
`EXPO_PUBLIC_API_BASE_URL_IOS=https://dev.aglit.ai/api`,
`EXPO_PUBLIC_REMOTE_SURFACE_HOST_URL_IOS=https://dev.aglit.ai`, and
`EXPO_PUBLIC_NATIVE_RUNTIME_UI_URL=https://dev.aglit.ai`. Verify the actual
runtime URLs and the served shared source. A missing localhost listener or the
website's setup fallback is an incomplete simulator setup. Native account deep
links and direct handler invocation do not verify the user-icon navigation:
capture the preceding shared screen and use real taps through Account and Google.
Provider setup, Google-page startup, completed account login and authenticated
Anywhere Access are separate checks.
The configured mini-computer screen's existing user icon is the acceptance
entry; never add another icon to get around incomplete simulator setup.
For retained documents, the native host publishes signed-in/out presentation
availability in place. The existing icon can use the app-owned sign-in route
when its frozen older runtime object lacks the newer RPC. Native checks the
current signed-out callback and active trusted document before opening login;
signed-in clicks retain the existing WebView settings behavior.

## Native scene lifecycle

The iOS 27 SDK requires scene adoption. The isolated Dev preparer declares a
single window scene and appends the owned development scene adapter to its
native snapshot, preserving the production Xcode project. Expo SDK 54 requires
its root preparation before the app-delegate launch subscribers run. The scene
adapter attaches that prepared window to the UIWindowScene, forwards links and
lifecycle events through the existing Expo app delegate. The Dev-only generated
provider removes Expo launcher hooks while retaining DevMenu and normal React
startup. The bundle phase embeds production-mode JavaScript with private development
endpoints in the Debug native shell. Expo development devtools require a server
URL and throw for an embedded file bundle; the private Metro source still uses
development JavaScript and Fast Refresh. The normal native packager provider is
also pinned to private HTTPS rather than guessing a LAN address.
After React loads, the connection adapter checks the private manifest, admits
only HTTPS Metro assets on `metro.aglit.app`, and downloads the complete JavaScript
into React Native's shared URL cache before switching. A successful manifest must
not replace the working installed UI while its bundle is failing or downloading.
Manifest/bundle failures keep that UI, show the bounded Dev error with Retry Metro,
and remain eligible for retry. This native adapter change requires a signed Dev
build; renderer HMR cannot install it. It retries while active and records
connection state in native logs.
An unreachable private server keeps the bundled UI; private API operations still
require Tailscale. A manifest alone does not prove a visible Aglit window. Verify native startup on a
physical phone before uploading, and distinguish its OS from the reporting phone.

## Signing and operation

Aglit (Dev) internal TestFlight builds run directly on Brian; they do not require
the Pipeline UI or runner registration. Build periodically when native changes
need phone validation or the installed TestFlight build needs replacement. Keep
compilation, native libraries, archives and signing on Brian, with generated
outputs under his `~/.aglit-ai/pipelines` directory. That directory name does not
require Pipeline orchestration. Agle coordinates and may perform physical-phone
QA, but must not run builds. Production mobile releases retain their Pipeline
workflow and gates.

Builds must use the canonical heavy-build admission, native input preparation,
compiler cache ownership and existing distribution keychain. The native input
helper pins the device SDK and target C/C++ compilers through `xcrun --sdk
iphoneos`; `/usr/bin/python3` can otherwise supply a host macOS SDKROOT.

Generated Dev projects may reuse image and launch resources only through
`scripts/deploy/ios-development-compiled-resources.cjs`. Its admission pins the
verified Dev4 public resource bytes and requires unchanged generated icon and
storyboard inputs plus the frozen preparation recipe. Revalidate the receipt
after applying resources and verify archived resource hashes. Changed inputs
fail admission and need a newly reviewed producer; do not install Simulator
components to bypass that failure. Native code, device SDK selection, compiler
ownership and signing still use the normal build path.

An empty default keychain search list or zero reported signing identities does
not prove the signing key is missing. Inspect the explicit keychain used by the
existing release workflow before issuing or revoking certificates, and preserve
its existing access controls. Identity discovery alone is insufficient: require
an actual signing operation and signature verification on the owned output.

Export only with
Dev profiles and `testFlightInternalTestingOnly=true`. Never call production
release defaults or change the shared production Xcode project for Dev signing.
App Store Connect has a separate Aglit (Dev) app and internal tester group.
A successful upload does not establish processing, tester availability or an
installed phone test; verify each separately. Use physical authorized phones,
never mobile simulators.

The local API starts with no production identities or devices. Initialize only
an authorized development owner, then use the normal email challenge/session
flow. Real email is the default: configured local sender credentials are used
directly. Otherwise, `private-dev-email.cjs` starts a sender-only remote development
preview with the existing sender credentials retained in Cloudflare. It binds no
production routes or data stores. This fallback requires the operator's existing
authorized Cloudflare development session; do not copy that CLI profile or grant
other employees production access to enable development. Provision separate
development sender credentials on those machines instead.

The local API owns this sender child over IPC, rotates its private loopback token
on startup, and shuts it down on exit. Sender failure restarts the local API rather
than silently falling back to logged codes. Generated settings are private and
separate from the original `.dev.vars`; local signing keys, account sessions and
KV/R2/DO data survive reconnects. No manual temporary sender setup is required.
Messages really leave the system, including login codes and invitations. Gmail
and the Cloudflare sender connection require network access; these provider
boundaries are not offline emulation. Never copy production mail credentials
into the development environment or replace account verification with a fixed code.

TLS material is private under `~/.aglit-ai/development/private-dev-access`.
The initial certificate expires January 30, 2027. Renewal is not automated;
`scripts/dev/issue-private-dev-certificate.cjs` supports the DNS challenge flow.
TestFlight builds also require periodic replacement before their normal expiry.


## Canonical Dev Console origin

Use `https://dev.aglit.ai` as the canonical development Console/API entry point
through the existing private development stack. Metro retains `https://metro.aglit.app`, and the website
retains `https://aglit.app`; the wildcard certificate does not cover nested Dev
HTTPS names. Device/workspace operations use the canonical scoped Console paths.
Nested aliases are not active merely because private DNS resolves them. This is the live source/HMR environment, not staging.
`aglit.app` and its existing subdomains remain routed and their TLS material,
accounts, sessions and persistent local stores are retained.

The additive migration keeps `AGLIT_PRIVATE_DEV_DOMAIN_ROOT` unset on the
existing LaunchAgents. The API retains its original default `aglit.app` settings,
private state and signing keys. Only exact `dev.aglit.ai` requests in development
receive a request-local environment copy with the new app origin and registered
Dev Google clients. The private API launcher reads the four `dev-{login,tools}-
{web,ios}.json` files in the original operator's private `environment-auth`
directory into one server-only binding in a generated owner-only env-file overlay.
The original `.dev.vars` and existing email overlay remain intact; account and
email overlays are both removed by their owning API lifecycle. Secrets are never
written into Wrangler `config.vars`, which can be printed during startup. The private Vite launcher exposes only
public identifiers through a literal public configuration; a shared source helper
selects them only on the exact Dev apex. No client secret enters Vite defines.

Old browser/native clients continue using their original `.app` origins, Google
audiences and Metro. New native clients can retain legacy Metro while selecting
the Dev apex for their API and renderer. The local Worker watches its loaded API source graph through Wrangler; successful
source rebuilds replace the local Worker while retaining signing keys and private
storage. Launcher/configuration changes need only the owning API service reload;
do not reload Metro or the shared native runtime merely to add this alias.
Browser-origin storage and passkeys do not transfer between domains: use normal
sign-in/enrollment on the new origin. An older native shell has not gained new
Google client IDs merely because the browser alias is reachable.

The gateway accepts its original version-two configuration. For version three,
retain every original field and add `devCertFile` and `devKeyFile`, each an absolute
private regular file beneath `~/.aglit-ai/development/private-dev-access`.
The new certificate must cover `dev.aglit.ai`; SNI selects it only for
covered names in that exact domain subtree. An existing or newly issued
`*.aglit.ai` certificate covers the Dev and staging apexes without listing those
names individually in Certificate Transparency. It does not cover deeper names
such as `metro.dev.aglit.ai`, which remain disabled unless a matching trusted
certificate is deliberately supplied. The original `certFile`/`keyFile` still serve
`aglit.app`. Do not replace or delete the original pair. Resolve `dev.aglit.ai` and `staging.aglit.ai` through private tailnet split DNS
only; do not publish public A/AAAA records containing their private device
addresses. The private authoritative resolver serves apex and wildcard A
records pointing to the verified gateway owner. Existing public `aglit.app`
records remain unchanged. Tailscale Serve's existing TCP 443 forwarding
continues unchanged. No Funnel or public ingress is provisioned.

The Web app uses `VITE_DOMAIN_NAME` as its base domain and serves Console at
`https://console.<base-domain>` in production, Staging, and Dev. Private Web
configuration derives both Console URL settings from the base domain and
defaults the API to same-origin `/api`. Keep
`VITE_OAUTH_CALLBACK_ORIGIN` explicit for the registered provider callbacks.
Adding a hostname still requires its existing environment's DNS and TLS setup.

Register the actual new HTTPS origin and exact callback paths with each enabled
authentication provider before treating login as accepted. Keep existing callback
registrations while installed legacy Dev clients still use `metro.aglit.app` and
`console.aglit.app`. Changing the installed Dev shell's pinned Metro host requires
a new native Dev build; DNS and gateway aliases alone do not update that shell.

Validate both origin sets after adoption: TLS hostname and expiry, anonymous
access denial, the authenticated Console on the authorized employee, the current
Metro bundle and WebView renderer origins, and a real HMR change applied by the
native client. A healthy gateway or Metro status alone is not acceptance. Staging
uses its separate built `master` artifacts, app identity and persistent state;
never enable Vite/Metro there merely to make these checks pass.


When staging shares this gateway owner, version three also accepts the complete
optional `stagingCertFile`, `stagingKeyFile`, `stagingPort` triple. Its certificate
must cover `staging.aglit.ai`, under the same private TLS root; deeper aliases
are admitted only when the certificate also covers them. The staging worker listens on loopback port 58987. These hostnames route
only to that worker; gateway routing refuses Metro, Vite source and HMR paths.
A separate staging API owner can instead terminate its own TLS on its original
device; there is no requirement to run every environment on every device.


### Private authoritative DNS

Dev and staging use restricted Tailscale DNS routes to the original Windows
controller at Eglit's Tailscale IPv4, port 53. CoreDNS binds only that Tailscale address over
UDP and TCP. Its static zones answer Dev/staging apexes and wildcards with Agle's
Tailscale IPv4; requests outside those zones receive `REFUSED`. Recursion and
query logging are disabled. Existing nameservers, `aglit.app` and production
routing are preserved. No explicit public Dev/staging A/AAAA records were added;
public lookups can still inherit the existing `*.aglit.ai` record and therefore
do not establish private-environment connectivity.

The hidden, limited-user **Aglit Private Environment DNS** scheduled task starts
at the original controller user's logon and supervises the fixed reviewed
launcher. It uses one Go scheduler thread and approximately 32 MiB resident memory.
Actual UDP/TCP queries from Agle, the configured system resolver and an exact
scheduled-task restart passed on November 6, 2026. This verifies the running
logged-in controller, not an unattended boot before user logon.

The earlier Agle port-1053 candidate is retired: its exact task-owned service and
autostart descriptor were removed after the Windows replacement passed. The
prepared privileged Mac port-53 installer was not executed and is an unused
alternative, not an outstanding instruction for Allen. See
[private DNS operations](private-environment-dns.md) for the active paths and
verification commands. No gateway, firewall or OS authentication setting was
changed to run this resolver.
