# Native customer Mac factory consumer

The main-process consumer replaces **new** Apple-IPSW/manual account/Remote Login
creation with a qualified publisher-installed factory release. It preserves the
old restore receipts, SSH identities and activation lifecycle of existing customer
VMs. Missing `Contents/Resources/customer-mac-factory.json` or its pinned signed
`customer-tart-channel` resource fails before VM creation with an update/retry
message. There is no manual fallback and no synthetic catalog in this source change.

The authoritative catalog is `customer-mac-factory-consumer.schema.json`. Its
identity, receipt and factory-manifest definitions are copied byte-for-value from
the reviewed 50d pristine worker schema, whose SHA is pinned in the catalog
contract. New private inputs never come from the renderer. The signed installed
app is verified against the full Aglit Developer ID subject/team and native
Gatekeeper before admitting its catalog. The release owner must create that sealed
resource only after independently validating actual factory bytes and the native
bootstrap, cold-clone, first GUI and volume-ownership qualification evidence named
by its digest references. Those references are release provenance, not caller
boolean attestations or this clone's readiness.

The archive URL is a publisher-installed HTTPS `.tvm` location, without redirects,
credentials, ports, query or fragment. It is not a renderer parameter or an ambient
environment variable. Size, SHA, content encoding and storage reserve are checked
before importing. The archive and any interrupted clone remain in the original
owner's private app profile; no employee image, account or host is a candidate.
Builder artifacts belong in the separately prescribed centralized purgeable
artifact folder, not this runtime customer profile.

## Native transitions

```mermaid
sequenceDiagram
  participant UI as Shared setup
  participant Main as Native owner/custody
  participant Tart as Private Tart home
  participant Gate as Signed pristine RPC worker
  UI->>Main: create-vm (no paths/digests/username)
  Main->>Main: Publisher/catalog and native owner validation
  Main->>Tart: Import pinned clean factory, verify actual config/disk/NVRAM
  Main->>Tart: Clone; set random MAC and random VZ serial
  Main->>Main: Compare actual config/serialized VZ identity against factory
  Main->>Tart: Start the original visible VM process
  Main->>Tart: Connect once; verify native peer PID/UID and original config lock
  Main->>Gate: Fixed private non-TTY identify challenge on that same connection
  Gate-->>Main: Actual serial, provenance and security; ready=false
  Main->>Gate: One private enrollment with fresh credential/client key
  Gate-->>Main: New account and host-key proof; GUI/runtime=false
  Main->>Main: Write strict known_hosts from exact RPC proof
  Main-->>UI: Account enrolled; waiting for native desktop sign-in
```

Tart 2.32.1 explicitly supports `set --random-mac --random-serial`. The controller
hashes the real `ecid` serialized `VZMacMachineIdentifier` bytes, requires a changed
identity/MAC/config and independently checks the original factory stayed unchanged.
It admits only raw macOS/arm64 config plus exactly config/disk/NVRAM, no saved state
or extra template files. Its TART_HOME is new and private; the original process
must hold the exact clone config and expose its private owned control socket before
RPC input. All process operations use this controller's exact child handles.

The app's separately signed Swift transport resource verifies `LOCAL_PEERPID`,
peer UID and parent PID plus the original Tart configuration's native write-lock
owner. Its fixed public admission goes over private fd3. That exact connected FD
then relays the HTTP/2 bytes; no other probe, reconnect or `tart exec` connection
admits credentials. The main process uses Node's built-in HTTP/2 transport and the
existing pinned protobufjs 7.5.6 dependency, with only the fixed pristine worker
command. It rejects unknown response fields, nonzero native/gRPC exit, oversized
or truncated framing, and changed ownership/deadline before accepting a proof.
Native stderr is discarded rather than logged. Both relay buffers and framed
request buffers are bounded and mutable private buffers are wiped on cleanup.

Only the public effect-free identify challenge can be repeated while cold boot
finishes. Socket acquisition and all identify attempts share one 180-second
monotonic boot deadline; each attached command receives only its remaining budget,
with the usual bounded TERM/KILL cleanup afterward. The deadline is rechecked
before stdin and before admitting native output. Credential-bearing enrollment is
sent once. The 64-character per-clone
credential is generated from native Node CSPRNG bytes and crosses only a non-TTY
stdin pipe. It is not written to a JSON request file, environment, command, log,
receipt or recording. SSH private identity files are newly generated and owner-only.
ED25519 host-key blob/fingerprint is checked directly from the challenged receipt;
there is no keyscan trust decision or copied known-host entry.

Before the single enrollment, native custody supplies ready Electron safeStorage
to the separate desktop credential store. It seals the fresh credential into an
owner-private AES-GCM reservation bound to the actual owner, catalog, cloned
config/VZ identity, challenged serial, client key and original enrollment nonce.
The store independently parses the raw successful 50d proof before appending the
enrolled binding. The consumer then wipes its enrollment buffer. The bounded
private in-memory enrollment request carries the credential over stdin; no
plaintext password or reusable factory credential is written to a request file,
artifact or receipt. The store's encrypted vault key uses the existing native safeStorage
implementation; an unavailable protected store fails before enrollment.

The reserved `withGuiCredential` callback decrypts only within a live original
owner/child scope and zeroes its mutable callback buffer afterward. It is never an
IPC/renderer operation. Cancellation and app disposal revoke memory access while
preserving the owner's sealed recovery entry. JavaScript string serialization
temporarily creates garbage-collected copies; this is not a claim that the JS heap
is cryptographically wiped. The native first-desktop coordinator now consumes the original Tart process's
private authenticated display and the sealed credential. This is source wiring,
not proof of a successful GUI sign-in. App-restart adoption and uncertain-result
status recovery still require separate reviewed native operations; sealing a
credential never establishes restart readiness. No password reset is added.

After creation returns, an independent native monitor continues checking the
original owner/session, host and private directories, installed catalog/publisher,
exact Tart process/config/socket and original pending record. It does not depend
on setup UI polling. Scope loss, cancellation or VM process exit wipes the pending
credential, bounds shutdown of only the owned Tart child and marks only the
unchanged original progress record interrupted. Disposal removes its listener and
timer. No new guest or enrollment replay is part of recovery.
The existing `stop-vm` action selects a factory operation only through its native
in-memory owner capability. It stops that exact child, not a renderer-supplied VM
name, and rejects a failed bounded shutdown rather than reporting it stopped.

## First desktop and same-clone cold restart

The catalog additionally pins a separate `desktopPayload` source commit, the exact
first-desktop contract schema, and actual signed VNC-client/observer resource
hashes and observer byte count. Neither payload changes the frozen pristine worker
or its RPC execution allowlist. Missing resources fail before clone creation.

The original `tart run --vnc-experimental --graphics` child is the only VM process.
Its stdout has one main-process receiver: the private capture object. The ephemeral
loopback VNC password/URL never enters logs, progress, IPC, renderer or recording.
The signed VNC helper independently binds its actual accepted TCP connection to
that retained child before authentication or input. No guest or host Screen Sharing
is enabled.

A separate fixed SSH adapter uses the freshly generated client key, strict host-key
pin from the genuine enrollment proof, no ambient SSH configuration/agent, and only
the exact enrolled `aglit` account. Its three operations are signed-observer
admission, fixed read-only observation, and graceful shutdown. There is no arbitrary
remote command/path API. `sudo -k -S` receives the decrypted per-clone credential
only through private stdin, followed by a fixed public framing marker. The root
program checks that marker before reading binary/query input; a policy that skips
password consumption fails closed. The observer is streamed into a new root-owned
private directory, checked for exact bytes/SHA and full Aglit Developer ID, then
installed only when the fixed leaf is absent; an existing unexpected leaf is not
replaced. Every observation rechecks root parents, file metadata, SHA and signature,
changes cwd to `/`, and execs the fixed observer's `--observe` interface directly
under sudo. No guest Python dependency or privileged user-writable staging path is
introduced.

One six-minute monotonic continuation budget covers first sign-in, observations,
and cold boot. Native commands join cancellation and use at most their remaining
budget plus bounded two-second TERM/five-second cleanup. The coordinator requires
native Aqua/Dock/Finder, secure-token/volume-owner and OS-protection observations
in addition to a recognized desktop frame. It requests the fixed native shutdown
with a one-minute grace, requires its SSH exit-zero acknowledgement, then waits
for the exact original child to close. Only this private acknowledged transition
admits control-socket loss; native owner, clone configuration, keys, current record
and the original child's config lock remain checked. It rejects saved state and
unknown clone entries, launches exactly one new child for the same clone after the
old child closes, then requires the new peer-bound channel before any RPC. The
second desktop observation must have a different native boot-session UUID.

Only the coordinator's closed successful checkpoint is durably appended and moves
progress to `desktop-verified`. `runtimeReady` and `modelAccountsCopied` remain
false; a desktop checkpoint cannot grant existing runtime activation or distribution
eligibility. Failure revokes input, joins exact owned helper/VM cleanup, and marks
only the unchanged original record interrupted.

Encrypted-entry recovery requires a future native adoption operation that rebuilds
context from the original protected-store entry, owner/physical-host identity,
installed qualified catalog, actual original clone config/MAC/VZ identity and
retained generated SSH identity/known-host pin. It must challenge the original
worker with effect-free status and match the original enrollment nonce/GUID/keys
before decrypting. Missing entry/key, changed owner/host/catalog/clone or an
uncertain enrollment remains preserved and blocked. A VM name or caller proof
cannot adopt it. Never reset the guest password or replay enrollment to recover it.

The first factory's qualification cannot be obtained through normal customer
`create`, since that path correctly requires existing qualified-catalog hashes.
The separately approved source-only build qualification entry must use the same
clone/enroll/desktop operations from a signed Aglit parent and native owner/host
admission, with a closed build-only factory/payload input that contains no claimed
qualification hashes. It must be excluded from normal installer resources. Actual
native outcome receipts will be the inputs for release sealing; no placeholder
hash or environment bypass is a qualification mechanism.

The shared native controller exposes source-only protected material/installed-input
and archive acquisition hooks for that separately bundled build entry. Its normal
`catalog()` always invokes the complete existing qualified catalog parser, and its
normal archive acquisition still requires the publisher HTTPS URL. Neither a
renderer action nor an environment variable selects a subclass or alternate input.
`CustomerMacFactoryMaterial` contains real image/worker/payload pins without any
qualification assertion; the ordinary catalog extends it with its required
qualification fields. Worker proof checks still use the exact original receipt
schema and actual native challenge bindings. The pure schema-validator export
consumes trusted compiled rules; it does not establish owner or release authority.

## Native runtime handoff

`runtimeHandoff()` returns a main-only retained capability after actual coordinator
success. The enrollment and first-desktop SHA values originate from the original
accepted in-memory proof/checkpoint serialization, and current private files must
match them. A fresh worker status challenge and pinned signed observer recheck the
original nonce/GUID/client/server keys, cold boot UUID, desktop session, token,
volume owner and OS protections. Persisted IDs or digest metadata cannot reconstruct
this capability after process loss.

Custody publishes a separate `customer-local-factory-runtime-v1` enrollment only
from that exact live capability plus the same installed signed App archive. Its
factory provenance is distinct; no IPSW journal or substitute restore SHA is
written. Owner/physical host/session, current record, revision/expiry, live child,
keys, provenance and App artifact are rechecked before activation. The ordinary
account-copy, guest App/browser/bootstrap and model activation paths are reused.
Provider selection is enabled by the resulting native enrollment projection, not
by a desktop progress flag. Browser/runtime/model-copy readiness still requires
its own actual native outcome.

Factory activation carries a private native VM lifecycle capability. The local
controller obtains the original VM's private address through its original Tart home
and retains the same child; it does not run `get`, `run`, `ip` or `stop` in a default
Tart namespace or start another child. Shared command/tunnel SSH uses the generated
private identity and exact host pin, with ambient SSH configuration and agent
forwarding disabled. Source-owned forwarding remains available to the API/model
transports; specialized observer SSH permits no forwarding.

Stop, cancellation or App loss clears the one-use original capability. Its sealed
credential and VM are preserved, but reactivation, expiry renewal and App-restart
adoption are not implemented by this checkpoint. Existing native Legacy IPSW guests
retain their original restore/enrollment lifecycle. No metadata fallback, password
reset or fresh enrollment replay is a recovery mechanism.

## Remaining native acceptance

This source is not a factory export, qualification record or distributable release.
The signed worker/image must exist and prove the genuine boot RPC before a catalog
can be sealed. The new Swift relay must be compiled for arm64/macOS14, signed with
the exact Aglit Developer ID/hardened runtime and placed in the signed app's
`Contents/Resources/customer-tart-channel`; the catalog must contain its actual
SHA-256. It needs no entitlements, Xcode or Python on customer machines. The native
peer/lock APIs, custom HTTP/2 duplex lifecycle, genuine cold-boot RPC and bounded
cancellation still require actual native validation. Source alone never establishes
successful transport or factory qualification, and no compiled helper is supplied
by this source change.
The new clone remains `firstGuiLoginVerified=false`,
`runtimeReady=false` and `modelAccountsCopied=false` after enrollment. Only real
first-desktop plus cold-restart observations may set the first flag; source
preparation or compiled helpers do not. It cannot
be converted into the existing runtime activation capability by a progress receipt.
Automatic login is not added. Setup Assistant completion, SecureToken/volume
ownership, cold reboot, native GUI handoff, account reuse and actual AI browser
control remain actual-device acceptance. No Screen Sharing/TCC/security setting or
unsupported loginwindow API is added here.

Source validation used Node's builtin TypeScript syntax/transformation parser on
the changed TypeScript leaves, JSON parsing and an exact comparison of the copied
worker contract definitions. After two equivalent Swift loop syntax corrections,
focused `swiftc -parse-as-library -O -target arm64-apple-macos14` compilation exited
zero through the actual finite queue on the authorized Mac15,13/UID501. The source
SHA-256 was `eae30231a79fd547cbee3230b475760b7e583d9109e8bd3a50cc8c055199214e`;
the resulting arm64 Mach-O was 86,680 bytes. Compiler diagnostics and a native
receipt remain in the owned central purgeable candidate directory. The compiled
helper was not executed or signed for distribution. No factory consumer, VM,
dependency installation or automated test was executed. Full packaged compilation,
signing and native transport/product acceptance remain with the release owner.

Primary source: [Tart random identity command](https://raw.githubusercontent.com/cirruslabs/tart/2.32.1/Sources/tart/Commands/Set.swift),
[Tart private attached exec](https://raw.githubusercontent.com/cirruslabs/tart/2.32.1/Sources/tart/Commands/Exec.swift),
[Tart config and VZ serialization](https://raw.githubusercontent.com/cirruslabs/tart/2.32.1/Sources/tart/Platform/Darwin.swift),
[pinned guest-agent wire contract](https://raw.githubusercontent.com/openai/tart-guest-agent/26268c6d77d1c1059cd4a0fb88ae170c64cd2d9a/proto/v1/agent.proto),
[Apple native Unix peer PID option](https://raw.githubusercontent.com/apple-oss-distributions/xnu/main/bsd/sys/un.h),
[Node HTTP/2 custom Duplex transport](https://nodejs.org/api/http2.html).
Tart 2.32.1 and guest-agent 0.15.0 have distinct vendor license notices; preserve
each actual pinned notice when packaging their respective bytes.
