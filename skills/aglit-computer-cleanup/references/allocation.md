# Allocation accounting and growth diagnosis

Persist a nonsecret timestamped allocation/free-byte ledger outside Git and compare
with the previous pass. Measure only provenance-known roots with time limits: registered
worktrees and their scoped dependencies/build payloads, managed generations with current
rollback/pin evidence, shared Git object statistics, and known runtime diagnostic logs or
recording artifacts. Check OS update staging, swap and APFS snapshot metadata through
supported read-only paths. Report unavailable categories as unknown. An update listed as
available does not prove its payload has been downloaded.

Include the configured external build workspace separately from runtime deployment
metadata, compiler generations and managed bundles. Read the owning version of
`packages/desktop-app/scripts/deploy.js` and its actual launch configuration:
`AGLIT_DEPLOY_WORK_DIR` is absolute or relative to that owning `REPO_ROOT`; the default
is `path.join(os.homedir(), '.aglit-ai', 'deploy', 'aglit-ai')`. On macOS this commonly
resolves to `~/.aglit-ai/deploy/aglit-ai`. On Windows resolve the owning process's
actual home/configuration with native path semantics; do not substitute `%APPDATA%`
or invent a fallback. The resolver can fall back to the repository or desktop package
directory when its default is unwritable. Establish the selected path from existing
configuration/log evidence; an unset override alone does not prove default selection.
Never execute/import the deploy resolver as an inventory probe: it creates write-probe
directories and may initiate deployment side effects. If selection is unknown, retain
that uncertainty. Measure only exact provenance-known artifact children such as
`release`, `ios`, `.deploy-state` and `.deploy-locks`, with bounded read-only probes and
overlap annotations. Inventory does not authorize purging build state or locks. Preserve
all release pins/leases and the current canonical release owner's exclusive cleanup
scope. Re-read that owner's actual status and preserve genuine user pauses; maintenance
must not resume release tasks, manually purge artifacts or deploy.

Source-indexed runtime capture/diagnostic roots and the actual configured pnpm store
may be measured as explicit bounded scopes; never expand to all user data or caches.
Record canonical path aliases and parent/child overlap before comparing totals:
on macOS `/var` and `/private/var` are the same scope and count once; on Windows resolve
junctions and drive/path aliases through native checks. Do not add partial samples to
later complete measurements or sum overlapping categories. Even disjoint APFS scopes
can share extents, so allocated-byte totals are nonexclusive. Directory birth-time
cohorts identify recently created candidates, not an exact daily physical growth rate.
Retain actual free-byte interval measurements and writer evidence as separate proof.

When the repo helper is available, use `scripts/dev/device-allocation-ledger.py` with
an absolute `--ledger` in the owning runtime/session maintenance directory, an existing
filesystem `--probe`, owning `--device-scope` when available, and up to eight explicit
`--scope label=absolute-path` values. Resolved root/home aliases are rejected before
measurement. A changed host/volume/device scope makes comparison unknown. If the
runtime/session path has a Git ancestor, select an explicitly owned outside-Git
maintenance location and publish its exact path; do not disable the storage guard.
It bounds each allocation probe to three seconds, retains 32 samples, and marks missing
or timed-out scopes unknown. It never deletes measured content. Keep the same ledger
and labels between daily passes; do not move the baseline into Git or a new task.

If space continues to fall after worktree cleanup, identify the largest newly growing
category and trace its exact writer using bounded process/file-open or recent-log
evidence. Repair a demonstrated writer/retention lifecycle rather than repeating the
same cleanup. Inspect the installed retention collector's latest marker, run time and
output; an old failure is not evidence a repaired collector still fails. Coordinate the
active release owner. Git deletions do not remove media from historical objects: preserve
history and avoid force rewriting or speculative garbage collection.

For an explicitly authorized read-only size inventory that exceeds native `du` budgets,
`scripts/dev/macos-allocation-census.cpp` uses the owning Mac's bulk metadata API.
Compile its binary outside Git; pass an exact absolute scope, bounded seconds and report
depth. It never opens file contents or admits cleanup. Preserve partial/error rows and
`completeForScope`; overlapping parent/child rows must not be added together. APFS
`privateBytesForSingleLinkFiles` uses native `ATTR_CMNEXT_PRIVATESIZE`; missing attributes
and multiply linked files remain separately unknown. Clone IDs identify pure clones.
An observed 78 MB generated input had zero private bytes and recloning produced no net
recovery. A private-byte count still requires original ownership, native pins and cleanup
authority; deleting a complete clone group can free more than its individual private bytes.
Keep the diagnostic's stderr scope checkpoints as well as its final JSON. An observed
full-home call outlasted its native budget and the outer watchdog terminated it before
the final report. SIGTERM/SIGINT now request a partial report; a blocked native call may
still require the owning watchdog to stop it. Completed scope checkpoints remain usable;
unfinished scopes remain unknown. Clear only the caller's own Darwin background role
before spawning native accounting, preserving CPU nice, to avoid unbounded spawn delay.

Attach original evidence, verify closed PTYs/processes exited, and repeat a bounded command and disposable write/read. Keep unresolved CPU growth and unverified updates open in the original task.
