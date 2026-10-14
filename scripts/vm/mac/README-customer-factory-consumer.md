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
is cryptographically wiped. This integration does not yet implement app-restart
adoption, uncertain-result status recovery, GUI sign-in or an automatic password
reset. Those need separate reviewed native operations; no restart readiness is
claimed merely because the credential can be sealed.

After creation returns, an independent native monitor continues checking the
original owner/session, host and private directories, installed catalog/publisher,
exact Tart process/config/socket and original pending record. It does not depend
on setup UI polling. Scope loss, cancellation or VM process exit wipes the pending
credential, bounds shutdown of only the owned Tart child and marks only the
unchanged original progress record interrupted. Disposal removes its listener and
timer. No new guest, enrollment replay or GUI login operation is part of recovery.
The existing `stop-vm` action selects a factory operation only through its native
in-memory owner capability. It stops that exact child, not a renderer-supplied VM
name, and rejects a failed bounded shutdown rather than reporting it stopped.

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
`runtimeReady=false` and `modelAccountsCopied=false` after enrollment. It cannot
be converted into the existing runtime activation capability by a progress receipt.
Automatic login, Setup Assistant completion, SecureToken/volume ownership, cold
reboot, native GUI handoff, account reuse and actual AI browser control remain
separate actual-device acceptance. No Screen Sharing/TCC/security setting or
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
