# Persistent Pipeline build folders

The runner default is documented in [Persistent Pipeline build areas](pipeline-persistent-build-areas.md). It uses the common `pipeline-build-lane.cjs` and `pipeline-build-and-run.cjs` executor for source custody, dependency reuse and persistent local compiler caches under `~/Projects/aglit-ai-release-pipeline`.

New release adapters use that executor rather than implementing package-specific checkout/cache setup. Coding continues in isolated task worktrees; release builds use ordinary regular clones. Fresh signed artifacts and receipts remain separate from mutable build areas.

`pipeline-release-checkout.cjs` is the earlier optional custody API. No current release adapter calls it. It is retained for compatibility, including its reviewed generated-metadata checkpoint behavior; it is not a second runner default. Do not introduce new package-specific callers or run it against a directory already owned by the common executor.

Existing worktrees, interrupted owners and unknown source edits stay preserved during adoption. Full local iOS compilation and measured warm release times remain unverified while the native asset-compiler prerequisite is unresolved. Cache directory presence alone is not build acceptance or a measured speedup.
