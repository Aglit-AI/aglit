# Native application development

Use the root `pnpm dev` entry for the shared local journey: local Public API and
HTTPS proxy, local Console, and the native application owner. It selects the
existing tmux composition on interactive macOS sessions, a direct Node supervisor
when tmux is absent or stdin is noninteractive, and the Windows service supervisor
on Windows. Use `pnpm dev --headless` to select the Mac Node composition explicitly.
Do not start a second Public API, Console or runtime against an active owner's
ports or profile. Inspect and reuse that owner's session first.

“Same app” means the actual native Host window and its original VM Desktop,
using the local Console and Public API together. A standalone physical Desktop
or browser page cannot substitute for either native owner.

| Mode | Presentation and services | Native ownership |
| --- | --- | --- |
| Production/package acceptance | Published Console/Public API and submitted package | Installed Host owns its enrolled VM; guest Desktop owns tools/providers |
| Source development | Local Console/Public API plus admitted compiled source | Development Host owns its original VM; signed guest Desktop owns backend generations and tools/providers |

On macOS the tmux Desktop pane runs Desktop's existing `dev:lean` entry, whose
Mac branch delegates directly to the signed Aglit Host. It bypasses the legacy
VM preflight and physical Desktop Electron bootstrap. The Host creates and
manages its original VM through normal setup; an external existing-VM adapter,
manual guest identity or copied enrollment is not required. See the
[Mac source-loop and signing requirements](native-mac-development.md).

```sh
pnpm dev --app /absolute/Aglit.app --profile-id ORIGINAL-PROFILE-UUID
pnpm dev:lean --app /absolute/Aglit.app --profile-id ORIGINAL-PROFILE-UUID
pnpm dev --compile-only
```

Those app/profile options select the Mac native owner. From the root of the
same prepared workspace, use these existing commands on each platform:

| Purpose | macOS | Windows |
| --- | --- | --- |
| Shared services and Console | `pnpm dev` (also selects native Host) | `pnpm dev` (native Host integration still missing) |
| Print selection without starting services | `pnpm dev --print-command-selection` | `pnpm dev --print-command-selection` |
| Host source compilation only | `pnpm dev --compile-only` | `pnpm dev:host --compile-only` |

The existing local HTTPS setup must already be available; Windows explicitly
checks its approved development environment, TLS configuration and loopback
`console.aglit.app` routing before starting services. Inspect setup failures
through that existing setup owner. Do not add a second bootstrap to a warm
source launch. The local Console origin is `https://console.aglit.app/`; the
production presentation origin is `https://console.aglit.ai/`. Verify actual
request routing inside the native app: a local browser tab or matching page
appearance does not prove the Host or guest uses local Public API.

The default command includes Public API and Console. Explicit `dev:lean` and
`--compile-only` remain Host-only on macOS. Compile-only starts neither the Host
nor its VM. The original profile is reused when `--profile-id` is omitted; an
explicit profile must be an existing authorized development profile or use the
Host's normal new-profile setup. No option clones an employee VM.

The shared supervisor receives app/profile selection through
`AGLIT_MAC_STORE_DEVELOPMENT_APP` and
`AGLIT_MAC_STORE_DEVELOPMENT_PROFILE_ID`; its Desktop child validates the profile
through the canonical Host launcher. Refresh these values in the tmux session
and Desktop command so a long-lived tmux server cannot select a stale app or
profile. `--print-command-selection` prints selection and these public options
without starting services. It proves selection only, not application readiness
or that an already-running session has switched its owner.

## Source handoff inside the same app

Keep the signed native shell, original account/profile, native helpers and VM
identity across ordinary JavaScript edits. Host setup remains the cold path;
renderer HMR and immutable Desktop backend generation replacement form the warm
path. Native helper, entitlement and dependency ABI changes require their
separate signed-resource workflow. TestFlight apps reject source mode and are
used for final package acceptance.

The Desktop watcher exposes
`runDevElectronWatcher(env, {guestAdapter})` and returns `{close, rebuild}` to its
Host owner. `createCustomerDevelopmentGuestAdapter({sourceTransport})` supplies:

- `prepareBuild({changedFiles})`: refresh the bounded public source manifest.
- `stageGeneration({directory, sourceManifest, initial})`: capture the compiled
  JavaScript generation and submit it through the original Host transport.
- `activateGeneration(candidate, {initial})`: resolve only after the guest's
  existing supervisor reports actual readiness and selection.
- `close()`: cancel and join the owned handoff; leave VM lifecycle to Host.

The physical compiler retains esbuild contexts and creates immutable compiled
candidates. The guest reuses its installed native/Node/dependency resources; it
needs no second Electron or dependency tree. Generation transfer must include
compiled `desktop-app/` resources and `types/schema/`, preserve public source
provenance and the original owner binding, and retain the existing generation
readiness/draining rules. Never modify a live `host-builds/<hash>` directory or
claim activation from a copied payload or written descriptor.

These interfaces are implemented source boundaries. Their presence, syntax
compilation, Host renderer reload and a packaged guest do not establish that
initial signed guest selection, a subsequent API edit, renderer HMR or an
uninterrupted provider stream works. Validate each on the original VM. Electron
currently externalizes `@aglit-ai/sdk`; editing SDK source alone is not proof that
Electron's installed dependency changed consistently with the MCP bundle.

## Same-app acceptance on macOS and Windows

Both platforms use the same local Console/Public API contract and the actual
native application under test. The Windows shared service supervisor currently
starts the standalone Runtime API, renderer, local Console and Public API; that
alone does not start or prove the Windows native Host/guest path. Its owner must
connect the existing native entry to that composition before reporting one-entry
native parity. Do not silently substitute the standalone API for guest Desktop.

Windows already has a warm native source adapter in
`packages/host-app/scripts/windows-store-development.cjs`. It reuses a private,
checkout-bound `.Dev.<hash>` package registration and native Electron layout,
then activates a scoped source launch through the existing Windows package
activation path. It does **not** attach source to an already installed signed
production Host. Its Host entry still compiles source and the static Console;
it has no equivalent warm guest-backend watcher established by this inspection.
The launcher creates a scrubbed helper/migration environment, but the package
activation request provides no environment handoff and its source descriptor
admits only `{kind, familyName, args}`. Adding it as a supervisor child alone
therefore cannot establish checked local service routing or prove one-app integration. Its owner
must admit the necessary routing through that existing closed source-launch
contract and reuse the original development profile, package identity and VM.
Do not weaken package context, native sender, profile or guest custody checks.

For each original physical target, record the source revision, selected native
app/build, account/profile, enrolled guest identity, ABI and local service
origins, then exercise this sequence:

1. Start or reuse the one development owner and confirm that Console and Host
   use the intended local Public API. Authenticate with the authorized existing
   account; prove employee selection reaches this original guest.
2. Complete Host setup or resume the same VM. Show a real Desktop action and
   working stream, then an actual model response and native computer/browser
   action through that app.
3. Change one renderer view and one API/tool result. Record the loaded source
   fingerprint and elapsed edit-to-result time, not just compiler completion.
   Keep a chat/provider stream active through the backend replacement and prove
   its original owner survives or drains under the supported lifecycle.
4. Exercise guest output audio and microphone/proxy input through the app and
   observe the received signals at both ends. Device enumeration and health
   endpoints alone are insufficient.
5. After source acceptance, use the actual submitted TestFlight build for the
   same customer chat/tool/stream/audio journey on a separate original Mac.
   Windows has no TestFlight package; use its actual submitted Windows package
   and the same contract. Report package identity and observed behavior rather
   than inferring either from source compilation or a successful upload.

Keep incomplete gates explicit. No native build, stack launch, guest mutation,
chat inference or audio verification follows from command-selection diagnostics.

## Noninteractive Mac composition

`pnpm dev --headless --app /absolute/Aglit.app` uses the prepared workspace's
existing Public API `dev-local.js --local`, renderer Vite on 5174, Console Vite
on 6173, then the genuine signed `start-mac-host.cjs` entry. It requires the
approved `.env.development`, existing local HTTPS/DNS setup and prepared Node
dependencies. It installs no dependencies, starts no standalone physical Desktop,
and creates no external VM adapter. On a machine with Corepack but no pnpm
shim, `corepack pnpm dev --headless --app /absolute/Aglit.app` is the same entry.

Occupied ports are reused only when their process ancestry and working directory
match the exact workspace service entry and application readiness passes. Unknown
or partial stacks fail before new services start. Reused services remain owned by
their original session. SIGINT/SIGTERM/SIGHUP request normal native Host shutdown
and wait for its launcher (including its VM join), then terminate and join only
service children created by this invocation. No port sweep or forced termination
is used. A stalled native shutdown must be investigated through its original Host
controls; do not start a second owner. Local service readiness alone does not prove
source admission, guest activation, authenticated API routing or audio. Those
require the same-app acceptance actions above.
