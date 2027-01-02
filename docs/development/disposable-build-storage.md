# Disposable build storage budgets

Allen requested permanent disk-growth prevention on November 6, 2026. This explicitly authorized service supersedes the former no-automatic-cleanup preference for the bounded generated folders below; it does not restore old Pipeline, worktree, mobile-output, or pnpm-pruning jobs.

`scripts/dev/disposable-build-storage-budget.py` installs a normal-user macOS LaunchAgent every 15 minutes. It preserves a reserve of 20% of the volume, capped at 50 GiB, and targets at most 40 GiB of idle eligible build data. These are cleanup targets, not filesystem quotas: active or unknown data is retained and unresolved pressure is recorded.

Only declared build caches, terminal job outputs, old generated release folders and Xcode products are candidates. The newest two release outputs per folder, files modified within two hours, active processes/open files/service references, source, credentials, VM disks, and unknown ownership are protected. Each pass has a bounded scan, at most six removal attempts, and one bounded replacement status record. Existing signed-publication candidates and receipts stay under their original publisher's retention policy.

Keep task-specific disposable output under the existing generated build root and reuse its fixed target/cache folders. Retire owned temporary expanded apps and installer copies after their native writers close; do not create per-commit compiler/dependency trees or put credentials, browser profiles, provider histories, or authored source under disposable output folders. Source authoring remains in Agle's canonical checkout.

Run `python3 scripts/dev/disposable-build-storage-budget.py` for a native guarded preview; `--apply` performs cleanup and records actual free-byte changes. `--install` installs or updates the same user-owned service and immediately verifies its launchd registration. Status is overwritten at `~/Library/Application Support/Aglit Storage Budget/status.json`; the launcher's stdout/stderr do not accumulate log files.

Windows uses the compiled native helper `scripts/dev/disposable-build-storage-budget.cs`. It uses Windows process command lines, enabled scheduled-task actions, Restart Manager open-file inspection, profile/volume boundaries, ownership and reparse-point checks. A native held-file qualification and guarded preview passed on the controller, Joe and Iris on November 6, 2026. Windows runs the task every 15 minutes as the original user with LeastPrivilege. Task Scheduler uses an S4U logon to run in a background session without saving a password or opening a console on the user's desktop.

Compile in a staging directory using the existing .NET Framework 4 C# compiler, referencing `System.Management.dll`, `System.Web.Extensions.dll`, and `Microsoft.CSharp.dll`. The executable defaults to preview; `--apply` reclaims eligible idle output and `--install` registers the same user-scoped task. The task name includes the original user SID. Runtime and the bounded replacement `status.json` live in `%LOCALAPPDATA%\Aglit Storage Budget`. The Windows helper scans declared Pipeline cache/release/Rust target folders and visualization day folders older than seven days, retaining the newest two releases per output family. Native-reference and recent-write guards still apply. Long paths, ownership uncertainty and incomplete native inspection retain data rather than authorizing removal.

The read-only `--inventory` command measures only the declared maintenance roots, stops after 70 seconds or 500,000 entries, and marks incomplete measurements. It never removes VM images or recovery backups. Manual VM/media retirement requires its own verified inactivity checks and explicit handling of unique recovery data.


Package-manager stores and installed dependency graphs are excluded from filesystem pruning. A live package/compiler writer defers removal; native open-file checks still run for every selected candidate. SwiftPM checkouts inside Xcode DerivedData are generated compiler inputs, not authored worktrees.

Android Rust target directories and Gradle intermediates are included only under declared generated Pipeline namespaces. Any native reference to their containing generated project protects the project, including pauses between compiler child processes. Active builds can still grow; this service does not cancel another task or impose a filesystem quota.

## Bounded retention for terminal Pipeline outputs (policy version 4, 2026-11-22)

Allen asked on November 22, 2026 to stop the recurring disk leaks on build devices
"for good". The Mac collector (`VERSION = 4`) now also collects **terminal Pipeline
outputs by count**, independent of disk pressure:

| Family | Path (under `~`) | Keep | Removed | Kept for audit |
| --- | --- | --- | --- | --- |
| `ios-run-archive` | `.aglit-ai/pipelines/mobile-staging-ios/pipeline-*/*.xcarchive` | newest 2 | the archive | run dir, `native-inputs.json`, `staging.env`, signing keychain dir |
| `ios-run-export` | `.aglit-ai/pipelines/mobile-staging-ios/pipeline-*/export*` | newest 2 | the export | as above |
| `ios-superseded-output` | `.aglit-ai/pipelines/mobile-staging-ios-retained/*/output` | newest 2 | `output/` | `retention.json`, `preparation.json` |

Why this is safe: uploaded builds stay in TestFlight, and `uploadSymbols` sends dSYMs
to App Store Connect, so local archives beyond the two newest are regenerable from
source. `~/.aglit-ai/pipelines/mobile-native-ios` is excluded entirely. Its cohorts are
retired only by `scripts/mobile/release-native-inputs.py` under `build.lock`. That lock
is a non-blocking flock, so an outside collector holding it would fail a real build.
The producer keeps the current cohort plus one older completed cohort, so that folder
peaks at roughly two cohorts (about 20 GB on Brian).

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

On Mac, if the build source has a higher `VERSION` than the installed copy, the hook
runs `--install` first. On Windows, it calls the already installed per-user helper with
`--apply`. It does not install or elevate the helper, alter ACLs, or change candidate
selection. If the helper is absent or cannot collect, the normal wait still applies.
Set `AGLIT_STORAGE_RECLAIM=0` to disable the hook on either platform.

**Not collected (still explicit decisions):**
- `cache/ios-native-compiler` and `cache/mobile-preparations` (producer-owned warm caches);
- `mobile-native-ios/` native cohorts (`release-native-inputs.py` owns them under `build.lock`);
- `recovery/*` backups;
- reusable `external-*/branches/*/builds` sources;
- `slot-*` iOS build slots;
- Computer Use `runtimes/` (software retention owns them);
- simulators and their data (never stopped or deleted).

## Delete after upload (Allen, 2026-11-22)

Allen's decision: "You can delete and try to automate deletion. After upload, they
should be deleted." The rule is built into the upload step itself through
`scripts/deploy/delete-uploaded-artifacts.cjs`:

- Once the store confirms the upload, and no later step of the same run reads the
  local file, the step deletes its own payload: xcarchive, ipa, apk/aab, installer.
- It writes `uploaded-artifacts-deleted.json` next to the run's receipts. The receipt
  records the upload identity (store, app, version, build, sha256) and the bytes freed.
- Rollback uses the store's copy.
- A failed deletion is logged and never fails the step. The count-based retention
  above stays as the backstop.

| Lane | Deleted when | Payload |
| --- | --- | --- |
| Staging iOS (`mobile-staging-pipeline.cjs testflight`) | the journal reaches `internal-testflight-completed` | `*.xcarchive`, `export/`, the signed ipa |
| Staging iOS backstop (storage collector v5) | archive: `pipeline-upload.json` reaches `upload-command-succeeded` or later; export/ipa: `internal-testflight-completed` | as above; an uncertain upload (`upload-starting`, `upload-failed-or-uncertain`) always keeps its ipa |
| Production iOS / Android (`package-commands.cjs`) | not needed: one fixed `release-artifacts/<platform>/current` slot, replaced by every build | kept until the later production-review step uploads it |
| Staging Android | never: the APK *is* the authorized-sideload distribution | — |
| Desktop / CLI / Host | Staging publication writes `uploaded-artifacts-deleted.json`; otherwise the `native-package-payload` family below | `artifacts/` installers and the expanded App |

A re-run of a Staging iOS step whose payload was deleted after upload reports that it
is already distributed, instead of looking for the ipa again.

## Mac package payloads (policy version 11, 2026-12-17)

`native-package-payload` covers `~/.aglit-ai/pipelines/artifacts/native-packages/github-build-*/artifacts`
and the same path under `~/.aglit-ai/purgeable-artifacts`. Each Desktop build writes
about 2.7 GB there.

- The newest **two complete** packages stay. Complete means the owning operation
  (`allocation-owner.json` → capsule `operation.json`) is `built` and the folder still
  holds a `.zip` or `.dmg`. Partial and `build-attention` payloads do not count toward
  the two. Payloads without an owner record fall back to newest-by-mtime.
- A payload whose operation is still running (any other state) is kept.
- Older payloads go after three quiet days. Under pressure (a capacity wait's
  `--pressure` pass, or below 15 GB free) they go after the normal two-hour quiet window.
- The open-file/argv check covers only that package's `github-build-<id>` folder, so a
  build or upload of the current package does not hold the superseded ones.
- Receipts, logs, `builder-debug.yml` and block maps stay beside `payload-retired.json`.

Why: on 2026-12-17 Brian held four complete packages, all built within three days. The
v10 rule (newest three, plus anything under three days) kept every one, so all 190
capacity-wait passes removed nothing and every Mac Desktop/CLI step waited over an hour.
`package-output-retention.cjs` (the allocation-aware collector) is not wired to any
build since 9876ad2954 (2026-11-08); this family is the live retention for these payloads.

## Cache size caps and near-floor cleanup (policy version 4–5)

Regenerable caches have size caps with oldest-first (LRU) eviction:

| Cache | Cap |
| --- | --- |
| `~/.npm/_cacache` | 3 GiB |
| `~/Library/Caches/pnpm/v11/metadata*` | 1 GiB |
| Xcode `DerivedData/*` | 10 GiB |
| `~/.gradle/caches/build-cache-*` | 2 GiB |

- Each cap waits only for its own writer (npm, pnpm, xcodebuild or a Gradle daemon),
  not for every package manager on the Mac.
- Entries written in the last two hours are kept.
- Excluded: the pnpm store, Gradle `modules-2`, `cache/ios-native-compiler` and
  native cohorts.

When free space drops below 15 GB (the 12 GB build floor plus margin), the scheduled
15-minute pass switches to the pressure removal budget. It no longer waits for a
Pipeline capacity wait to trigger cleanup.

## Interrupted iOS builds on Macs

Version 12 runs the iOS producer’s cleanup before the next build needs space.
Below 25 GB free it considers one incomplete native build per pass after two
quiet hours. It requires the producer lock, owner record, closed process groups
and no consumer, source pin, service reference or open file. Completed builds
stay under the producer’s retention policy. The scheduled collector also
recognizes idle Metro transform caches under development builds.

Installation pins the reviewed scripts/mobile/release-native-inputs.py by SHA-256.
When changing that helper, review its cleanup functions and update IOS_HELPER_SHA
and the collector version together. A missing or mismatched helper defers iOS
cleanup. Inspect iosDeferred and results in the storage budget status file.
