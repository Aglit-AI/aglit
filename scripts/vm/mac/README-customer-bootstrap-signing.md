# Customer bootstrap signing preparation

This source is a prepared native signing path, not a successful signing or VM
enrollment record. The release owner reviews the final source hash/commit and
owns staging, credential admission and actual execution on original Agle.
Default invocation validates a closed public input and returns a plan only.

`customer-bootstrap-signing.schema.json` defines the exact three input keys and
closed plan/admission/signed/failure results. Version3 admits a fixed six-binary
packet; the earlier version2 packet stays unchanged and is not a valid version3
input. No credential, signing identity,
arbitrary binary, private helper, Keychain, profile, URL or command is an input.
`sign-customer-bootstrap.py` admits only the actual worker compiled from source
`50d773a69276c4f04cf6e2b0718bf5bf9066a4bf`, compiler-receipt hash7317c467,
worker hash619f315f, official vendor v0.15.0 hash8bbbffe0, and restore helper
hashe211f4dd with receipt hashe232c03b. The restore helper was compiled locally
from original source1814/source hash4a096006 and entitlement file hash71b58d0a;
native compilation exited0. Its first public verification action exited137
because decoding a CodeDirectory overwrote the load-command size variable. A
separate retained-output verification corrected that guard and exited0 without
recompiling. The receipt preserves both outcomes. The new signing tooling commit
stays separate from both actual compiler/source bindings.

The relay, VM viewer and guest desktop observer are fixed additional inputs:

| Helper | Actual compile source | Receipt SHA-256 prefix | Original bytes | Original SHA-256 prefix |
| --- | --- | --- | ---: | --- |
| `customer-tart-channel` | `48bbb7fee5c468f622b57b2ca12d7adce3cf46b1` | `7b477174` | 86,680 | `192c09f0` |
| `customer-mac-vnc-client` | `2aea90d7601bec85a7acb1691fed2430f43b825c` | `8c6f2d28` | 200,296 | `ea43dd3e` |
| `customer-guest-desktop-observer` | `d4e93242c1cfa56ac5a57911dbbfd214321724e4` | `6271a8fb` | 196,864 | `bb62bac9` |

All three were actually compiled on original Mac15,13/UID501 for arm64/macOS14.
They have not been executed with private input or signed for distribution.
The observer was compiled successfully in the earlier run whose viewer compile
failed. The final viewer receipt links the unchanged successful observer and
preserves both outcomes. Signing must not relabel either compilation as the
current tooling commit or repeat it silently. The fixed `desktopCompileBindings`
in each public result binds these three source/receipt/original-byte/code-prefix
identities; the signed result additionally binds their actual signed files.


The driver imports definitions from the exact reviewed public offline verifier
source hash21aeaea2, excluding its module dispatcher. It never invokes that
source's offline installer. Root/source custody, real queue ancestry and code
closure, bounded native command supervision, no-entitlements Mach-O checks and
the two pinned vendor code prefixes retain their reviewed implementations.
The signing process uses a relative budget of1..900seconds from
`AGLIT_CUSTOMER_BOOTSTRAP_SIGNING_BUDGET_SECONDS`; its outer reviewed launcher
must cap queue waiting plus execution and tear down its exact owned groups.
Do not exchange absolute Python3.9 macOS `time.monotonic()` timestamps between
fresh interpreters.

## Source and public packet staging

Use a fresh task checkout created by the mandatory worktree helper from the
reviewed signing commit. Include this script/schema, the unchanged offline
verifier, the pristine Swift pair/schema, the four desktop source/schema leaves
under `packages/desktop-app/electron/`, and the actual canonical heavy/finite
queue sources plus their CPU/watchdog closure. No dependencies, employee image,
model auth, environment file, user profile or default configuration is staged.
The native driver requires its exact clean source HEAD to equal the public
`toolingSourceCommit`; the root producer independently pins the reviewed source
bytes before sending anything to the original trusted SSH target.

On the existing pinned `admin@agle.<tailnet>.ts.net` connection, confirm native
Darwin/arm64, UID=EUID501 and VirtualMac2,1. Do not change physical assignment.
The artifact parent is the user's central retention namespace
`/Users/admin/.aglit-ai/purgeable-artifacts`, owner501, canonical and not writable
by group/others (the existing mode0755 is admitted without changing it). Create a fresh
exclusive `customer-bootstrap-<UUIDv4>` job root, owner501/mode0700, containing
exactly:

```text
packet/
signing-progress.jsonl  (new, zero bytes, owner501/mode0600)
```

The private packet contains exactly these twenty public files, verified at both
ends against the full source constants:

```text
customer-guest-enrollment
tart-guest-agent
compilation-receipt.json
customer-guest-pristine-enrollment.swift
customer-guest-pristine-enrollment-native.swift
customer-guest-pristine-enrollment.schema.json
customer-restore-image
restore-compilation-receipt.json
customer-restore-image.swift
entitlements.customer-restore.plist
customer-tart-channel
customer-tart-channel.swift
tart-channel-compilation-receipt.json
customer-mac-vnc-client
customer-mac-vnc-client.swift
customer-guest-desktop-observer
customer-mac-guest-desktop-observer.swift
customer-mac-desktop-continuation.schema.json
desktop-compilation-receipt.json
observer-compilation-receipt.json
```

Keep originals on the current Mac unchanged. Transfer no password or auth file.
The schema-valid public input is a separate native owner501/mode0600 file.
The input kind is `aglit-customer-bootstrap-signing-input-v3`.
Its `packetDirectory` must identify this exact private UUID packet, not any
other artifact. Unknown keys reject before native work or file creation.

## Explicit root-owned execution

Plan invocation needs no SSH, native commands, credential or signing access:

```text
/usr/bin/python3 -I -S <reviewed-checkout>/scripts/vm/mac/sign-customer-bootstrap.py --input <owned-public-input>
```

The later root-approved execution must use genuine canonical heavy and finite
leases, priority19, a private original SSH FIFO and an outer source-pinned
guardian/producer that waits for the exact closed admission frame before sending
the approved unlock input. It must filter only closed progress frames and keep
raw native stdout/stderr out of logs/recording. Fixed final command:

```text
/usr/bin/python3 -I -S <reviewed-checkout>/scripts/vm/mac/sign-customer-bootstrap.py --input <owned-public-input> --sign --confirm-root-reviewed-customer-bootstrap-signing
```

The driver creates exclusive `unsigned/` copies of all twenty admitted files and
`outputs/` copies of only the six binaries. It emits closed admission only after
source, compiler, code prefix, no-entitlements, native platform, queue, private
FIFO and fresh-output checks. Only then does it invoke the fixed previously
approved Security unlock source44b74925 through the original FIFO. No credential
is read by the public driver or sent to argv/environment/files/progress. Root
alone approves and initiates that action. There is no profile query or Keychain
ACL/partition-list/search-list/password change.

Only fresh output copies receive the full Aglit Developer ID signature, hardened
runtime and Apple secure timestamp. The worker, vendor agent, relay, VM viewer
and desktop observer receive no entitlements. The restore helper receives only the exact source-pinned
`com.apple.security.virtualization:true` entitlement. No preserve-metadata option
is supplied. Independent per-architecture parsing rejects entitlement slots and
blobs for all five helpers without entitlements, admits the restore helper's exact signed XML plus
bounded DER/CMS slots, verifies all unchanged compiled/vendor code prefixes, and
bounds the complete Mach-O slices. Native strict all-architecture validation
enforces the full publisher requirement and independently reads the restore
helper's signed entitlement dictionary. Each architecture must have runtime
flag0x10000, TeamIdentifier8DVJD3J343, secure timestamp and a native CDHash.

The signing receipt binds all five actual compilation receipts/source bindings,
vendor provenance and actual final signed hashes/sizes/CDHashes. Original Mach-O
code prefixes remain fixed across signing. Native hardened-runtime admission
reads exactly one anchored CodeDirectory record for each architecture, so a
pathname cannot supply the flag check. Unsigned originals remain held and rehashed. It
reports execution, installation, notarization, factory boot, GUI/token ownership,
runtime and distribution false. Use actual signed hashes in a later frozen50d
offline input without relabeling its compiled worker source.

All interruption/failure paths preserve the owned job and inputs. There is no
automatic overwrite, adoption, retry, publication, guest boot or image operation.
The outer native launcher must retain the actual supervisor/group cleanup
contract while the approved private helper runs; no new launcher is fabricated
by this source. A reviewed source commit does not imply successful signing,
first-account enrollment, first GUI login or SecureToken/volume ownership.
