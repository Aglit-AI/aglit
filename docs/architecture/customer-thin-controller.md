# Downloadable host app boundary

`packages/host-app` (`@aglit-ai/host-app`) is a separate workspace with its own entrypoints and minimal React/build dependency manifest. It reuses only the reviewed setup/native bridge source leaves; it never imports the full desktop main. The customer Mac package selects a dedicated native controller entry. Its first
window renders the existing anonymous stepper: **Setup Mini Computer → Choose AI
Providers → setup**. Once activated, the app displays the same existing Aglit UI
through the authenticated private connection to the original local VM. It does
not add an everyday controller dashboard, a host chat runtime or a host AI worker.
The VM and this private UI work without Aglit sign-in or cloud connectivity. AI
providers, external websites and GitHub updates still require their own network.
Optional My devices opens the ordinary authenticated Console.

```mermaid
flowchart LR
  Host[Signed host: setup / native owner / accounts / VM / display] -->|verified original private connection| VM[Original local VM]
  Baseline[Separate immutable native baseline] -->|archive SHA + publisher + source / native pins| VM
  Public[Public signed minified Git release] -->|native embedded key / compatibility| Supervisor[Installed guest supervisor]
  Supervisor --> App[Existing guest Aglit UI / AI workers]
  VM --> Supervisor
  App -->|authenticated local UI| Host
```

The host ASAR is an eight-file allowlist: package metadata, controller main,
setup preload, public factory and baseline parsers, and three setup renderer
assets. It contains no node_modules, Node/AI vendor runtime, Python, vision,
workspaces, skills, maps or source. The compiler admits only its bounded
controller graph, reads the exact frozen Git bytes into held snapshots, records
actual output bytes/hashes and admits no native module or arbitrary external
runtime dependency. Packaging uses that separate dependency-free app directory;
it never inherits the full production packaging graph or its installation hooks.

The Host updater shares the exact `scripts/deploy/public-release-selection.cjs`
input with the native public-release contract. Its first-party closure is the
closed release contract and three named installer/release schemas; its Node
filesystem/path imports read only the existing protected public-channel
preference at runtime. The compiler still admits this exact source path rather
than the deploy-scripts directory. Held frozen-input snapshots, output privacy,
external dependency, signing and notarization gates remain unchanged.

Sparse Host producer preparation must also include the existing pure
`packages/desktop-app/scripts/utils/build-info-fingerprint.js` leaf through the
canonical worktree creator's `--include` option. The Windows release-artifact
reader imports it even in the shared Mac controller graph. It is already an
explicit compiler input; including it does not materialize a Desktop runtime or
require a Desktop build. Keep failed producer checkouts and receipts intact; a
corrected source build uses a new owned operation with its actual revision.

The standalone signed restore helper retains its original compiled code prefix
and exactly the virtualization entitlement. Factory relay, viewer, guardian and
first-desktop observer remain the actual admitted signed bytes before and after
App signing. The observer is still a first-desktop guest bootstrap payload;
it cannot be removed until its guest-baked replacement is actually available.
No enrollment worker or vendor guest agent is installed in the host bundle.
Electron itself remains in the host because it displays the native setup and VM.

The immutable guest supervisor owns one fixed private broker/connection file. `createCustomerMacGuestModelWorker` is an updateable verified-runtime ABI returning `handle`, `close`, a closed native binding and bounded request-body budget; it opens no shared port and writes no broker token. The supervisor admits its actual signed generation, validates each private broker request, switches worker handles only under real readiness, and drains active work before closing prior handles. Both the broker/worker admission and serving/promotion composition remain required native-baseline integration gates.

`startCustomerMacGuestService(signal, capabilities)` and its Windows counterpart
are installed native factories. They start only after original singleton/SDK
ownership and never acquire a worker eagerly during initial setup. The two
native capabilities are `getSelectedRuntime()`, `acquireRuntimeWorker()` and
`observeRuntimeJob(sessionId)`;
the latter returns the held selected generation/source, worker exports, verified
same-generation Gemini child path, synchronous `assertCurrent()` and `release()`.
The broker compares the actual native snapshot, rechecks custody immediately
before dispatch, and awaits the full worker request cleanup before retiring its
old lease. No request, manifest or environment variable selects a root, agent
or worker. The separate `customer-{mac|windows}-guest-worker.js` entries contain
the provider closure; neither is imported into the immutable native broker.

Across response gaps, the native observer proves the sealed canary/session and
actual live invocation PID tree. The first authorized active job binds its real
job ID and generation to one held worker. Subsequent requests in that same job
retain its code and conversation history across promotion. Only the native
observer's confirmed inactive/revoked state releases that affinity; unknown or
conflicting evidence preserves the old handle and denies new dispatch. A newly
observed genuine job in the same conversation may bind current code. There is
no TTL, request-supplied generation selector or guessed session-lifetime grant.

The exact GET model-catalog paths and POST Codex preflight keep the prior private
native-owner/token metadata admission so native CLI startup does not need a
manufactured active job. The broker returns only the selected model or an empty
preflight acknowledgement; it never dispatches a provider/browser request or
creates a session grant on these paths. All inference and native browser dispatch
still require genuine observed active-job affinity and private SDK authority.

The closed private health/connection contract is
`electron/customer-guest-service.schema.json`. Broker availability without a
selected admitted worker reports `ok:false/nativeBrowser:false`. The existing
Mac browser health fields remain present for an actual selected worker. Windows
generations read the protected native broker connection and independently verify
the original SID/VM/profile and actual private SDK session, rather than starting
another inference broker. The older native registration remains compatible.

Canary resolution reads only the original protected `storage-v2.sqlite`, its
held same-name WAL/SHM sidecars, `customer-local-guest-configuration-v1/agent`
and the actual persisted `agents/list` from one read-only committed snapshot.
It uses `matchesCustomerGuestLocalConfigurationReceipt` against the native
owner and verifies the one registered selected agent/model, with scope checks
before and after. It creates no schema, imports no legacy JSON and cannot use
root-agent or a fabricated receipt. The generic supervisor must repeat this
resolution before and after its real read-only MCP probe. Initial setup keeps
the private SDK available while this canary is unavailable. First-run selection
does not restart the supervisor, and preserves an existing differing model or
account selection; later switching requires an explicit native idle/drain path.

Mac provider selection is sent as closed, nonsecret configuration over the pinned
original SSH connection. The guest independently verifies its native enrollment,
copy receipts, selected provider/account and exact configured session through the
private SDK before model or browser traffic. Codex/Grok inference, Gemini worker
and browser policy requests run inside that VM. Claude retains its real CLI and
its private sealed guest credential path. The host's OS-protected import vault is
separate from its small private setup store; native consent and original account
files are preserved. No import reads arbitrary credential directories. An existing full-runtime SQLite/setup profile is preserved and denied automatic adoption by the new store; explicit migration is still required before using that profile with the thin controller.

## Actual native baseline required

A thin host must never ZIP and install itself as the guest application. The
closed `customer-guest-baseline.json` resource has **no default URL, feed or key**.
A release owner must supply the actual immutable public GitHub native-baseline
archive, byte/hash/source/version/publisher pins, actual native compatibility
fingerprint, native-embedded Ed25519 public-key ID, production Git branch and
portable Git binary hash. This is a separate native baseline installed once;
routine compiled JS/UI updates do not rebuild or notarize it.

Acquisition omits credentials, bounds HTTPS redirects/bytes/deadline, verifies
actual archive bytes and preserves the original private directory. The guest
checks the archive, Developer ID, App identity/version and actual baseline build
metadata before replacement. It starts the installed Electron supervisor,
never plain Node main, and selects only its packaged portable Git directory.
Portable Git requires real HTTPS transport/dependencies in the baseline. Merely
adding a Git binary or declaring a feed/key is insufficient qualification.

Build inputs are absolute reviewed public manifests in addition to the existing
factory bundle, fleet public exclusions and isolated output: the controller
compile manifest, native baseline manifest, controller entry manifest and actual
signed restore-helper output manifest. Missing or incompatible real input fails
closed. No schema permits an account, password, private key, manufactured
qualification or readiness claim. Windows uses its existing installer while its
native baseline/ACL and thin package counterpart are finished by their owner;
this Mac profile cannot build a Windows artifact.

Source preparation is not installation proof. Release still requires the real
baseline publication/enrollment, actual signed helper outputs, the guest-local
supervisor readiness/promotion path, native package/ASAR/notary checks, fresh
setup/account reuse, Stop/app-loss/recovery, and visible AI/browser E2E on the
original assigned devices. These gates must finish before release eligibility.

The workspace and compiled package are named **host app**. Existing versioned
`aglit-customer-controller-*-v1` receipt kinds and the fixed `controller/` ASAR
paths remain the compatibility contract; they do not change with the package
name. Build it with `pnpm --filter @aglit-ai/host-app run build <absolute-output>`
using the existing task-local `.build/customer-controller-` output namespace.
Native artifacts must be compiled and qualified from the renamed source;
previous build receipts cannot be relabeled.

Automatic Git pulls report verified serving before cache repacking. Cleanup then
reacquires the same exclusive fetch claim, retains native Git admission, aborts
with supervisor shutdown, and respects the cache budget. The poller remains busy
until cleanup finishes. A cleanup failure reports maintenance deferred without
undoing serving or imposing the update failure backoff. Explicit candidate
staging retains synchronous cleanup; signed tree checks and promotion readiness
are unchanged.

The controller compiler emits its five-field `package.json` with electron-builder's
normal two-space JSON serialization and no trailing newline. The build manifest
hashes these bytes before packaging, so the existing exact ASAR file, size, and
SHA-256 checks remain unchanged when `extraMetadata.version` is applied.
