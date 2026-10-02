# Deploy disk and Git snapshot safety

Managed deploy preflight checks generated workspace outputs and existing npm, Gradle, and macOS pnpm/CocoaPods/Xcode caches against the nearest enclosing Git repository. Spotlight's `.metadata_never_index` marker does not exclude files from Git safety snapshots. An ignored cache can still be ingested if it was already tracked, so the check inspects both ignore rules and the current index. It never stages files, edits Git configuration, or deletes artifacts.

An unsafe output blocks the build with its exact path, Git root, and condition. The repository owner can approve an appropriate local exclusion or tracking correction, or select an `AGLIT_DEPLOY_WORK_DIR` outside the enclosing repository. Changing tracking requires a separate decision; ignore rules alone do not remove tracked files. Deploy tooling supplies this guard from the orchestrator revision even when building an older committed-source cache.

This guard protects the named Aglit output/cache boundaries. It does not govern Codex's whole-home snapshot behavior, inspect arbitrary personal files, collect unreachable Git objects, or promise a fixed amount of free disk space. Unknown caches and historical Git objects require separate diagnosis. Active/current/rollback artifacts are not altered by this check.

## Verified incident evidence, October 2, 2026

Captured process and open-file inventories identified a Git child of Codex, running with `/Users/admin` as its working directory and a temporary `codex-index` file, writing a 1.4 GiB temporary pack under `/Users/admin/.git/objects/pack`. A second 1.4 GiB orphaned temporary pack was present. The home repository's baseline/current index tracked zero files. Later inventory found 103,766 loose objects occupying about 6.67 GiB; their individual provenance was not established. This verifies a separate snapshot allocation path, not that releases explain the full reported drop from approximately 100 GiB free.

The older checkout's committed-source pruner detached deletion with ignored stderr and an unobserved exit status. Current upstream tooling already replaced it with synchronous, stage-lock-protected deletion; do not diagnose current deployments from the old checkout. The supported maintenance log retained one reusable payload and reclaimed none, consistent with its configured keep budget. Per-override deploy-state roots can retain independent payloads and should be inventoried separately; never delete another owner's cache or a serving/rollback payload based only on apparent size.

The release owner reclaimed completed Xcode DerivedData and reusable package caches while preserving the signed IPA, native archive, source, and runtime generations. Apparent sizes of hardlinked/cloned dependencies exceeded physically reclaimed space. Compare actual filesystem free space before/after cleanup rather than reporting directory size as reclaimed capacity.
