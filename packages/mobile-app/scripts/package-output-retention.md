# Native mobile output retention

Normal `package-commands.cjs build` claims the existing machine-heavy lease before
shared interface generation or reserving an output UUID. Under that original
lease it runs one bounded local output retention pass, then accounts for the entire
platform's generated output pool and checks actual filesystem headroom. It repeats
admission immediately before reserving each output. Native compiler/store arguments
and selected build identity remain unchanged.

Native custody resolves `AGLIT_HEAVY_DEPLOY_LOCK_ROOT` for the original inherited
build invocation, with the global maintenance root as its unset fallback. A path
alone grants no authority: canonical owned directories, held lease-record identity,
original native owner occurrence, ancestry and unchanged wrapper source remain
mandatory. Repeated checks bind the same root and native lease directory.

Before iOS output admission, the same normal build also retries up to eight
instrumented upload-scratch capsules whose original altool uploads have verified
successful terminal results. This reuses `ios-upload-scratch.cjs`'s original
admission lock, device/volume identity, native-reference checks, held payload
hashes and durable per-member intent. It allocates no new upload or scratch
directory. Failed uploads, legacy temp directories, live owners and changed or
unknown custody stay protected. A deferral preserves the build's independent
capacity and output admission checks. Report actual free-byte observations
separately; a maintenance invocation does not establish recovered capacity.

Admission preserves the canonical 10,000,000,000-byte free-space reserve plus a
1,000,000,000-byte minimum allowance for new output. Each platform has a conservative
24 GiB logical output budget and fewer than 64 live or unknown output slots.
iOS accounting also includes every original iOS operation capsule: full witnesses,
journals and payload held by an interrupted native claim. Recorded producers whose
output has not appeared yet still consume a live slot. Accounting includes legacy
output, is limited to 100,000 entries / 30 seconds, and never follows links. Logical bytes are not APFS private allocation or recovered free space. This
is an additional admission bound, not a prediction of the full compiler's disk use.
The normal Pipeline physical-host admission and its continuous capacity guard remain
necessary. At the measured 11.8 GB iOS / 1.43 GB Android footprint, the pool budgets
admit existing data; the actual free-space reserve can still defer a build.

New iOS producers record their native PID occurrence before starting the build.
After the exact successful built receipt is published and all original recorded
command groups close, `ios-copied-archive-custody.py seal` captures the successful
`AglitAI.xcarchive` from that same original producer. Its private witness binds the
original operation/receipt bytes, source provenance, complete held native tree,
volume UUID, full inode birth, ACL/xattrs and file hashes. The held IPA's SHA-256
and native bundle identifier, marketing version and build number must agree with
the copied archive. Boot-local filesystem device numbers and private allocation
are observations, not permanent identity. Historical descendant closure stays
**false**. An old checkout disappearing or advancing does not establish closure.

A deferred capture logs preserved custody after the known successful build; it
cannot turn that successful outcome into a failure or duplicate upload. The helper
accepts `owner`, `seal` and bounded read-only `account` actions. Archive retirement
is pending a separately qualified generic current/captured/queued/delta reader
projection plus the mobile Store policy. The archive policy has no retirement command.
Failed signed fallback archives require their own exact creation-time producer
record; a later filename scan cannot adopt them.

Admission separately bounds 4096 platform-root entries, including allocation
ledgers. The exact private `build-number-<appId>-<marketing-version>.json`
serialization authored by `deploy-ios.js` is counted as retained build-number
metadata rather than a live output slot. Its closed app/version identity and
integer build in 1–9999 must match its filename, through the existing held-file
reader; malformed, changed, linked or unknown files remain live. The counters are
never removed or reset, because they prevent native build-number reuse. All their
bytes remain in the 24 GiB budget; admission reports `buildNumberLedgers`
separately. The 64-live-output and 4096-audit-entry bounds are unchanged.

Only small source-known iOS audit
content (at most 128 entries / 8 MiB per root), with an original new producer's
compact seal, exact receipts and fresh original native owner-occurrence
observations, can stop consuming a live slot. Active, building, pending, unknown, changed or legacy roots remain live.
All audit bytes still count in the 24 GiB budget. A single bounded Python `account`
request verifies original new producer IDs and exact already-completed native
claim/member journals without reopening retired source names. Python compares full
native integers losslessly, including values above JavaScript's safe range, then
returns compact string hashes/IDs. Mutated or interrupted ledgers stay live. An
unavailable/malformed bookkeeping response marks every output live and is reported
in `bookkeepingState`; the independent byte and actual free-space limits still apply.
Each producer/owner ID array is limited to 4096 IDs, with 512 KiB of closed input,
256 MiB of control
observations and 25 seconds. This accounting does not delete or reselect anything.

Completed unpublished v2 failures have one additional narrow policy:
`completed-failed-ios-log-retirement-v1`. Keep the newest two failed attempts from
the same original source checkout, and retire at most one older fixed
`logs/archive-device-build.log` per normal build pass. Only a root containing its
exact reservation and that one plain log (at most 8 MiB) qualifies. A private
original operation must prove a finished unsuccessful native command, its original
PID occurrence absent, every recorded isolated group closed/absent, no selected
receipt publication, and unchanged previous receipt bytes. A nonzero exit can
prove recorded command completion even though `ownedNativeCommandGroupsClosed`
remains false under the successful-build-only field definition.

The existing native custody engine captures the file's full hash, inode/birth,
metadata and volume identity. After repeated heavy-lease, original source, local
selection and all-user native-reference checks, a durable private intent records
that exact witness. An exclusive same-volume native rename claims only the held
log into the original operation capsule, followed by an exact held-file unlink
and durable completion with zero remaining links. Reservation, empty log directory,
previous receipt and all operation records stay intact. The helper reports logical
bytes and actual free-space observations separately. Completed custody plus an
empty original log directory lets that UUID root count as audit metadata; its
bytes still count. An interrupted intent/claim, reappearing log, unknown file,
IPA, archive, symbol bundle, upload or selection stays protected/live. There is no
recursive deletion, directory retirement or automatic interrupted-intent settlement.

Local selection inspection admits the authored private
`.deploy-state/mobile-versions/<40-hex-source>/{ios,android}.json` subtree through
`mobile-release-version.cjs`'s canonical allocation reader. Directory membership,
held file identities and bytes join the same bounded pin snapshot. Unknown nested
state, links, malformed allocations or changed history remain protected. The
native failed-log guard invokes this same read-only reader instead of duplicating
allocation/version rules; it requires the existing Node runtime on the original
host PATH.

The standalone `--preview` and normal collector use the same policy; native
`failed-preview`/`failed-retire` are internal actions of the adjacent custody
helper. Only those failed-log actions accept `--source-root <original-checkout>`
for recovery from a separate coherent tooling checkout. The operation's exact
original source-root binding, canonical owned directory, clean committed source
and local selections remain mandatory; the native core loads from the tooling
revision. Actual original-host preview and reviewed apply remain necessary evidence;
syntax validation alone does not qualify native retirement.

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
  Their verified marketing-version/native-build pairs must be strictly newer:
  compare marketing versions first, then native builds within the same version.
  Native build allocation is scoped to a marketing version, so a later version
  can legitimately reuse a native build number.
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

Historical bookkeeping compares PID, UID and native start seconds/microseconds for
every related original build/upload owner. An unrelated process reusing that PID
does not keep completed metadata live; the same original process or an unknown
observation does. Recorded successful closed command groups are verified through
the original sealed snapshot, without probing unrelated reused numeric PGIDs.
Immediate original archive capture still requires actual command-group absence.
These observations only affect bounded accounting, never deletion authority.

Normal PackageCD also retries instrumented successful upload scratch before
allocating dispatch. It holds the real runner and configured package SQLite
lanes, refuses unresolved ownership, and invokes the original heavy maintenance
mode. A strict private cursor rotates up to eight capsules within the existing
45-second inventory/cleanup budget. Native closure, device identity, held hashes
and original per-member deletion intent still decide every unlink. Failed,
legacy, active and unknown scratch stay protected. The existing outer watch loop
can revisit this phase below the build floor; status publication stays read-only.
Deferred or stopped collection uses a separate one-minute retry throttle; it
does not consume the hourly successful-maintenance cadence. Small scheduling
records neither prove native closure nor grant retirement authority.

## Android creation-time custody

The original Darwin Android release producer now records a distinct pre-build
native occurrence and, after successful receipt publication and recorded command
group closure, seals the exact copied AAB. The witness reuses the qualified
native tree ABI for held full hashes, persistent volume UUID, inode/birth, mode,
ownership, flags, ACLs and xattrs. The actual protobuf package/version/build
manifest is read from the same inherited held descriptor; a pathname replacement
cannot substitute its contents. Its reader is joined through the existing bounded
native subprocess-group capture path. Original source, parent occurrence, heavy
lease, receipt and artifact identity are repeated before immutable publication.

This is `original-android-copied-bundle-custody-v1`, not the iOS archive policy or
a legacy adoption. The operation, full witness and compact seal retain actual
creator hashes and explicitly grant no retirement or historical descendant-closure
authority. Deferred capture preserves the known successful build and all outputs.
Android admission includes all original Android operation-capsule bytes in the
existing output budget; these capsules never qualify as retired audit-only output.
Non-Darwin producers stay on their existing protected path. Android collection
still needs fresh complete Google Play/current/queued/newest-two/rollback/readers
protection, independently verified backup custody and a platform-native claim
engine. No AAB, IPA, archive, dSYM, selector or Store state is deleted here.
