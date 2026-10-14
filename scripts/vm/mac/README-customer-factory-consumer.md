# Native customer Mac factory consumer

The main-process consumer replaces **new** Apple-IPSW/manual account/Remote Login
creation with a qualified publisher-installed factory release. It preserves the
old restore receipts, SSH identities and activation lifecycle of existing customer
VMs. Missing `Contents/Resources/customer-mac-factory.json` fails before VM creation
with an update/retry message. There is no manual fallback and no synthetic catalog
in this source change.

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
  Main->>Gate: Attached private non-TTY identify challenge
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

The pending GUI credential lives only in native memory until the reserved
`withGuiCredential` callback or disposal, then mutable buffers are zeroed. JavaScript
string serialization temporarily creates garbage-collected copies; this is not a
claim that the JS heap is cryptographically wiped. No IPC/renderer caller has that
callback, and no GUI consumer has been implemented or invoked. App loss therefore
does not automatically recover/reset that password, adopt an interrupted clone or
repeat enrollment. Native first-login recovery needs its own reviewed operation.
This app-restart/credential-loss recovery remains unresolved; no restart readiness
or automatic password-reset behavior is claimed.

After creation returns, an independent native monitor continues checking the
original owner/session, host and private directories, installed catalog/publisher,
exact Tart process/config/socket and original pending record. It does not depend
on setup UI polling. Scope loss, cancellation or VM process exit wipes the pending
credential, bounds shutdown of only the owned Tart child and marks only the
unchanged original progress record interrupted. Disposal removes its listener and
timer. No new guest, enrollment replay or GUI login operation is part of recovery.

## Remaining native acceptance

This source is not a factory export, qualification record or distributable release.
The signed worker/image must exist and prove the genuine boot RPC before a catalog
can be sealed. The current path/UID/config-holder checks do not bind the actual
credential-bearing `tart exec` connection to the original Tart process. Tart
2.32.1 exposes no verified peer/held socket option. A separate connection probe
cannot establish that binding; actual retained-connection peer verification
remains a release blocker before any catalog or consumer release is admitted.
No native peer helper or successful transport proof is supplied here.
The new clone remains `firstGuiLoginVerified=false`,
`runtimeReady=false` and `modelAccountsCopied=false` after enrollment. It cannot
be converted into the existing runtime activation capability by a progress receipt.
Automatic login, Setup Assistant completion, SecureToken/volume ownership, cold
reboot, native GUI handoff, account reuse and actual AI browser control remain
separate actual-device acceptance. No Screen Sharing/TCC/security setting or
unsupported loginwindow API is added here.

Source validation used Node's builtin TypeScript syntax/transformation parser on
the four changed TypeScript leaves, JSON parsing and an exact comparison of the
worker schema definitions. No factory consumer, native command, VM, dependency
installation or automated test was executed. Full packaged compilation and native
acceptance remain with the release owner.

Primary source: [Tart random identity command](https://raw.githubusercontent.com/cirruslabs/tart/2.32.1/Sources/tart/Commands/Set.swift),
[Tart private attached exec](https://raw.githubusercontent.com/cirruslabs/tart/2.32.1/Sources/tart/Commands/Exec.swift),
[Tart config and VZ serialization](https://raw.githubusercontent.com/cirruslabs/tart/2.32.1/Sources/tart/Platform/Darwin.swift).
