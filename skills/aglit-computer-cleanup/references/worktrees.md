# Worktrees and source protection

## Choose the authorized operation

A Git registration is not necessarily an existing checkout. Report missing registrations and real directories separately. For metadata-only cleanup, preview `git worktree prune --dry-run --verbose` and use ordinary `git worktree prune --verbose`; preserve locks and Git's default expiry. This does not delete checkouts or branches.

For existing directories, choose the daily owner-based policy below or the explicitly requested merged-worktree policy. Neither a branch name nor a clean Git status supplies ownership or deletion authority. A user-authorized exception applies only to its stated scope.

- Worktrees: require a completed canonical owner, merged commit, clean Git state and
  no staged/untracked/protected ignored content or live process/deploy references.
  An installed scheduled service retains its source between runs. Before retiring
  a candidate, inspect its owning LaunchAgent or Scheduled Task's actual executable,
  working directory and canonical configuration references, even when no process is
  running. Preserve Package CD's installed entry, configured package checkouts and
  selected controller generations; respect their Git worktree locks. A merged, clean
  checkout is not disposable while a registered service still depends on it.
  If the authenticated user explicitly authorizes disposal of committed old checkouts,
  an unmerged commit may be preserved through verified durable local and remote recovery
  refs matching the exact HEAD. Require the same completed/inactive owner and clean,
  protected-content, live-process and release-pin checks; preserve all recovery refs.
  An unmerged branch alone is not a deletion blocker under that specific authority.
  Never merge unrelated source changes merely to make the checkout disposable.
  Remove one exact checkout with non-force Git. Prune only unused merged local branches
  with verified recovery refs; preserve remote branches and every active/paused owner.


For an explicitly user-requested merged-worktree purge, including a scoped manual
folder purge, use `scripts/deploy/prune-merged-worktrees.py --apply --fetch` under the owning
deploy lock without inferring canonical task completion. This is the user's specific
merge-based disposal policy, separate from daily maintenance ownership admission.
Require ancestry in freshly fetched `origin/master`, clean Git state, native
process/cwd/open-file checks and fresh registration/HEAD revalidation. The user
has removed the age cutoff: verified merged and inactive checkouts are eligible
immediately. Legacy `--min-age-hours` arguments do not restore a waiting period.
Preserve primary/launching/locked checkouts, protected ignored content and desktop
compiler generations. Keep branch recovery refs and every skipped ledger row; use
non-force removal with bounded batches. Failed fetch/native inventory defers deletion.
Lock paused reusable checkouts explicitly. A Watchman cached-directory handle is not
permission to ignore native references. Use the collector's same-user daemon
socket adapter only for an otherwise eligible checkout with zero subscriptions,
triggers and asserted states; preserve any other process, unknown metadata or
shared parent watch. Release only the exact idle watch and then repeat the full
native and non-force Git guards. Never kill/restart Watchman or unwatch all roots. A dangling DIR handle may be
classified as stale only with fresh same-daemon peer proof that the exact root
and all overlapping watches are absent. Preserve every process argument, other
process, regular/mapped file and renewed watch; repeat the proof before Git removal. Large native removals need their full
bounded removal window: the former 30-second timeout left partial checkouts that
then failed clean-state checks forever. Keep the outside-Git removal intent and
completion receipt; never force-remove a partial checkout or infer its original
state from age. Recover only proven changes made by the interrupted removal. See
[deploy startup cleanup](../../../scripts/deploy/deploy-startup-cleanup.md).

Keep source-fingerprint probes read-only: disable Git diff index auto-refresh,
external diff and text conversion as well as filesystem monitors. A timed-out
metadata probe must not strand an index lock that prevents later cleanup.

## Registration census

Enumerate the complete owning repository registry with `python3 scripts/dev/registered-worktree-census.py --repo <owning-repository>`. If unavailable, use `git worktree list --porcelain` from that exact repository. Keep the JSON/ledger outside Git and represent every registration, including missing, locked, inaccessible and budget-exhausted paths.

Record path, HEAD/branch, existence/lock, actual checkout-local sparse-rule path/readback and materialized media roots, canonical owner/task/run/status, merge/dirty/protected/live/release pins, measured allocation or unknown, and disposition. The helper supplies observations, not deletion authority; `core.sparseCheckout=true` alone proves no sparse selection. Reuse timestamped allocation evidence rather than repeatedly measuring the same pool, and never sum mirrored/shared allocation.

Independent repositories within bounded known checkout parents have separate registries. Resolve their Git common directories read-only and deduplicate linked checkouts. Absence from the main registry does not make a repository orphaned; do not search the home directory. Unknown and paused owners remain protected. A census is not a fresh mutation check or authority to prune registrations. Employee cleanup retains each authenticated owning-device task; unavailable devices remain explicit blockers.

For Agle's original `Documents/Codex/date/task-N/source-name` review copies, generated-input sharing uses `share-registered-generated-inputs.py --independent-review-sources` with two to eight exact paths/HEADs bound to their sole registrations. Its preview and native file qualification preserve source, index and all repositories; a task-folder name or byte estimate authorizes no source/history/output deletion.

Merged-checkout maintenance must preserve configured source paths even when every
process is stopped. Read the declared/default private Pipeline configuration and
protect its repository, dependency, compiler, operator, state and artifact paths
before classification and again immediately before removal. Missing, malformed,
changed or unsafe declared configuration is unknown protection. Agle's original
native-pin checkout was incorrectly removed by a live-reference-only pass; its
exact retained branch/HEAD and clean source were restored at the original path,
without changing configuration or services. Keep the original checkout locked
until the repaired collector is installed and its configuration guard is verified.

When a merged worktree stays protected by generated Console source output, inspect
allowlist ordering. The specific `packages/desktop-app/public/remote-access/`
exception was below an earlier desktop-wide return and could never be reached.
Keep this exact generated-output exception before the compiler-generation guard;
other desktop outputs and unknown ignored content remain protected. Verify the
actual original registration and installed collector pass; source eligibility
is separate from non-force removal and measured free-space recovery.
