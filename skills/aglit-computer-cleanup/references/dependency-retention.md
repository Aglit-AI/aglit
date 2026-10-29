# Dependency ownership and bounded retirement

Keep one reusable completed dependency install in the configured committed-source
cache. Remove older exact root/package `node_modules` and disposable install stores
under the same cache-stage lock even when retained release artifacts protect the source
stage. Preserve locked or unknown installs. The committed-source installer uses a
job-local pnpm download store and removes it in `finally`; do not copy writable
`node_modules` between task worktrees or create permanent per-job download stores.

For interrupted explicit dependency-only cleanup, preserve the original private
plan and `retiring` intent. The same supported plan/recover entry point can
revalidate and resume completed target boundaries. Never clear the intent to retry;
changed or partially removed targets remain protected for separate review.

Manual dependency recovery must understand the installed native pnpm producer,
not assume the pnpm 11 metadata shape forever. Native pnpm 12.6 omits empty
optional fields and uses `hoistedDependencies`; recursive commands also write
`.pnpm-task-run-state-v1`. Admit only the qualified producer schema and bounded
owned completion records. Bind record identities, hashes and directory membership
into the original plan, including interrupted recovery. Missing completion,
unknown fields, nonempty marker payloads and symlinks remain protected. Keep
frozen install-input, declared-package, native-use, configured-pin, heavy/store
and original plan/intent checks. Producer support is not cleanup adoption or
measured recovery; run the real guarded plan/apply and retain actual free bytes.

For the explicitly selected manual-worktree dependency operation, retain its
canonical heavy/store custody and every selected-source pin, provenance, registration
and scoped native guard. Unrelated warm target lanes do not consume or mutate that
installation and must not indefinitely starve its retirement. This exception does
not change automatic cleanup, legacy failed-job, store-prune, Gradle or tooling
retirement admission; their existing idle requirements remain in force.

The manual collector's exact October 18 legacy TestFlight UUID/HEAD cohort has
separate generated-dependency custody. Refresh canonical failed resource-job and
active-reference observations, then use its original resource recovery branch and
all existing manual guards. The failed-build candidate API intentionally excludes
resource jobs; never relabel one as a build or infer publication settlement from
failure. Preserve source, refs, compiler/archive outputs and signed release records.
See [the exact cohort runbook](../../../scripts/deploy/pipeline-failed-candidate-retention.md#exact-legacy-testflight-dependency-cohort).

Existing dependency installs need their own owner-aware disposition: sparse new trees
do not reclaim retained `node_modules` in old checkouts. Census exact registered roots
first, distinguish symlinks/junctions from real directories, and measure only selected
provenance-known dependency roots with a time limit. Resolve links without double
counting their targets. Distinct file inodes and link count one do not prove exclusive
APFS extents; never multiply a representative installation by the directory count.
Record measured versus unknown allocation and actual netfree separately. Preserve
paused, active, dirty, unknown and release-owned installs even when large; verify the
canonical owner and all live/protected references before removing an eligible obsolete
install or checkout. On Windows account for junctions and mapped/open native modules;
on macOS account for symlink targets, open files and APFS sharing. A dependency-free
creation default is prevention, not evidence that legacy installs have been cleaned.

Committed-source disk-pressure pruning must exclude stage-lock directories and
re-read each stage manifest after claiming its original installer lock. Only
terminal completed/failed stages admit payload removal; completed dependencies
inside a preparing or unknown build do not prove that build's owner has settled.
Keep unknown/interrupted sources, live stage owners and original release-output
pins even with keep-completed=0, and report skipped unsettled stages separately.
Qualification must exercise the actual native collector on those states; source
merge does not establish adoption by retained deploy-tooling copies.

## Committed-source dependency-only recovery

A terminal failed export may retain a private dependency graph after its copy policy is fixed. Preserve source files and immutable producer manifests. Use the existing maintenance entrypoint with `--prune-committed-source-cache --committed-source-dependencies-only` and an explicit keep count under the original `with-heavy-deploy-lease.js` machine lease.

Admission requires a terminal completed/failed stage, exact cache name/source root/original lock hash, qualified bounded native pnpm11/12 metadata, original store binding, no stage installer owner, complete native process/open-file closure and a fresh check before unlink. Remove only `node_modules`; preserve source exports, archives, documentation, stores and producer records. Preparing/unknown stages, release pins and unrecognized graphs remain protected.

Legacy pnpm11 stages may name their original `.pnpm-install-store/v11` after it was removed. Admit only that exact stage-local path with completed dependency provenance, qualified hoisted/`.pnpm` shape and the original source-lock hash. Do not recreate a missing private store; a present store and parents must retain canonical owned-directory custody. Preserve symlinks and unrelated stores.

Unlinking pnpm hardlinks can alter retained source files' link counts and ctimes without changing bytes. Preserve the original producer manifest; verify retained authored files/symlinks against their original Git objects and source/root binding, report expected metadata differences, and measure actual free bytes separately from graph size. Do not replace receipts or claim complete stamp equality from unchanged file counts. A repaired importer is not migration of old graphs.

When native pnpm cleanup itself leaves locks, inspect its original attempt.
Exactly three positively joined discovery commands prove no prune was started;
normal idle maintenance can recover those namespace locks plus its bound outer
retention lock after a fresh native census. Preserve the attempt and renamed
owner directories. PID age, free disk space or an absent process alone never
authorize lock deletion.

A stale website can be an owned source-admission failure, not a disabled gate:
the mobile-only sharp branding fallback can dirty tracked mobile icons during
a website dependency build. Preserve existing generated changes before repairing
that source, and verify the scoped non-mobile build leaves it clean on the next run.
