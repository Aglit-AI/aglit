# Native mobile output retention

Normal `package-commands.cjs build` claims the existing machine-heavy lease before
shared interface generation or reserving an output UUID. Under that original
lease it runs one bounded local IPA retention pass, then accounts for the entire
platform's generated output pool and checks actual filesystem headroom. It repeats
admission immediately before reserving each output. Native compiler/store arguments
and selected build identity remain unchanged.

Admission preserves the canonical 25,000,000,000-byte free-space reserve plus a
1,000,000,000-byte minimum allowance for new output. Each platform has a conservative
24 GiB logical output budget and fewer than 64 top-level output directories; accounting
includes legacy output, is limited to 100,000 entries / 30 seconds, and never follows
links. Logical bytes are not APFS private allocation or recovered free space. This
is an additional admission bound, not a prediction of the full compiler's disk use.
The normal Pipeline physical-host admission and its continuous capacity guard remain
necessary. At the measured 11.8 GB iOS / 1.43 GB Android footprint, the pool budgets
admit existing data; the actual free-space reserve can still defer a build.

Retention is a separate policy for new v2 iOS package operations. It can unlink
only one superseded `AglitAI.ipa` per pass, after all of these checks:

- The original v2 build explicitly records `superseded-internal-ipa-v1`; exact
  private original built and previous-upload receipt bytes bind source, version,
  output path and SHA-256. Every operation for that output belongs to this original
  source and consists only of a successful build and successful internal TestFlight
  uploads. Unknown, pending, attention, generic deploy and production operations
  protect the output. Legacy v1 records are never upgraded or reinterpreted.
- The original native owner PIDs are absent. Every recorded isolated native command
  group is absent. Native commands retain the existing parent-death watchdog, and
  a late group protects its output without changing the native command's actual
  success. `nativeDescendantClosureVerified` stays **false**. The separate group
  flag proves only those owned groups, not historical escaped descendants.
- Fresh GET-only App Store Connect reads, using the existing credentials/client,
  bind the exact app, marketing/native build, `VALID` processing and
  `IN_BETA_TESTING` internal availability. There is no App Store version association
  and no beta-review association. Two newer retained internal outputs have their
  own exact successful original receipts and fresh verified later Apple uploads.
  No Store state, groups, review, expiry or publication is changed.
- The committed original source and available historical commit match. Complete
  bounded local selection/direct-QA state protects current/rollback and unknown
  opaque state. Native process arguments, cwd, open files and mapped files over
  the exact output are checked repeatedly, separately from capsule outcomes.
- A held no-follow, single-link, original owned IPA retains its full hash and native
  identity. The parent, original records, source and pins are rechecked before and
  after a durable private intent, immediately before the exact unlink.

Signed xcarchives, dSYM, source, selected/current/rollback outputs, receipts and
Store state are preserved. Android output and legacy mobile output remain protected;
this collector does not claim their lifecycle is migrated. Those preserved outputs
count against the admission budget, so they cannot grow silently without bound.
Quota exhaustion requires original-owner reconciliation, not a raised limit or an
age-based purge. Native sharing or separately authorized archive retention is still
needed for the preserved archive/symbol pool.

The standalone helper defaults to read-only preview:

```
node packages/mobile-app/scripts/package-output-retention.cjs --preview
node scripts/deploy/with-heavy-deploy-lease.js --disk-mode maintenance --label mobile-package-retention --wait-ms 0 -- node packages/mobile-app/scripts/package-output-retention.cjs --apply
```

A pre-intent lookup/inventory failure defers cleanup; an otherwise valid build must
still pass its independent quota and reserve checks. A durable interrupted intent
blocks further output admission. No record, temporary intent or unknown entry is
silently removed to make a new operation fit. Source review/merge is separate from
actual next-writer adoption and measured filesystem recovery.

For an exact complete interrupted intent, use `--reconcile <intent-uuid>` (preview
by default), then the same command with `--apply` through the original heavy lease.
Reconciliation binds the original private intent, unchanged receipt bytes, stable
native volume UUID and inode/birth metadata, original source HEAD, local pins,
absent original owner and repeated native output-reference closure. If the exact
original IPA is still present with its original inode and full hash, reconciliation
only cancels that intent and preserves the file. If it is already absent after the
original intent, it records that absence without another unlink, upload or selection
change, and claims **zero** newly recovered bytes. Changed/unknown inode, source,
records, pins, volume, owner or incomplete intent remains protected. Reconciliation
never uses a boot-local filesystem device number as persistent authority.
