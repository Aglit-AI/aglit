# Deploy startup cleanup

Managed deploy commands run `deploy.js --cleanup-only` under the shared heavy-work
lease before starting the deploy child. This maintenance entrypoint acquires
the desktop deploy lock, refuses every live deploy owner even with an expired
heartbeat, runs cleanup, releases the deploy lock, and exits without building,
signing, extracting source or contacting managed devices. A failed maintenance child stops
the wrapper before compilation. Older tooling without the explicit entrypoint is
rejected rather than receiving an unknown flag that might start a release.

The desktop deploy launcher collects obsolete committed-source payloads immediately
after acquiring its deploy lock, before Git synchronization and local builds. The
collector takes each source-stage lock, preserves unknown/preparing stages and the
explicit active stage, keeps the latest reusable dependency payload, and protects
release-artifact stages. It does not delete installed apps, runtime generations,
signed release outputs, rollback bundles or user data.

The outer launcher also runs a registered-worktree census with a one-second metadata
budget and a 15-second subprocess timeout. Every registration is represented, even
when metadata inspection exceeds its budget. The latest timestamped inventory is
written to `<deploy workspace>/.deploy-state/maintenance/deploy-worktrees.json`.
Deploys now invoke the existing merged-worktree pruner on macOS under the user's
explicit authorization to use merge status instead of canonical task completion.
It refreshes `origin/master` and requires the checkout's actual HEAD to be its
ancestor; local-only merges do not qualify. Squash/rebase merges with different
commit ancestry are conservatively retained.

Default directory scope includes the launcher's parent, `/private/tmp`, and the
main checkout's parent resolved through Git's common directory. This keeps sibling
project worktrees eligible when deployment starts from an isolated temporary
checkout. Only registered worktrees are inspected. Explicit `--allowed-root`
arguments replace the defaults; all eligibility and activity guards still apply.

After cleanup, the heavy-work launcher starts the deploy child with capped workers
and lower scheduling priority. Memory headroom and kernel pressure do not reject
build admission or add a pre-start wait.

Clean, merged and inactive checkouts are eligible immediately, with at most two
removals per deploy and a 30-second inspection budget. There is no age delay. The primary and launching checkouts,
locked checkouts, unmerged commits, staged/untracked files, unknown ignored content,
desktop compiler generations and live process/cwd/open-file references are retained.
Immediately before removal the pruner rechecks registration, Git and native activity;
Git removal is non-force. Local and remote branch refs remain as recovery pointers.
Paused reusable checkouts should be protected with `git worktree lock <path>`.
This is an explicit merge-based disposal policy; it does not infer that a canonical
Aglit/Codex task is completed.

The legacy `--min-age-hours` option remains accepted for installed callers but
does not delay retirement. Fresh merge ancestry, Git content, registration and
native-reference rechecks remain mandatory immediately before removal.

Existing legacy LaunchAgents must be reinstalled from the reviewed collector when
updating it; their saved script paths are pinned to the installation checkout. The
installer supplies Homebrew and system binary directories explicitly because
launchd does not load shell profiles and HTTPS Git credentials depend on `gh`.
The original archived `prune-merged-worktrees-a2e7b0823.py` selection is admitted
only at its exact maintenance path with its original argument list and reviewed
source hash. Unknown archived helpers remain protected. Adoption preserves the
existing cadence, scopes, limits and pauses while explicitly replacing the
collector-owned ProcessType, Nice and LowPriorityIO settings.
For helper-only adoption, use an already present reviewed revision or a supported
transport of the exact reviewed helper bytes and hash manifest. Do not fetch shared
repository history merely to materialize the installer: an exact-commit fetch with
`--filter=blob:none` allocated approximately 3 GB on Mike and 5.67 GB on Miki during
October 20 adoption. Record a missing helper transport as a packaging gap. Preserve
the shared Git objects; never compensate by unlinking packs or repacking active
repositories. Include source preparation in the before/after capacity accounting.
Use standard launchd I/O scheduling with CPU nice level 15. Whole-job background
I/O throttling can starve Git and native-reference inventory until their bounded
safety deadlines expire, preserving every tree even while direct collection works.
The observed complete launchd `lsof` inventory took 13.3 seconds and exceeded its
former 10-second deadline, even with standard scheduling. Its deadline is now 20
seconds; `ps` remains bounded to three seconds and fetch to 15 seconds. Complete
native inventory and fresh removal-time rechecks remain mandatory. The 30-second
inspection budget is checked between candidate stages; it is not a whole-process
deadline. The deploy-startup caller retains its 120-second subprocess limit, while
the hourly LaunchAgent invokes the collector directly without that outer limit.
The two-tree batch size remains unchanged; the age cutoff has been removed. Fetch/native deferrals
report a known stage, error category and configured timeout without exposing process
or credential output.
Inspect the latest ledger for actual deletions or deferred reasons; a zero process
exit code alone does not establish that any space was reclaimed. Do not add a new
maintenance schedule alongside the device-bound daily task.

Pipeline candidate and release sources under `~/.aglit-ai/pipeline` are outside the
default project/tmp scope. Keep them protected until the pipeline supplies an
explicit release-retention contract: promotion still executes tooling from the
candidate source, even after a successful build. Broadening the worktree roots is
not a substitute for checking release pins.

The complete per-registration disposition ledger is written alongside the census
as `deploy-worktree-cleanup.jsonl`. Failed fetches or native inventories preserve
all candidates. Rows that exceed inspection/removal budgets are explicitly kept.
The collector's subprocess timeout is 120 seconds (including bounded non-force
Git removals); the 30-second inspection budget is not a hard total duration.
Other platforms retain the census and defer deletion until native guards exist.

Dry runs, scan-only invocations and `--skip-startup-cleanup` skip this startup step.
Committed-source children skip it to avoid repeating the inventory. Missing Python,
failed inventories and collector errors are logged and defer cleanup rather than
preventing a release. Source collection itself is synchronous and may take longer
when obsolete dependency trees are large; the census timeout does not bound deletion.

The log records elapsed time and the actual filesystem free-byte change, including
concurrent writes. No directory-size estimate is presented as reclaimed allocation.
Deleting files frees disk space; it does not release running processes' RAM or swap.
The wrapper marks a successful maintenance pass so the outer deploy does not repeat
it; committed-source children also skip it. Direct `deploy.js` invocations still run
cleanup at their existing startup point. Dry-run/scan/opt-out flags skip the wrapper
maintenance child as well as the ordinary hook. Cleanup completes before compilation starts.

The exact generated source output `packages/desktop-app/public/remote-access/`
is eligible ignored content for an otherwise clean, merged, inactive worktree.
Its allowlist must run before the broader desktop compiler-generation guard;
the old ordering made that existing exception unreachable and retained old
Console-output checkouts indefinitely. Keep desktop `dist-electron`, API runtime
output, credentials, configured sources and every native process/file pin protected.
