# Resume the accepted 1814 customer DMG

This command finishes the retained, already signed DMG after an interrupted normal
packaging waiter. It never compiles, signs, submits another Apple job, unlocks a
keychain, modifies the frozen app, installs, launches or publishes. The input
schema pins the actual independently observed frozen source, version, sealed build
fingerprint, app ASAR digest/size, app and DMG CDHashes, pre-staple DMG digest/size
and existing submission ID. This is a specific recovery, not an override for other
artifacts or a readiness declaration.

Use a clean reviewed tooling checkout. Its `toolingSourceCommit` is separate from
the `1814` artifact source. Root owns any approved existing-keychain unlock and
must do it inside the actual admitted queue immediately before this command.
No password, Apple ID, team override, environment credential or signing identity
is accepted by this command.

## Apple receipt

The private input and independently prepared Apple receipt are regular,
single-link, mode-0600 files in canonical owner-controlled directories. Input
matches `customer-mac-resume.schema.json` exactly; duplicate and unknown keys are
rejected. The separate receipt matches `$defs.appleLogReceipt`; its SHA-256 is
pinned by the input. Its observed status fields do not authorize stapling; the
fresh native Apple query must establish acceptance independently.

`logSha256` is SHA-256 of the exact genuine native Apple log stdout, fetched with
`--no-progress`, JSON output and no output path. The existing receipt is preserved;
its observed log digest is pinned in the schema. The finalizer independently fetches
that exact native Apple log using the existing UUID-named Keychain profile and
requires real `Accepted`, job ID, archive filename and original DMG SHA-256 equality,
plus the exact raw log hash. The independently verified frozen app and actual DMG
bytes establish source binding. Receipt booleans grant no notarization authority.
An output-format change rejects before mutation instead of rewriting evidence. A history
row, copied boolean, fabricated feed, caller-provided status or process-start
acknowledgment cannot authorize stapling.

Do not dump the raw Apple log, private configuration or native error output in
task evidence. Preserve the genuine native log privately for its owner.

## Invocation

Install only the reviewed task's dependency closure required by the existing
`@electron/asar` and `app-builder-lib` APIs; do not borrow writable dependencies
from another checkout. Missing APIs reject before artifact mutation. The command
requires native UID 501, `/Users/admin`, Darwin arm64 and the existing trusted
`VirtualMac2,1` build guest. It is not a command for the user's physical Mac.

Preserve the release owner's actual shared machine budget and finite queue root;
do not create independent lease locations or forge inherited admission flags.

```sh
AGLIT_LOW_RESOURCE_SERIALIZE=1 node scripts/deploy/with-heavy-deploy-lease.js \
  --label desktop-customer-resume --wait-ms 1800000 -- \
  node scripts/dev/low-resource-run.js -- \
  node scripts/deploy/resume-customer-mac.cjs --input /absolute/private-input.json
```

Root's private unlock wrapper may own the finite child and invoke this command
after unlocking. The finalizer verifies actual ancestral heavy/finite owners,
including only the leading PID from the finite record; it never dumps other job
arguments. Native children inherit the owned finite workload group. The outer
finite wrapper/watchdog remains responsible for that exact group on cancellation.
Retain its live job deadline and cleanup; do not launch this command detached.

## Validation and effects

Before any changes, the output directory must contain exactly the existing DMG.
Unknown files, a partial ZIP or old metadata reject. The command validates:

- Clean tooling provenance and all frozen artifact pins.
- Actual source-bound customer entry, all 855 recorded file hashes/lengths in
  unpacked resources or exact ASAR entries, and the existing pure aggregate
  fingerprint calculation. No ASAR-wide extraction or mutating sealing hook runs.
- Strict Aglit Developer ID identity/team, app hardened runtime, app stapling,
  enabled Gatekeeper and actual notarized acceptance.
- Independently fetched Apple log, and the DMG's exact original hash immediately
  before stapling. Native tool custody allows only the previously reviewed
  canonical root/admin mode-0775 `/Applications` parent exception; descendants
  and private/source paths remain protected and Apple's signature is verified.

It staples only this accepted image, then requires the same DMG CDHash, strict
signature, valid staple, enabled Gatekeeper and actual notarized acceptance.
It mounts this exact image read-only at a new private temporary mount, verifies
its app independently, and compares the full app tree with the frozen app before
ZIP generation. Relative internal symlinks are included in that comparison;
escaping links reject. Existing app bytes are never changed.

ZIP and gzip blockmap are generated in fresh private staging, then promoted using
`COPYFILE_EXCL` and independently rehashed, preventing replacement of a path that
appeared during verification. `customer-installer.json`, `latest-mac.yml` and
`SHA256SUMS` follow the existing packager's APIs and contracts. Every new metadata
file is created exclusively; no existing file is overwritten. Final manifest hashes and
size come from the actual stapled DMG. The free-space check reserves the source
app's measured byte count plus 256 MiB for staging, and rechecks the actual staged
ZIP size plus 256 MiB before exclusive copying; it is a planning
reserve, not a repository-wide disk floor.

Only the owned private mount is detached, with no force or broad mount discovery.
Temporary empty mount directories are removed only after successful detachment.
Private staged archives are removed only after complete verified finalization;
failure returns their owned work directory and preserves them. All retained
release files survive failure. Stapling changes the original DMG
digest, so an interrupted partial finalization requires owner review; do not
delete artifacts or blindly retry with the original pre-staple input.

The closed result reports `published: false`, `installed: false` and remaining
packaged-security/physical acceptance. It does not establish customer setup,
OAuth reuse, GUI permissions or AI browser-control E2E. Root must review the code
before execution and the actual resulting artifacts before any promotion.
