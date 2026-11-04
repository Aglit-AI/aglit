---
name: aglit-computer-cleanup
description: Perform guarded device maintenance and reclaim obsolete worktrees, application generations, build payloads and diagnostic artifacts.
---

# Computer cleanup

Keep the current device-bound task/run and original physical host. Daily and Pipeline cleanup use their existing canonical task/chat; do not add cron or replacement tasks. Explicit manual cleanup keeps its user-authorized scope. Never infer deletion authority from age, names, size or an idle process alone.

Measure actual free bytes and relevant pressure before/after. Keep a bounded outside-Git disposition ledger; recheck ownership, native use and release/service pins before mutation. Unknown or stale state stays protected. Preserve user data, credentials and active/paused work; use the supported collector and its original locks. Report removed, retained and unknown outcomes separately from logical/shared allocation. A merged fix or successful preview does not prove installed adoption or recovered capacity.

A closed build does not retire a reusable compiler cache. Preserve caches used by an ongoing task or planned build, including between iterations. When the user retires a host's build role, check actual remaining publisher, worker and development consumers, then retire its unused build caches; hypothetical future local builds are not a retention pin. If reclaimed space is being consumed again, identify the current growing writer before further deletion; do not repeatedly purge intermediates that the same task regenerates. Require positive retirement or redundant-artifact proof instead.


Pipeline and local release output belongs under ~/.aglit-ai/pipelines.
Reuse fixed target build/output folders. Log directories are for bounded diagnostics,
not cloned checkouts, app bundles, installer archives or VM/image qualification
workspaces. Normal log rotation does not retire those payloads. Include Library/Logs,
app containers, recovery roots and Projects in whole-device allocation accounting;
classify their contents rather than assuming a folder name describes its role.

Automatic Pipeline, pnpm-prune,
mobile-output and guest deploy-cache cleanup jobs have been removed at Allen's
request; do not restore them or make their retired metadata checks a release
prerequisite. For an explicitly authorized purge, stop the relevant writers,
preserve authored source, device data and the running app, remove the exact
generated paths with ordinary filesystem commands, and verify actual free bytes.
Older retention case notes are historical evidence, not instructions to recreate
the removed jobs.

## Read only the relevant procedure

| Task | Reference |
| --- | --- |
| Git registrations, existing checkouts, Watchman or configured source pins | [Worktrees](references/worktrees.md) |
| Compiler or application generations | [Generations](references/generations.md) |
| Windows deployment bundles, staging, compression or hung wrappers | [Windows cleanup](references/windows-cleanup.md) |
| Tabs, dialogs, OS updates or LaunchAgent backups | [Desktop maintenance](references/desktop-maintenance.md) |
| Task continuation, schedules or repeated failed maintenance | [Scheduling](references/scheduling.md) |
| Disk accounting, unexplained growth or free-space targets | [Allocation](references/allocation.md), [build admission](references/build-admission.md) |
| Pipeline outputs, source snapshots or failed receipts | [Output retention](references/pipeline-storage.md), [tooling lifecycle](references/tooling-lifecycle.md) |
| Dependency graphs or package stores | [Retirement](references/dependency-retention.md); [native sharing](references/dependency-sharing.md) only for that operation |
| Mac app/archive copies or factory qualification archives | [Native copying](references/native-copying.md) |
| Mobile output, upload scratch or exact legacy compiler caches | [Mobile outputs](references/mobile-outputs.md) |
| Model package instances or host memory pressure | [Model packages](references/model-packages.md) |
| Diagnostic logs or generated provider plugin caches | [Diagnostics](references/diagnostics.md) |
| Obsolete committed captures or generated input sharing | [Tracked media](references/tracked-media.md) |

Repository paths in references resolve from the owning repository; artifact-only workflows ship this entrypoint, its `references/` directory and adjacent collectors from one reviewed revision. Do not clone a repository or search a local skill catalog just to find supplied guidance. A missing required reference/helper is a packaging gap; preserve the target. Historical case measurements and targets do not replace current configuration, authorization or native checks. Load additional references only when the task crosses that boundary.

Windows publication cleanup must admit the normal publisher's complete saved
cleanup-deferred record, including its exact publication and publishedAt fields.
Keep that closed metadata bound to the original package, version, source and
owned release URL; it is retained evidence, never deletion authority. Require the
same native original queue, owner closure, complete file hashes, handles and
kernel disposition. Run the collector as the original Limited interactive user:
an elevated SSH invocation created an Administrators-owned mutex file that its
own private receipt reader correctly refused. Preserve old payloads and receipts;
recover only the exact failed inspection's own closed mutex before rerunning.
