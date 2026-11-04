# Development configuration

Squad members use `allen@aglit.ai`. Preserve existing
`allen@aglit.ai` sessions; use the managed-device setup skill for account
recovery. Authentication alone does not grant access to development secrets.

Development credentials are provisioned from Agle to engineering VMs during
setup/deployment. Employees use that local dev-only copy; they do not need
deployer Keychain access. If the copy is missing or incomplete, ask Agle to copy
the required development settings to the registered employee machine through
the authorized provisioning path. Production credentials remain on Agle.

Fresh worktrees do not inherit ignored configuration. On Agle or a provisioned
employee machine, transfer only the settings required by the current feature
from the existing local development checkout:

```sh
node scripts/dev/env-manager.js export-selected dev --keys KEY[,KEY] --output /private/path/team-development.env
node scripts/dev/env-manager.js install-selected dev --keys KEY[,KEY] --input /private/path/team-development.env
```

Run export in the configured source checkout and install in the owned target
checkout, using the same explicit key list. Do not copy whole environment or
credential files. Delete the private transfer file
after installation; never print values or commit it. The installer preserves
unrelated settings and rejects missing/empty inputs, symlinks and concurrent changes.

Team development settings are backed by `aglit-env-development`; restoring that
source is Agle's provisioning responsibility using its configured authorized
access, not a reason to grant employees deployer credential access.

Use local KV
development when production-backed configuration is unavailable. Production
settings, device identities and signing secrets require separate authorization.

For the loopback shared stack, keep sign-in redirects and Vite HMR on its actual
public origin, normally `http://localhost:8788/`. A blank sign-in page can be a
browser module error: inspect the console before changing authentication.
Shared CommonJS contracts need a declared workspace export and Vite dependency
optimization when a web surface imports them.

Keep SFU application/token pairs together and verify the actual hosted journey;
presence checks alone do not establish credential validity.

Use the configured canonical product origin and registered employee route for
validation, not a renderer/proxy origin. Reuse a compatible healthy stack and
preserve other owners' services. Record observed failures in the task.

For the isolated Aglit (Dev) TestFlight shell and tailnet-only live source stack,
use [private Tailscale development](../../../docs/development/private-tailscale-dev-client.md).
Expo CLI 54.0.24's `--localhost` changes advertised URLs without binding Metro to
loopback. Verify the actual listener and a refused LAN connection; the dedicated
Dev launcher supplies the missing bind option without modifying shared dependencies.
A trusted private TLS bundle fetch is not a Fast Refresh check: change a bounded
owned probe and verify the actual WebSocket delta, then remove the probe.
The SDK 27 Dev client also requires its scene adapter. TestFlight availability is
not a native launch check: verify the scene-owned Aglit UI on a physical phone.
Expo's launcher Home and a logged Metro request are not a loaded Aglit UI.
For a bundled Dev client, test cold startup while Metro is unavailable, then
check private reload/Fast Refresh separately when the phone has Tailscale access.
Record the local phone's OS separately from the reporting user's OS and report
any untested private connection path.
Measure the actual native bundle request (`Accept: multipart/mixed`), not only
a generic HTTP fetch: Metro's multipart progress envelope hides Last-Modified
and can bypass proxy compression. The private gateway may request the supported
plain JavaScript response, retain Metro's validator and require revalidation.
Verify compressed bytes and an unchanged 304 with no body. Console's rewritten
Vite modules need validators for the rewritten bytes; keep authenticated HTML
uncached and let Vite/HMR invalidate changed source instead of timestamping the
entry module on every navigation. These HTTP checks do not prove iPhone cache
retention or state preservation across native reloads.

For device-native Rust/C inputs, pin the selected iPhone SDK and target compiler
inside the canonical helper. The macOS Python launcher can inject a macOS
SDKROOT even with DEVELOPER_DIR set; the observed AWS-LC C failure disappeared
when the exact compile used the iPhone SDK, producing an IOS 15.1 / SDK 27.1
object. Do not change global xcode-select to compensate. Read-only Go module
cache directories must be admitted and made owner-writable before pruning,
otherwise a partial prune can delete ownership metadata before failing.

Expo SDK 54 development JavaScript throws when its devtools message socket sees
a file bundle. A Debug native client with an embedded fallback must embed
production-mode JavaScript with the same private development endpoints; load
development JavaScript only from reachable private Metro. Validate the actual
Aglit UI offline on the physical phone, including any native permission dialog,
before uploading. Do not count an archive or an Expo error screen as success.

- A root-launched multi-server Vite workflow must resolve each package’s PostCSS/Tailwind config explicitly and use config-relative content globs. Missing utility generation can leave React mounted with correct text metrics while a fixed background covers the content. Verify an actual screenshot and computed positioning/z-index; accessibility text and successful module requests alone do not prove visible rendering.

- For the private multi-server Vite adapter, let Desktop serve its `/remote-access/` base directly (including fonts, public images and HMR), while the Worker retains API and app-document routes. Use standard Vite modules. Experimental bundled-dev introduced lazy-endpoint/ship-map dependencies and obscured an actual route-detection import cycle; protocol200 alone was not evidence of a working UI. On WebSocket upgrade, pass only `{host, port}` to `net.connect`: an HTTP route `path` selects a Unix socket instead of TCP. Verify the actual prefix HMR handshake and inspect a screenshot after loading all application modules.
- The private Worker identity variables use base64 DER PKCS8/SPKI, not PEM. Preserve an existing key when correcting encoding. The canonical source launcher loads only its public SPKI key when targeting the private API; verify normal device-pairing UI after restart, without weakening signature verification or approving a test browser implicitly.

For private Dev Google sign-in, validate `/oauth/callback` itself with a fresh normal provider round trip. A working Console root does not prove the callback serves an app: the local ASSETS index may be a 76-byte empty placeholder. Use the existing shared static-template loader for the callback as for the root, rather than adding proxy path exceptions; confirm the production ASSETS path preserves its HTML. The short-lived OAuth state must also be readable at the configured callback hostname; host-only homepage state cannot cross to Console. Keep authenticated session cookies host-only.

Before reloading an existing source Computer Use runtime, preflight its new JavaScript output with the unchanged runtime Node executable and the original dependency closure. Preserve VITE_DEV_SERVER_URL and VITE_DESKTOP_APP_PORT along with API/profile settings; losing those makes the runtime boot its API briefly, retry the wrong frontend port, then exit. Keep the configured Vite base path in both native renderer and Worker asset URLs. Device-level workspace catalogue/sync routes do not require an agent selector, but still require the same authenticated remote channel. Prove both authenticated 200 and unauthenticated remote 401, plus advancing video time after the runtime has stayed up.

- Before reloading source Desktop, preflight the existing signed screen-capture input helper as well as Node and dependencies. A working video stream does not prove input: missing helper paths reject clicks. Reuse the installed helper through `AGLIT_SCK_HELPER_PATH` or the supported source helper candidate, preserving the signed app bundle; exercise an actual harmless remote click afterward.

- Native security-code windows must replay the persisted pending-challenge summary after subscribing at startup. A resumed browser can reuse a challenge without a new creation event; test that restart case separately from a newly generated code, and prove browser verification completes on the physical viewer.
