# Persistent Pipeline build folders

Coding remains in isolated task worktrees. Release builders can use
`scripts/deploy/pipeline-release-checkout.cjs` to retain their build checkout
between jobs. Its default root is `~/Projects/aglit-ai-release-pipeline`:

| Pipeline component | Folder |
| --- | --- |
| testflight | mobile/ios |
| google-play | mobile/android |
| public-worker | public-api |
| web-app | web |
| website | website |
| desktop-macos | desktop/macos |
| desktop-windows | desktop/windows |

This is a shared adoption boundary, not proof that every runner has switched.
It changes the working directory of existing build commands, not their signing,
publication or runtime activation contracts. The desktop build optimization can
use the same helper without adopting an iOS build command.

After fresh job authorization and existing resource admission, prepare the
selected source with the runner's reviewed sparse input closure:

```js
const { prepareReleaseCheckout } = require('./pipeline-release-checkout.cjs');
const checkout = prepareReleaseCheckout({
  component: 'desktop-macos',
  sourceRoot: frozenControlCheckout,
  source: selectedCommit,
  cacheRoot: existingPipelineCacheRoot,
  includes: reviewedDesktopBuildInputs,
  generatedPaths: reviewedGeneratedMetadataPaths,
});
try {
  if (checkout.needsInstall) {
    runExistingFrozenDependencyInstall(checkout.root);
    checkout.installed();
  }
  runExistingBuildCommands(checkout.root, freshJobOutput);
  admitFreshArtifact(freshJobOutput, selectedCommit);
} finally {
  checkout.checkpoint();
}
```

The helper takes an atomic exclusive component lock before moving Git source.
Interrupted owners are preserved for explicit reconciliation, never reclaimed
from PID guesses. Distinct components have distinct locks; desktop runtime CPU
admission stays independent of the signing/notarization heavy lease. Callers
retain those existing resource limits and fresh authorization checks.

Existing checkouts must be private, standalone repositories with the original
origin and matching custody metadata. Unknown, authored or staged changes fail
closed. Only exact previously checkpointed generated metadata from the caller's
reviewed allowlist can be restored before switching commits. The sparse profile
excludes environments, proof/media and generated outputs before materialization.
Dependency reuse requires unchanged manifests, lockfile, Node and platform.
Callers must also validate native toolchain compatibility before reusing native
intermediates. Do not run clean commands during a warm measurement or describe
compiler object reuse as complete DerivedData reuse.

Retain compatible compiler caches through `pipeline-build-cache.cjs` and existing
Nx/build-cache settings. Fresh archives, provenance receipts and signed artifacts
remain in the immutable per-job artifact namespace. Never serve a live runtime
from this moving checkout, copy private configuration into it, change a retained
artifact or reuse a failed/uncertain upload namespace. Hold checkout custody until
all source-dependent work has finished. The helper grants no release permission.

Measure dependency, compilation, signing and upload separately. Cache presence
alone does not establish hits or a speedup. Full-app local iOS compilation and
warm timings remain unverified while the Xcode asset compiler prerequisite is
unresolved; simulator installation remains prohibited.
