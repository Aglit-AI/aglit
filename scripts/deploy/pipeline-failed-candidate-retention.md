# Failed pipeline build retention

A failed dependency installation leaves its candidate source worktree and dependency
install indefinitely: the runner clears heartbeat state but retains candidate source
for later promotion. The general 48-hour merged-worktree cleaner deliberately excludes
pipeline candidates because sealed releases still need their source. Do not widen it.

For an explicitly authorized **terminal failed build**, use
`scripts/deploy/pipeline-failed-candidate-retention.py`. This manual collector accepts
one exact build owner and defaults to a dry run. It does not select jobs or authorize
its own cleanup. An operator must inspect the authenticated pipeline job, confirm the
terminal FAILED state and requested source, retain its original evidence, and supply
that observation in a regular JSON file outside the candidate:

```json
{
  "jobId": "<exact build UUID>",
  "action": "build",
  "status": "failed",
  "sha": "<exact 40-character requested source SHA>",
  "observedAt": 0,
  "evidence": "<original authenticated job page or captured evidence reference>",
  "authority": "authenticated-pipeline-ui"
}
```

Use the real observation time as Unix seconds; it expires after 15 minutes. This is
operator-supplied evidence, not a cryptographic authentication claim or permission
grant. Do not manufacture job state from a directory name, old log or guessed owner.
Refresh the original authenticated observation before another attempt if it expires.

```sh
python3 scripts/deploy/pipeline-failed-candidate-retention.py \
  --repo /absolute/owning/repository \
  --state-directory /absolute/configured/pipeline/state \
  --owner-observation /absolute/operator-observation.json
```

Review the exact dry-run disposition, then repeat with `--apply` within the existing
explicit cleanup authorization. Run serially, one candidate per invocation. The
collector additionally serializes itself with an advisory lock. It never stops a job.

The first supported scope is intentionally dependency-only: the candidate directory
must contain only its registered `source` worktree, with no payload, receipt, archive,
admission or unknown sibling. It requires the exact candidate recovery branch and
HEAD, fresh fetch and source ancestry in `origin/master`, clean tracked/staged/untracked
state, and no worktree lock. Ignored content is limited to root/package
`node_modules` and the exact known Spotlight marker bytes written by deploy.js.
Unknown ignored content and any candidate payload defer collection.

Complete bounded native ps/lsof inventories protect cwd, mapped/open files, source
paths and build/dependency/deploy job labels. Missing, partial, stale or failed
inventories defer removal. The owner observation, registration, source, protection
state and native references are rechecked immediately before non-force
`git worktree remove`. There is no force flag, recursive fallback or age waiver.
Native checks currently support macOS only.

The candidate directory and exact Git branch remain as recovery points; neither
remote refs nor successful/admitted/promotable releases are removed. A timestamped
ledger in `<state>/failed-candidate-retention` records owner evidence, disposition and
actual before/after free bytes. Dependency allocation estimates are not promised
netfree gains because APFS sharing and concurrent writers can change the result.

Automatic retention now runs at most hourly from the existing idle macOS build
listener under the same machine heavy lease, with zero wait when another build owns
it. The authenticated build credential asks the Worker for failed builds older than
48 hours, with no live lease, build receipt, release reference, active same-source job
or successful same-source artifact owner. Device-runner credentials cannot request
retention. A fresh exact-owner authorization is obtained immediately before the native
collector. Unknown inputs are rejected before side effects.

This first automatic scope removes only legacy dependency-only source candidates;
current external build workspaces and every candidate with payload, archive, receipt,
admission or unknown sibling remain protected. The existing collector revalidates Git,
local admissions, native processes/open files and exact owner proof before non-force
removal. Its ledger records actual free-byte change. No new scheduler or cron is created.

Flow: idle listener → existing machine lease → authenticated terminal-owner and
release-reference query → fresh exact owner authorization → native/Git guards →
non-force removal → durable disposition/free-byte ledger. Retention requires deployment
of both the Worker contract and matching listener helper; merging alone does not prove
adoption. Successful archive lifecycle retention and current external scratch retention
remain separate protected scopes.

A failed build cannot gain a new release reference through supported commands:
canary/promote require a succeeded build with a receipt, claim-build requires queued
or dispatching, reconcile requires uncertain, and completion requires a running lease.
The native removal scope is the failed job's distinct source path. Same-source new jobs
use their own worktree and cannot consume it; the shared machine lease blocks competing
local build materialization during collection. Cursor pagination rotates past protected
historical jobs so the oldest 100 cannot permanently starve later failed owners.

## Successful owning-build output cleanup

After native archive admission, the owning runner removes only its exact external
`jobs/<job>/outputs` installer staging directory. The sealed receipt is
`candidates/<job>/payload/receipt.json`, not a file at the candidate root. Cleanup
binds its SHA/digest to the exact job, admitted archive and owning build manifest,
and rechecks receipt bytes immediately before removal. Source, `build.json`, sealed
candidate archive/receipt and admitted release remain intact. The adjacent
`build-output-retention.json` records preserved/removed disposition and real before/after
free bytes; concurrent writers and APFS sharing mean logical size is not netfree.
This applies only to the current owning build after its child exits and admission
validation passes. It does not authorize independent historical output or archive purge.

Fresh bounded macOS process/open-file inventories preserve output on any observed
reference, stderr, timeout or incomplete inventory. Platforms without a supported
output-reference guard preserve output and record that reason; this does not invalidate
the already admitted archive. Output retention is auxiliary to release admission.

## Explicit manual worktree generated dependencies

A manually created mobile worktree has no failed Pipeline job authority. An operator
may separately select exactly one registered worktree and its exact merged HEAD through
`pipeline-automatic-retention.cjs --plan-manual-dependencies --worktree <absolute-path>
--expected-head <40-character-SHA>`. Ordinary selections are limited to immediate children of the
owning repository's sibling `aglit-task-worktrees` directory; the exact legacy resource
cohort below is the only additional root. It never adopts a job,
claims task completion, removes a checkout, edits source, or changes Git recovery refs.
It requires explicit cleanup authorization; it is not enrolled in automatic retention.

Invoke the wrapper through the same source's absolute `with-heavy-deploy-lease.js`
path under the existing runner config, with zero wait. The wrapper holds the canonical
machine heavy lease and nonwaiting shared package-store lease. This explicit manual
scope does not require unrelated target lanes to be idle: it never removes their
sources, installations, locks, outputs or shared-store data. An installer still
excludes collection through the same store lease. The historical store-job label
is retained so existing exact plans and interrupted-intent custody remain compatible.
The Python collector additionally verifies original linked-worktree administration,
unlocked exact registration, durable merged branch/HEAD, configured runtime pins,
closed pnpm producer metadata, committed byte-matching install inputs and project
manifests, and no tracked dependency content. Top-level dependency entries must be
named by the original pnpm hoisted-location metadata; unknown additions defer the plan.
Exact selected-path pgrep and recursive scoped lsof protect live commands, cwd, mapped
and open files. Missing, partial, warning or timed-out native queries defer collection;
raw global process or open-file inventories are not collected or reported.
The explicit manual fetch has the same bounded 120-second window as the worktree
collector's fresh-master fetch. Agle's first accepted dependency recovery stopped
before creating an intent when the former 15-second Git timeout expired. A failed
refresh still preserves every target; it never permits cached ancestry as a fallback.
An original relative workspace link may point to an unmaterialized sparse package.
The collector recognizes it only inside the selected checkout's exact `packages/`
directory when that frozen commit's package manifest names the same dependency.
The reviewed plan retains its link bytes, inode/times and frozen manifest hash.
External, changed, unknown and otherwise unverified links remain protected.
The target may also be a partially materialized, canonical owned directory on
the same volume whose `package.json` is absent. Require the same exact relative
workspace route and frozen package identity; remove only the generated link and
preserve the source directory and its contents.

### Exact legacy TestFlight dependency cohort

Seven original Agle checkouts under `<state-parent>/pipeline-sources` have merged
`codex/pipeline-resource-<job UUID>` branches and retained pnpm installs. Authenticated
Cloudflare Data Studio reads of the existing `aglit-public-api_PipelineState` object's
`pipeline-v1` instance identified all seven as failed `resource-release` / `testflight`
jobs, with matching native HEADs and no queued, running, dispatching or uncertain
job referencing their UUIDs. The automatic failed-build API does not admit resource
jobs; an empty candidate page does not establish that their installs were retired.

The manual scope recognizes only the seven UUID/HEAD pairs in
`LEGACY_RESOURCE_DEPENDENCY_HEADS`. It also requires the exact original resource
recovery branch, original Git administration, merged ancestry and every existing
pnpm, source, native-reference, plan and intent guard. A job-UUID process reference
protects these checkouts even before its child enters the source directory. The
shared configured-source guard protects all declared/default Pipeline configuration
paths, including compiler dependencies, and preserves on an unavailable inventory.
Ship the Python collector and that guard from the same reviewed revision.
The collector keeps CPU nice priority at least 15 and clears only its own inherited
Darwin background role before native process creation; native query timeouts cannot
bound an I/O-role stall inside process creation itself.

Before selecting one of these installs, refresh its canonical job status and active
references through the authenticated product/administration surface. Data Studio's
supported read-only query interface is documented at
<https://developers.cloudflare.com/durable-objects/observability/data-studio/>.
Use bounded `SELECT` statements against the existing object; never update job state,
create an object, grant access or substitute a claimed failed-build authorization.
The October 18 lookup evidence is `pipeline-legacy-source-owner-outcomes.png` in the
owning Codex chat's visualizations, with native metadata in Agle's private recovery
directory `failed-testflight-source-native-metadata-1792326264.json`.

This remains explicit operator-authorized dependency disposal, with a separate
preview and a fresh check before apply. A failed release does not prove publication
settled. Preserve every source file, Git recovery ref, compiler/archive output,
signed payload and release receipt; do not feed these observations to the failed-build
collector or enroll this cohort in automatic deletion. Record actual filesystem
free-byte changes rather than crediting shared pnpm allocation estimates.
Package-level links into this same checkout's original pnpm hoisted locations
also qualify when the target's owned regular package manifest names the same
dependency. Cross-checkout links never qualify. Their original link/inode/times
and target package hash are bound into the reviewed plan too.

The dry run persists a private exact plan covering source/branch/HEAD, original pnpm
metadata and install-input hashes, target directory identities and timestamps, and
preserved Git status/diff hashes. Review that saved plan before the matching
`--recover-manual-dependencies --worktree <same-path> --expected-head <same-SHA>` action.
Apply reruns every guard, requires equality with the original plan, writes a durable
intent before mutation, and rechecks heavy/store/native/identity guards before each exact
root or package `node_modules` removal. Interrupted intents remain protected for
review. Every other tracked, staged, untracked and ignored path stays outside the
removal targets, including build outputs and authored mobile changes. Original source
status/content and recovery refs are verified afterward, and the durable ledger records
actual before/after filesystem free bytes rather than claiming allocated-byte estimates.

Native pnpm 12.6.0 may leave renamed `.ignored_` package backups inside an otherwise
qualified manual installation. A spelling alone does not admit them. Require the
backup manifest to match the original committed workspace package or the exact
original hoisted package/version and producer manifest, with the existing frozen
lock binding where applicable. Bind every regular file and directory in each
backup to a bounded complete native/byte digest, reject links and unknown members,
and require every member to predate both original validated-install controls.
The private `manualPnpmBackups` selection preserves this provenance separately
from PackageCD capture authority. Existing task-state grammar is unchanged:
present task history must qualify; absent history is not fabricated or relabeled.
Recheck backup membership, bytes, original producers and controls before each
target removal. A producer may be absent only beneath a previously completed
target in the original retirement order, including interrupted-intent recovery.

If a guard stops an accepted manual cleanup between target removals, retain its
original `retiring` intent and plan. The same explicit plan/recover commands can
resume that exact selection. A preview never replaces the original plan. Recovery
requires matching private intent/plan bytes, the original merged source and branch,
unchanged source status/diff and frozen package inputs, and unchanged inode/times
for every surviving target. Missing targets must form the original deletion prefix.
Changed or partially removed directories remain protected; unrelated leftovers are
never adopted. Current runtime pins, store/heavy custody and scoped
native process/cwd/open-file guards still apply before each remaining removal.
Recovery preserves the original intent bytes in a private backup and fsyncs a
separate progress receipt. Each removal also journals its exact target before
`rmtree`; a surviving in-progress target stays protected even when only a nested
directory changed. Legacy intents without that journal require an original terminal
guard-failure result proving a completed removal boundary. Killed or failed removals
are not adopted from directory timestamps alone. Completion is recorded only after every original target
is absent and source/recovery checks pass again. A selected source reference,
changed target or occupied shared store can defer recovery without requiring an
operator to clear the original intent. Unrelated warm lane activity does not.

```mermaid
flowchart LR
  A[Explicit path and merged HEAD] --> B[Heavy and store guards]
  B --> C[Pnpm provenance and scoped native guards]
  C --> D[Saved exact plan reviewed]
  D --> E[Fresh identical plan and durable intent]
  E --> F[Generated dependencies only]
  F --> G[Source, refs and actual free bytes verified]
```

Historical committed manifests may predate `packageManager`. In that case the original
pnpm metadata must still identify a versioned pnpm producer; a declared committed pin,
when present, must match. The current collector's newer package-manager version is not
substituted as historical install evidence. Original workspace links are admitted only
when the entry is a symlink resolving to an exact project in the validated original
pnpm workspace metadata and its scoped package name matches that project's frozen
manifest identity. Their source targets remain outside all removal roots. Arbitrary
links, unknown files and empty unknown scope directories remain protected.

Manual dependency retirement retains the same complete scoped native checks before
each removal. Its native file query allows 90 seconds because Agle's original
large checkout took 63 seconds to inventory; the parent allows 20 minutes for
serial revalidation and removal. A native timeout still preserves the selection
and records only the executable and timeout, without command arguments. Source
diff preservation uses full object IDs so unrelated Git object growth cannot
change an otherwise identical diff's abbreviation and reject verification.

Source preservation fingerprints disable Git index auto-refresh, filesystem
monitor integration, external diff commands and text-conversion drivers. A bounded
read-only guard must not create an index lock or run repository-defined converters.
All four initial/final and interrupted-recovery paths use the same raw binary diff.
Existing plans retain their original fingerprint and still reject any changed source.

## Historical Desktop dependency copy producer

Closed PackageCD captures also admit the exact frozen Desktop before-pack hook
that refreshes cloudflared after copying the provider closure and includes
`undici`/`ws` in its required runtime packages. Its exact SHA-256 and unchanged
provider-runtime helper are qualified alongside the existing hook. Each installed
producer still must match its original source commit byte for byte; the collector
reads that producer's own required package names. This adds no retirement
authority: original journal closure, source custody, native references, current
and donor exclusions, and original cleanup locks remain required.

Closed Desktop capture retirement also recognizes the original supported native
inspection/reboot reconciliation when its immutable archived failure flag remains
false. The existing closure verifier must accept the original receipt and controls,
and its callback must match the exact closed dispatch row and reconciliation event.
The archived state and successor admission remain unchanged; absent processes, a
closed row alone or unknown native closure cannot qualify the capture.
