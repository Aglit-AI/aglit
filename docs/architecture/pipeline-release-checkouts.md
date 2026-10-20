# Persistent Pipeline build folders

The runner default is documented in [Persistent Pipeline build areas](pipeline-persistent-build-areas.md). It uses the common `pipeline-build-lane.cjs` and `pipeline-build-and-run.cjs` executor for source custody, dependency reuse and persistent local compiler caches under `~/Projects/aglit-ai-release-pipeline`.

New release adapters use that executor rather than implementing package-specific checkout/cache setup. Coding continues in isolated task worktrees; release builds use ordinary regular clones. Fresh signed artifacts and receipts remain separate from mutable build areas.

The unused optional custody API has been removed. New release work uses the package-owned build command; existing original owners and retained build records remain preserved.

Existing worktrees, interrupted owners and unknown source edits stay preserved during adoption. Full local iOS compilation and measured warm release times remain unverified while the native asset-compiler prerequisite is unresolved. Cache directory presence alone is not build acceptance or a measured speedup.
