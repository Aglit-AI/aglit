# Deploy disk and Git snapshot safety

Managed deploy preflight checks generated workspace outputs and prospective npm, Gradle, and macOS pnpm/CocoaPods/Xcode caches against the nearest enclosing Git repository. The check includes absent caches so a fresh build cannot recreate an unignored cache after cleanup. Spotlight's `.metadata_never_index` marker does not exclude files from Git safety snapshots. An ignored cache can still be ingested if it was already tracked, so the check inspects both ignore rules and the current index. It never stages files, edits Git configuration, or deletes artifacts.

An unsafe output blocks the build with its exact path, Git root, and condition. The repository owner can approve an appropriate local exclusion or tracking correction. A deploy workspace can be relocated with `AGLIT_DEPLOY_WORK_DIR`; developer caches must use their own tool's cache-location setting instead. Changing tracking requires a separate decision; ignore rules alone do not remove tracked files. Deploy tooling supplies this guard from the orchestrator revision even when building an older committed-source cache.

This guard protects the named Aglit output/cache boundaries. It does not govern Codex's whole-home snapshot behavior, inspect arbitrary personal files, collect unreachable Git objects, or promise a fixed amount of free disk space. Unknown caches and historical Git objects require separate diagnosis. Active/current/rollback artifacts are not altered by this check.

When diagnosing disk pressure, inventory each deploy-state root separately and preserve other owners' caches and active or rollback artifacts. Measure actual free space before and after cleanup; hardlinked or cloned dependencies can make directory sizes overstate the space reclaimed.
