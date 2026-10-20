# Private fresh factory export

`export-customer-factory.py --input /absolute/private/input.json` admits a read-only
plan for one fresh, stopped shared-admin v3 factory. Add `--export` only to produce
its archive and material. Neither invocation boots a VM, creates an account,
performs qualification or publishes anything. Use the frozen source through the
canonical `with-heavy-deploy-lease.js` → `low-resource-run.js` wrappers with
`AGLIT_LOW_RESOURCE_NICE=19`; the actual wrappers must be live ancestors of the producer.

The closed input is `customer-factory-export.schema.json`. It selects the actual
owner-private factory and existing fresh qualification candidate, hash-pinned
original preparation input, birth/preparation records, signed native bundle,
five native helper pins, and the genuine offline receipt. Root must preserve the
original root-owned `0600` receipt and make a byte-for-byte, fsynced, root-owned `0444` copy
in an owner-held control directory; pin that copy's full SHA256. A user-owned
claimed receipt is rejected. The factory layout admits exactly its original
five preparation entries plus one root-owned `0700` `offline-bootstrap-UUID` scope.

Before invoking the plan, stage the exact official Tart 2.32.1 app at the fixed
`candidate/tart.app`. The candidate initially contains exactly `tart.app` and
`native-inputs`, whose five helpers are `customer-tart-channel`,
`customer-tart-lifetime`, `customer-guest-desktop-observer`,
`customer-mac-vnc-client` and `customer-restore-image`. Original and staged Tart
must pass strict vendor signature, Gatekeeper, version and the original prep
executable hash. Current native code, source, publisher and capability guards
admit the helpers. The consumed IPSW download need not remain on disk: its full
original verification stays bound by unchanged preparation source, original
input, compiler, staging, birth and completion receipts. Those receipts are not
rewritten or relabelled. Fixed preparation families remain distinct: v2 admits
its saved 32 GiB raw floor, v3 admits its saved 28 GiB preparation-only floor, and
v4 admits its saved 16 GiB preparation-only floor. Each selects its fixed,
source-pinned input schema and requires 64 GiB ImportantUsage in the original
proof. These distinctions do not lower export's 32 GiB floor.

The producer requires native stopped state, no other observed open disk owner,
an exclusive whole-file POSIX lock on the held Tart configuration, and exactly
the three pristine VM files. It verifies current configuration, full logical
disk and NVRAM against the ROOT offline receipt. It reconstructs the public v3
manifest from the real configuration, signed public bytes and source recipe;
the deterministic manifest hash and every public-file hash must equal the real
offline receipt. The source VM stays locked and all three files stay unchanged.

Export admission requires Apple's ImportantUsage capacity of the **full logical
disk + 64 GiB maximum archive + 32 GiB reserve**, using the strictly admitted signed
restore helper and startup Data-volume custody. This advisory capacity reserves
no bytes. Actual raw free space must remain at least 32 GiB throughout export and
hashing, and the observed archive may never exceed 64 GiB. A failure aborts only
the exact owned child session, settles it, and preserves partial output. No
cleanup, allocation, snapshot purge or VM shutdown is performed.

Tart's explicit export path can truncate an existing file. The producer passes
only an absent name in a fresh held private `export-UUID` directory. After the
child closes, it hashes the entire archive, verifies the unchanged source files,
and parses the generated material with the existing shared-admin qualification
contract. An exclusive pending record first claims this candidate for the exact
producer. An APFS exclusive atomic rename admits `candidate/factory.tvm` with mode `0600`;
exclusive writes add `native-inputs/material.json` and
`factory-export-receipt.json`. Existing archives or closed output namespaces are
rejected. Any interrupted output is retained for its owner, not retried in place.

The export receipt records real byte pins and capacity observations with
qualification, runtime, account-copy and distribution claims false. A separate
current signed qualifier build and genuine physical first-login/cold-boot
qualification are still required before private catalog staging or app setup.

Tart 2.32.1's [export command](https://github.com/cirruslabs/tart/blob/2.32.1/Sources/tart/Commands/Export.swift)
and [archive writer](https://github.com/cirruslabs/tart/blob/2.32.1/Sources/tart/VMDirectory%2BArchive.swift)
do not supply this custody or stopped-state admission themselves.
