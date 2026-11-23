# Disposable build storage budgets

Allen requested permanent disk-growth prevention on November 6, 2026. This explicitly authorized service supersedes the former no-automatic-cleanup preference for the bounded generated folders below; it does not restore old Pipeline, worktree, mobile-output, or pnpm-pruning jobs.

`scripts/dev/disposable-build-storage-budget.py` installs a normal-user macOS LaunchAgent every 15 minutes. It preserves a reserve of 20% of the volume, capped at 50 GiB, and targets at most 40 GiB of idle eligible build data. These are cleanup targets, not filesystem quotas: active or unknown data is retained and unresolved pressure is recorded.

Only declared build caches, terminal job outputs, old generated release folders and Xcode products are candidates. The newest two release outputs per folder, files modified within two hours, active processes/open files/service references, source, credentials, VM disks, and unknown ownership are protected. Each pass has a bounded scan, at most six removal attempts, and one bounded replacement status record. Existing signed-publication candidates and receipts stay under their original publisher's retention policy.

Keep task-specific disposable output under the existing generated build root and reuse its fixed target/cache folders. Retire owned temporary expanded apps and installer copies after their native writers close; do not create per-commit compiler/dependency trees or put credentials, browser profiles, provider histories, or authored source under disposable output folders. Source authoring remains in Agle's canonical checkout.

Run `python3 scripts/dev/disposable-build-storage-budget.py` for a native guarded preview; `--apply` performs cleanup and records actual free-byte changes. `--install` installs or updates the same user-owned service and immediately verifies its launchd registration. Status is overwritten at `~/Library/Application Support/Aglit Storage Budget/status.json`; the launcher's stdout/stderr do not accumulate log files.

Windows uses the compiled native helper `scripts/dev/disposable-build-storage-budget.cs`. It uses Windows process command lines, enabled scheduled-task actions, Restart Manager open-file inspection, profile/volume boundaries, ownership and reparse-point checks. A native held-file qualification and guarded preview passed on the controller, Joe and Iris on November 6, 2026. Windows tasks run every 15 minutes as the original interactive user with LeastPrivilege and no saved password; no persistent PowerShell policy change is required.

Compile in a staging directory using the existing .NET Framework 4 C# compiler, referencing `System.Management.dll`, `System.Web.Extensions.dll`, and `Microsoft.CSharp.dll`. The executable defaults to preview; `--apply` reclaims eligible idle output and `--install` registers the same user-scoped task. The task name includes the original user SID. Runtime and the bounded replacement `status.json` live in `%LOCALAPPDATA%\Aglit Storage Budget`. The Windows helper scans declared Pipeline cache/release/Rust target folders and visualization day folders older than seven days, retaining the newest two releases per output family. Native-reference and recent-write guards still apply. Long paths, ownership uncertainty and incomplete native inspection retain data rather than authorizing removal.

The read-only `--inventory` command measures only the declared maintenance roots, stops after 70 seconds or 500,000 entries, and marks incomplete measurements. It never removes VM images or recovery backups. Manual VM/media retirement requires its own verified inactivity checks and explicit handling of unique recovery data.


Package-manager stores and installed dependency graphs are excluded from filesystem pruning. A live package/compiler writer defers removal; native open-file checks still run for every selected candidate. SwiftPM checkouts inside Xcode DerivedData are generated compiler inputs, not authored worktrees.

Android Rust target directories and Gradle intermediates are included only under declared generated Pipeline namespaces. Any native reference to their containing generated project protects the project, including pauses between compiler child processes. Active builds can still grow; this service does not cancel another task or impose a filesystem quota.

## Bounded retention for terminal Pipeline outputs (policy version 2, 2026-11-22)

Allen asked on November 22, 2026 to stop the recurring disk leaks on build devices
"for good". The Mac collector (`VERSION = 2`) now also collects **terminal Pipeline
outputs by count**, independent of disk pressure:

| Family | Path (under `~`) | Keep | Removed | Kept for audit |
| --- | --- | --- | --- | --- |
| `ios-run-archive` | `.aglit-ai/pipelines/mobile-staging-ios/pipeline-*/*.xcarchive` | newest 2 | the archive | run dir, `native-inputs.json`, `staging.env`, signing keychain dir |
| `ios-run-export` | `.aglit-ai/pipelines/mobile-staging-ios/pipeline-*/export*` | newest 2 | the export | as above |
| `ios-superseded-output` | `.aglit-ai/pipelines/mobile-staging-ios-retained/*/output` | newest 2 | `output/` | `retention.json`, `preparation.json` |
| `ios-superseded-native-cohort` | `.aglit-ai/pipelines/mobile-native-ios/cohorts/<fp>` | newest completed + every incomplete | older completed cohort | `retired-evidence/` |

Why this is safe: uploaded builds stay in TestFlight, and `uploadSymbols` sends dSYMs
to App Store Connect, so local archives beyond the two newest are regenerable from
source. The newest completed native cohort is the warm cache and component source for
the next build. Incomplete cohorts stay under `release-native-inputs.py`'s own closure
proof. A cohort is first renamed to `mobile-native-ios/.retiring-cohort-<fp>` and then
deleted, so the producer never reads a half-deleted cohort that still has
`manifest.json`. An interrupted deletion finishes on the next pass. A cohort with a
consumer pin whose PID is alive, or with an unknown pin, is kept.

All previous guards still apply to these families:
- the two-hour quiet window and owner/same-volume checks;
- no removal while any process argv, open file or LaunchAgent references the
  candidate or its top-level Pipeline folder (for example `mobile-staging-ios`);
- secrets (`.ssh`, keychains, signing, `auth.json`, `credentials.json`) are never
  removed.

The global "a compiler/package writer is running" deferral now applies only to generic
caches. Terminal outputs rely on the exact path/scope check, so a capacity wait raised
inside a `pnpm` script can still reclaim them.

A pass removes at most 12 items, and at most 32 with `--pressure`. Retention items go
first, oldest first. Generic caches are collected only below the reserve or over the
pool cap, as before. `--version` prints the policy version.

**Before a capacity wait.** When a Pipeline command step is refused for disk
(`capacityReason: low-space`), `packages/pipeline-app/src/device-storage-reclaim.cjs`
runs the installed collector once with `--pressure`, from `device-pipeline-command.cjs`,
before the step records its wait. The result goes into the step's execution log as
`device-storage-reclaim-v1`. Re-admission then sees the freed space instead of an
unchanged disk.

If the build source has a higher `VERSION` than the installed copy, it runs `--install`
first. This way devices adopt policy changes with the Staging app, not only by manual
install. Set `AGLIT_STORAGE_RECLAIM=0` to disable this hook. It is Mac-only; the Windows
helper is unchanged.

**Not collected (still explicit decisions):**
- `cache/ios-native-compiler` and `cache/mobile-preparations` (producer-owned warm caches);
- `recovery/*` backups;
- reusable `external-*/branches/*/builds` sources;
- `slot-*` iOS build slots;
- Computer Use `runtimes/` (software retention owns them);
- Desktop `artifacts/native-packages/github-build-*` (`package-output-retention.cjs` owns them);
- simulators and their data (never stopped or deleted).
