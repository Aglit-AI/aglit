# Optional sparse checkout reference

Reuse the existing checkout for ordinary tasks. This reference applies only when a separate checkout has been explicitly requested or selected for a specific isolation need. It does not require a new checkout or dependency install per task. For that optional operation, the repository helper supports:

```sh
python3 scripts/dev/create-task-worktree.py /private/tmp/aglit-my-task \
  --branch fix/my-task --base origin/master \
  --include packages/desktop-app/api/src/services/chat \
  --include packages/types/src
```

`--base` is required and resolved to a commit once. Fetch and review it before creation.
`--include` accepts literal repo-relative source/test files or directories. The versioned
`scripts/dev/task-worktree-profile.json` adds root configuration, the helper, agent guidance
and the development runbook. It excludes proof/media archives, coverage, tracked
`node_modules`, dist/cache outputs and environment files, even when a selected parent
directory contains them. A task that explicitly needs archived media can add
`--with-proof-media`; secret/dependency/generated-output exclusions remain in force.

The helper refuses an existing destination, checks disk headroom, creates with
`--no-checkout`, writes per-worktree rules, materializes the resolved commit, and verifies
excluded tracked files are absent. Before materialization, it pins `core.autocrlf=false`
and `core.eol=lf` in the new worktree configuration so Windows user defaults cannot
convert frozen source bytes. Fresh standalone release/bootstrap checkouts use the
same checkout-local settings. Existing checkouts are not rewritten or repaired; raw-byte
preflight guards still reject mismatches for their owner to resolve. It never changes
another worktree's sparse selection.
If setup fails after creation it retains that exact new checkout for inspection rather
than deleting data. The helper is optional, not a Git-wide interception hook. Do not rely on
`core.sparseCheckout=true` alone; shared config can report true without a path file.

Keep the initial checkout dependency-free. Do not copy an existing `node_modules` tree or
repoint one checkout at another's writable dependencies. Prefer dependency-free checks
when sufficient. When installation is required, select only the needed package and its
workspace dependency closure, materialize its manifests/source explicitly, and use the
package manager's supported filtered install in this checkout. Inspect the resulting
scope and disk use; a filter does not guarantee root development dependencies disappear.
Sparse Git rules do not constrain untracked installs. Only an immutable package store
may be reused; generated sources, native outputs and caches remain task-local.

For source work needing only existing external tools and local workspace imports, add
`--workspace-package packages/<selected-package>` to the same creation command (repeatable).
Explicitly include each selected package and its declared workspace dependency closure,
including their `package.json` files and needed source. The helper links declared
`workspace:*`, `workspace:^` and `workspace:~` dependencies in each package's own
`node_modules`, including transitive workspace dependencies. Missing local manifests,
unsupported workspace aliases, existing dependency entries and shared/symlinked dependency
directories fail before linking. The initial checkout remains dependency-free by default.
This option installs no external packages and never links a whole shared `node_modules`;
use a deliberate filtered install with an immutable store when external dependencies are
needed. Node/TypeScript resolve task-local workspace packages before any root dependency
fallback, so building enterprise/aglit workspaces cannot silently import another checkout's
types/root/demo workspace copies. Builds and generated outputs remain separate steps.

For example, a workspace-only preparation can use:

```sh
python3 scripts/dev/create-task-worktree.py /private/tmp/task-workspace-build \
  --branch fix/task-workspace-build --base <reviewed-commit> \
  --include packages/types --include packages/root-workspace \
  --include packages/demo-workspace --include packages/pipeline-app/workspaces/aglit \
  --include packages/pipeline-app/workspaces/enterprise \
  --workspace-package packages/pipeline-app/workspaces/aglit \
  --workspace-package packages/pipeline-app/workspaces/enterprise
```

If an older parent checkout lacks the helper, read the helper and its sibling profile
from the reviewed base with `git show` into one unique task-owned temporary directory.
Invoke that copy with an explicit `--repo`, `--base` and `--branch`. Do not reset or switch
the parent checkout or substitute a full checkout. Record the helper's actual exclusion
verification, rather than just the presence of sparse configuration.
