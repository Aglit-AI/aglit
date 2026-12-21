# Current customer desktop helper signing

These four source leaves prepare a release-owner signing and receipt-admission
path. They are not a signing, installation, VM boot or end-to-end acceptance
record. Both entries return a closed plan by default. Unknown input keys and
unrecognized execution flags reject before native work or output creation.

`customer-desktop-signing.schema.json` is the authoritative closed input and
plan/admission/signed/receipt-admitted/failure contract. Its local references
resolve only within that byte-pinned schema. The input has exactly four keys:

```json
{
  "kind": "aglit-customer-desktop-signing-input-v1",
  "toolingSourceCommit": "<reviewed new signing tooling commit>",
  "packetDirectory": "/Users/admin/.aglit-ai/purgeable-artifacts/customer-desktop-<UUIDv4>/packet",
  "reusedBootstrapDirectory": "/Users/admin/.aglit-ai/purgeable-artifacts/customer-bootstrap-a02b74ef-34c1-42e0-82b1-293214a0c47a"
}
```

There is no credential, account, signing identity, arbitrary binary, command,
private helper, Keychain, profile, URL or model input. The release owner creates
a fresh exclusive native job, mode0700/owner501, with exactly `packet/` and a
zero-byte mode0600 `signing-progress.jsonl`. Keep the input in a separate owned
mode0600 file. Never reuse the earlier c6/a02 job namespace or replace its
receipts, packet, outputs or failure observations.

## Actual compiler and unchanged signature provenance

The three new outputs were compiled from original source
`8988763d8a4b19fa0839312d2d20f02bcc7eb341`. Their complete retained compilation
receipt is 10,227 bytes, SHA-256
`5447345dabd7cfe30779c2e9fe70213df8d1fcf80b9f1ee5c2ad77c75c2a9a27`.
It records the actual Swift6.3.3 compiler, SDK26.5, arm64/macOS13 target, priority19,
three compiler exits0, and the exact source blobs and contract context. The
new signing tooling commit is a separate binding.

| Helper | Original bytes | Original SHA-256 | Normalized Mach-O prefix SHA-256 |
| --- | ---: | --- | --- |
| `customer-tart-channel` | 93,816 | `8e6d78467af9cacde429da24962609ee8d786e491dc059a4f51200bcc00b00ee` | `4af6d5bd0e897c1c786df2e45b306cab69d29600367f899e2cf98ea752eac4b4` |
| `customer-mac-vnc-client` | 201,560 | `43bc27eab31061cf931c50bb9293a7cb61006a4aa8db782580b65d27e97b9c4b` | `143c3eba83e495dc70b84f2fa05ba56665cda92c9707a35c6aae91f1d708c2a9` |
| `customer-tart-lifetime` | 142,248 | `2868bca6fdc60b19c27134c54fa6d2efebc0e9873e33d274ca52368cc1016cd9` | `40339bd01629ed74db5bd0ecce81168a78b492cff4a4b3452c301b916c02a57c` |

The unchanged six-helper receipt from the original a02 signing run is 5,940
bytes, SHA-256
`cd4d66108cb4a23401668d69d9f01c67f30d9d31d0fa486282b323dbc6f1cf0d`.
It retains actual signing-tooling source
`a228b7a1995c5cfb9d144963b4513c4039613277`, worker compile source50d773a6,
restore compile source1814e6a8, relay compile source48bbb7fe, viewer compile
source2aea90d7 and observer compile sourced4e93242. Each original signed file,
size, hash and native CDHash remains unchanged. All six are independently
revalidated before admission; none is signed, overwritten or copied by this
producer. The old relay and viewer are historical artifacts and cannot satisfy
the current protocol.

The closed `selectedHelpers` API contains exactly the newly signed relay,
viewer and lifetime guardian plus the unchanged signed
`customer-guest-desktop-observer`. That observer remains 214,000 bytes,
SHA-256 `51b351c0301d8280b42944eff04d6680a216406b164e498d6f52d6910d1d5223`,
native arm64 CDHash `d2e82b1ee682dc2dd9cf0e2fb2633a253c9f638e`.
Its original successful compilation is not relabelled as8988.

## Reviewed public packet and source closure

The fresh packet contains exactly these twelve public files, mode0400/owner501:

```text
compilation-receipt.json
customer-tart-channel
customer-mac-vnc-client
customer-tart-lifetime
customer-tart-channel.swift
customer-mac-vnc-client.swift
customer-tart-lifetime.swift
customer-mac-factory-consumer.schema.json
customer-mac-desktop-continuation.schema.json
customer-tart-bootstrap-transport.schema.json
customer-tart-lifetime.schema.json
customer-mac-factory-bundle.schema.json
```

Only the renamed `compilation-receipt.json` is the original receipt5447345d;
its bytes do not change. Source/schema files are the actual8988 compilation
context, admitted by full SHA-256, size and original Git-blob identity. Receipt
paths and compiler arguments are metadata and never select a file or executable.

Create the isolated native source checkout with the mandatory unchanged task
helper. Include these four leaves, `sign-customer-bootstrap.py`, its schema,
`install-customer-factory-offline.py`, and the actual canonical heavy/finite
launcher, CPU capacity and watchdog source closure. Preserve the stock profile
and add the explicit stronger task-local sensitive-guide exclusion before
materializing a partial public source pack. Do not transfer that guide,
environment/configuration files, dependencies, account files, auth or keys.

The inherited public bootstrap definition source is pinned to actual base7c
SHA-256 `abf4f7853396adbc0cfa4e3a0785666a4ba8db18ff3c11fb972c86e4e93c0bf6`;
its reviewed public prerequisite is pinned to
`34a89f331d1a4869107051f3919812f6700397636a76ed97807c64c04d4a11c5`.
Only their definitions are imported. Their six-helper signing dispatcher and
offline installer are never invoked. The schema20ddb8c7 and original signature
receipt are admitted unchanged. The new entry uses the reviewed held-file,
queue-ancestry, command deadline, signature, code-prefix, progress and exclusive
write implementations. All source, packet, original unsigned copies and reused
signed inputs remain held and stable through terminal receipt creation.

## Root-owned signing and read-only consumption

Plan invocation needs no native commands, SSH, credentials or signing access:

```text
/usr/bin/python3 -I -S <reviewed-checkout>/scripts/vm/mac/sign-customer-desktop.py --input <owned-public-input>
```

Actual signing is confined to original `admin@agle.<tailnet>.ts.net`, native
Darwin/arm64, UID=EUID501 and VirtualMac2,1. Use genuine canonical heavy and
finite leases, serialize1 and priority19. Set only the public relative budget
`AGLIT_CUSTOMER_DESKTOP_SIGNING_BUDGET_SECONDS` to1..900. The independently
reviewed outer caps the entire queue plus work interval and settles its exact
owned groups. It retains the original SSH stdin as a private FIFO, filters only
the closed held progress frames, and keeps raw native output private.

```text
/usr/bin/python3 -I -S <reviewed-checkout>/scripts/vm/mac/sign-customer-desktop.py --input <owned-public-input> --sign --confirm-root-reviewed-customer-desktop-signing
```

Only after full closed admission may the root private producer send the
previously approved unlock input through the original SSH stdin. The same
byte-pinned helper runs with its exact one-element argv and the original argv is
restored in `finally`. There is no credential or Keychain permission change.
The producer creates exclusive unsigned copies of the twelve public files and
output copies of only the three binaries. Those copies receive the fixed full
Aglit Developer ID signature, hardened runtime and secure timestamp with no
entitlements. Strict native all-architecture validation, native arm64 admission,
exact CodeDirectory flags/team/CDHash/timestamp and normalized original
Mach-O prefixes are independently checked. Held signature parsing rejects
entitlement slots/blobs, and native `codesign` per-architecture entitlement
readback independently requires an empty dictionary for all three current
helpers and the five reused helpers without entitlements. The unchanged restore
helper must still expose exactly its original virtualization-only dictionary.

The `customer-desktop-signed` receipt binds actual final metadata and
`selectedHelpers`. Execution, installation, notarization, factory boot,
GUI/volume ownership, runtime readiness and distribution eligibility remain
false. Signed helpers must still pass the actual qualification, packaging,
cancel/restart and end-to-end installer gates.

`install-customer-desktop-signing.py` is a read-only receipt admission entry;
its name does not authorize installation. It byte-pins the producer definitions
and independently verifies both the retained original signatures and the new
signed outputs. Under the same genuine queues and native platform, invoke:

```text
/usr/bin/python3 -I -S <reviewed-checkout>/scripts/vm/mac/install-customer-desktop-signing.py --input <the-identical-owned-signing-input> --admit --confirm-root-reviewed-customer-desktop-signatures
```

It emits `customer-desktop-signatures-admitted` only after the complete signed
receipt equals independently observed metadata, input/source/compiler/reuse
bindings, and the consumer's held source remains stable. The output includes
the exact signing-receipt hash/size and the same closed four-helper selection.
Packaging can copy those admitted four files into its own private custody and
recheck their hashes and actual native signatures using the existing a0fe5
qualification consumer. No unsigned helper, old relay/viewer, extra artifact,
claimed source field or claimed readiness bit grants admission.

Failures preserve every owned job and input. No automatic overwrite, adoption,
retry, publication, VM boot, helper execution or readiness claim occurs.
