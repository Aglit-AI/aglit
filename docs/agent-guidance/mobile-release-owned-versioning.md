# Mobile versions belong to release builds

Ordinary `pnpm run build:ios`, `build:android` and `build` compile the authored marketing version and native build identity. They do not inspect store version baselines, reserve new version numbers, write marketing allocations or replace a selected release package receipt. Existing local signing, dependency preparation, native child supervision and capacity admission still apply. Their output is a local build, not a newly selected deployment artifact. Dev/start commands are unchanged.

An exact `AGLIT_PACKAGE_CD_SOURCE_COMMIT` matching the clean checkout selects the existing Package CD release-build path. It retains the immutable source/platform marketing allocation, Apple baseline checks, fresh provider-checked native numbers, original output custody, artifact hashes and selected release receipt. The allocator and explicit fresh-number native flags reject an unadmitted source. Deployment continues to consume the exact saved release artifact and never allocates or changes its version.

Direct low-level `deploy-ios.js --build-only` and `deploy-android.js --build-only` also default to no version bump and no Git commit/tag/push. Ordinary Android builds use the authored Gradle identity rather than inherited release-number overrides. Build-only output is checked against the selected native identity. Existing upload/submission commands and their checkpoints are unchanged.

Release allocations remain private local evidence in `.deploy-state/mobile-versions/<source>/<platform>.json`; native reservations remain in the original release-artifact roots. This change adds no version-bump commits, tags, pushes, CI workflows or commit-trigger loops, and preserves existing saved release artifacts and allocations.
