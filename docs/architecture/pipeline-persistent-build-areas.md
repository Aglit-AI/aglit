# Persistent Pipeline build areas

Pipeline release builds use ordinary persistent Git clones, not per-job Git worktrees. The runner owns one build area per registered target and native platform/Node version. All adapters use the same source checkout, dependency preparation, package store and cache implementation in `scripts/deploy/pipeline-build-lane.cjs`.

Default root: `~/Projects/aglit-ai-release-pipeline`. An operator can set `releasePipelineDirectory` to an absolute location. Artifact directories and legacy admitted releases continue to resolve in place; set `artifactDirectory` to `<release-root>/releases` when configuring a new installation if desired.

```text
aglit-ai-release-pipeline/
  desktop/<platform-arch-node>/
    source/                 # persistent regular clone, node_modules and package outputs
    cache/                  # Nx, Node compile cache, Gradle and ccache
    dependencies.json       # successful installation input fingerprint
  public-api/<platform-arch-node>/...
  web/site/<platform-arch-node>/...
  web/app/<platform-arch-node>/...
  mobile/ios/<platform-arch-node>/...
  mobile/android/<platform-arch-node>/...
  shared/package-store/     # content-addressed downloads reused across lockfile changes
  releases/                 # optional configured artifact root; existing locations stay intact
    jobs/<release-id>/outputs/
    candidates/<release-id>/payload/
  release-tooling/<release-id>/source/
```

Newly registered package targets default to an area named after their identifier and install their declared workspace dependency closure. Existing resource adapters map their product names to package names centrally; packages do not need separate cache plumbing. Host-app can use its own area when its release adapter is registered.

The runner acquires an exclusive build-area lock, checks out the requested commit without force-resetting tracked edits, records its commit/tree provenance, and holds the lock until compilation/publication finishes. It preserves node_modules, generated ignored files and package build outputs across source revisions. Concurrent builds of other targets use separate areas. A lock interrupted by a runner failure is preserved for child-process reconciliation rather than stolen on a timer.

A completed installation is reused when its package manifests, lockfile, package-manager configuration, install mode and platform/Node inputs match. Changed dependency inputs run one frozen install against the persistent package store, reusing unchanged downloads. Compiler caches retain their normal input hashing; keeping a directory does not authorize reusing stale outputs. Nx retains its local cache even if the optional durable cache service is unavailable. No cache age or source revision alone expires these areas. They are outside per-job artifact retention; capacity management must target verified inactive entries explicitly.

Signed archives and receipts remain per-release and are never reused as mutable build outputs. Artifact-only activation can materialize a separate regular clone of the original release tooling when needed; it does not compile in that directory. Existing worktrees and old caches are preserved during migration. Remove them only after the new runner has completed real builds and their ownership/release dependencies are verified.

The desktop native and Worker paths consume the runner's exact-source provenance directly, avoiding their old nested committed-source build checkout. Android skips Gradle clean so retained incremental outputs/build caches are useful. New iOS builds use the local compiler introduced on master; retained cloud artifacts keep their existing recovery path. Full native iOS builds, toolchain compatibility, and actual before/after build/publication timing still need live Pipeline measurement.

Source checks and bounded local dependency diagnostics are not production deployment proof. Adopt this implementation through the existing authorized Pipeline runner/control release path, then measure cold, unchanged-source, changed-code and changed-lockfile jobs before reporting end-to-end speedups.

## Installer delivery and adoption

Desktop delivery uses the existing signed native installer/archive path. New supervisors do not poll or pull a GitHub runtime repository, accept `runtimeGitRelease`, or enroll a GitHub update feed. Pipeline rejects new code-only builds and activation of historical runtime candidates. Existing generation archives and recovery verification remain compatible; retiring the Git transport must not discard a serving or rollback installation. Existing deployed supervisors change only when their native update is installed. The private release repository remains private.

Older running resource listeners can invoke the selected revision's adapter without an out-of-band runner restart. That adapter reauthorizes its existing Pipeline job and enters the same persistent clone and common dependency executor before compiling. It never waits for a lane while holding the legacy heavy lease, and keeps per-job provenance and publication authorization. The old listener may still create a small control worktree; dependencies and compiler outputs live in the persistent build area. This compatibility path is source-validated until a real Pipeline job completes it.

## Compiler output reuse

The standard desktop archive adapter selects `package:pipeline`, which invokes `build:pipeline` rather than the generic package prebuild that deletes dist. Dependency projects and desktop UI/API/Electron/runtime targets run through Nx with explicit output sets and build-mode/toolchain fingerprints. API shared-worker bundles and MCP/schema outputs are included in restoration. The current source build-info is stamped after cached output restoration. Signing, notarization and sealed per-job archives remain fresh release operations; compiler reuse does not imply reusing a signature for modified files.

The local iOS compiler keeps its build intermediates across jobs instead of requiring a new directory. Android retains its Gradle outputs/build cache and skips clean. These are native compiler incremental caches, separate from pnpm installation reuse. Real mobile/native measurements remain necessary, including cache hits and affected rebuilds after a small source change.

A task-owned `.gitignore` boundary inside the private release root protects its cache descendants from enclosing home-directory Git snapshots. It does not rewrite an operator's existing ignore files or Git configuration. Existing custom boundaries must already exclude the named build/cache paths; otherwise admission fails.

Registered runner tooling now closes its own exact use on successful normal process exit, including standalone listener preparation. Explicit completion is idempotent; signals, failed exits and unknown historical owners remain protected.

For an original failed host build with a completed registered lifecycle, the automatic-retention entry point supports `--plan-tooling-use --owner-observation <absolute-private-json>` followed by `--recover-tooling-use` with the same argument. Use the existing authenticated failed-build observation schema, including the original failed update time; observations must be at most fifteen minutes old and must not be re-dated. The canonical heavy lease, shared package-store custody, idle lanes, original finished build receipt, exact dead PID, and source-scoped native process/open-file checks are required. The saved plan binds the original pin, source owner, lifecycle and manifest hashes. Apply moves one exact pin into a durable audited sibling and retains every source, job and lifecycle byte. This does not authorize source disposal: the existing tooling collector independently preserves current/previous snapshots, selectors, Git administration, unknown content and native references. Resource publication uncertainty does not qualify.

Explicit capacity recovery may invoke automatic retention with `--retire-tooling --source-sha <40-character-SHA>` for one or two exact registered snapshots. This skips package-store pruning and scopes native process/open-file inspection to each selected snapshot. It retains every existing ownership, lifecycle, current/previous, selector, Git-reference, linked-worktree and dirty-source protection. The original machine-heavy lease, shared store custody and idle-lane checks remain mandatory. A private `tooling-retirement` ledger records progress before each removal and the actual filesystem free-byte delta, including partial failures.
