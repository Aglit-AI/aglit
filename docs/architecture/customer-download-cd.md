# Customer download continuous delivery

Customer downloads are separate from managed-host migration and guest desktop
rollouts. The two resources are `customer-download-mac` and
`customer-download-win`, both producing the customer-full `host-app`. Their
`downloads` policy defaults to disabled. Enabling guest or managed-host
automation does not enable public publication. Existing manual windows and QA
steps remain effective.

```mermaid
sequenceDiagram
  participant S as Qualified native source listener
  participant P as Pipeline
  participant N as Original native build owner
  participant Q as Native installer acceptance producer
  participant V as Independent native verifier
  participant D as Configured customer download service
  S->>P: Fresh platform producer and exact adapter capability
  P->>P: Pin desired source and freeze protected input digest
  N->>P: Claim through matching qualified native build socket
  P-->>N: Original job, lease and frozen producer
  N->>Q: Actual final candidate and immutable dependencies
  Q-->>N: Original native acceptance receipt
  N->>V: Fixed source and actual candidate bytes
  V-->>N: Native process occurrence, actual close and inspection receipt
  N->>D: Persist intent, publish exact admitted assets
  D-->>N: Versioned assets and customer-route readback
  N->>P: Complete through the same qualified native owner boundary
  P->>P: Join candidate, acceptance, publisher and serving receipts
```

The native source observer reports only redacted platform, source, input digest,
version, configured storage and observation time. The backend admits this new
summary through an actually qualified build socket and stores its capability
per platform. A Windows observation cannot replace or refresh the Mac master
source or its unrelated release adapters. Fresh metadata is not native installer
acceptance.

Download sources remain pinned across unrelated commits. Only relevant witnessed
source changes move their desired targets. The first explicit enable operation
may initialize a missing target from a fresh verified master observation; it
does not create a historical success. An admitted job retains its own producer
and input binding even when later observations change. Existing immutable
version collisions and unknown ownership continue to block.

Claims, inspection claims and completion derive native platform from the closed
resource ID. New download work requires the actual matching qualified build
socket and both native listener proofs. Ordinary Mac resource routing remains
unchanged. A native process identifier submitted in a request grants no authority.

The closed completion receipt binds the original job/source/tree, platform,
package/version/input, final installer, authoritative acceptance producer,
independent native verifier and exact published asset set. Its separate native
socket occurrence must match the server's current authenticated observation.
Factory qualification does not prove final installer first-run/reopen. Hashing
caller-supplied JSON does not make it authoritative acceptance.

Production currently serves R2. Its proof binds the original account, bucket,
version prefix and latest pointer plus the actual public customer route. Public
metadata and manifest serialization can differ from stored object bytes, so
their actual digests are retained without claiming byte equality. The native
adapter validates their expected semantics. The R2 inspector is a separate
credential-scrubbed native child whose actual occurrence, executable and closure
are recorded. This automatic adapter accepts R2 only and bounds every public
asset to the existing 2 GiB serving limit before any publication write. Existing
manual GitHub release contracts remain independent; no serving backend is switched.

A failed or expired publication retains uncertain ownership. Read-only recovery
distinguishes proven no-write, an owned draft, an active verifier, an observed
publication and unknown state. Only closed no-write evidence releases the
original attempt as failed. Prepared candidates retain their actual present state
and require the original zero-write intent digest; an empty stopped preflight
may retain absent or source-only preparation without inventing an intent. Only
full, fresh native and serving evidence for the
same original publication can settle it as succeeded. Drafts, partial writes and
unknown observations stay quarantined; no dispatch or cloud write is replayed.
A truthful unknown observation may omit an unavailable intent only while both
inspection and preparation remain unknown, with no completion evidence.

The CD status reports actual desired-source receipts for both resources. It does
not manufacture success by removing the previous disconnected-download message.
Other resource, guest, review and unknown-source gates remain independent.
Legacy standalone installer routes remain manual compatibility surfaces; this
adapter does not add a Linux customer product or declare legacy delivery automatic.
