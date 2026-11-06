Synced source compiler provenance

First deploy the projection-aware folder sync scanner (engine v8), preserving
local work and paused group state. The source .dev marker keeps filesystem
inventory semantics when local Git appears; metadata never enters sync.

Use admit-synced-git-projection.cjs with --source ABSOLUTE_VISIBLE_SOURCE
--git-common-dir ABSOLUTE_EXISTING_ARCHIVE --commit EXACT_EXISTING_COMMIT.
Fetch the reviewed commit into the existing archive first if necessary. Never
reset, checkout, clean, or replace working files in the synchronized directory.

The helper creates only a detached no-checkout administrative skeleton in
source .dev, initializes only its new private index, moves only its Git pointer
to the existing source and invokes normal git worktree repair. It checks original
refs, main index and all preexisting linked indexes/admin pointers remain intact.
Source bytes remain untouched, including differences from the selected baseline.
No second source checkout is populated. Keep the archive: it now provides objects
and original history for the visible source and any retained linked worktrees.

If interrupted, preserve marker and administrative state; inspect git worktree
list before repairing. Do not rerun by deleting metadata or pruning the archive.
Existing source Git metadata is rejected rather than replaced.

Run normal Host compiler admission afterward. On Mac, signed shell native-input
drift still requires the existing development package build and signing workflow
using the original provisioning profile and signing identity. Never bypass the
native-input diff guard. Windows source adoption uses the normal explicit
adopt-development-source option only after its original launch stops. Preserve
private Host state and verify original VM/account resume before old source cleanup.
