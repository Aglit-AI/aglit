# Many agents, one checkout: commit and reconcile policy

How hundreds of concurrent agents change this repository without losing or
silently reverting each other's work. Applies to every shared checkout (the
canonical Agle checkout and any synchronized copy). The guard and helpers are in
`scripts/dev/` and `scripts/git-hooks/`.

## The incident this prevents (2026-11-22)

An agent reconciled `dev-swarm` with `origin/master` by building a merge commit
with `commit-tree` and moving the checked-out branch with `update-ref`, leaving
"authored working files untouched". Every *other* file the merge changed also
stayed at its old content. Git showed 72 files as local edits that reverted
master, and the Dev app (which runs from the checkout) lost them: Dev desktop
streaming failed with "Signaling for an encrypted session must be sealed",
because the fix for that check existed only in the commit, not on disk. Nothing
was deleted; the branch and the files simply disagreed.

## The model

1. **Remote branches are the only shared history.** Agents publish by pushing a
   commit built on the *current remote tip*. A non-forced push is the
   compare-and-swap: if the tip moved, rebuild on the new tip and push again.
2. **An agent owns paths, not the checkout.** It edits its files in place and
   commits exactly those paths. It never stages, stashes, resets, checks out,
   cleans or "restores" a path it does not own. Before editing, inspect the target's
   uncommitted hunks. Record the other chat if ownership is known. Publish only your
   hunks; do not pass a mixed-ownership working file to the whole-file helper.
3. **The checkout's branch moves only together with its files.** Nobody runs
   `update-ref`, `reset --soft`, or `branch -f` on the checked-out branch. The
   integration owner advances it with `advance-shared-checkout.cjs`, which
   updates every file the move changes and three-way merges files that carry
   someone's uncommitted edits.
4. **Agent content wins.** Publishing selected files uses their current complete
   content, without requiring a read-time base or refusing stale writes. Checkout
   advance installs incoming versions of unedited files, cleanly merges local edits
   where possible, and keeps the local file on overlaps or concurrent saves.
   HEAD advances with those ordinary uncommitted edits; nothing waits or is parked.
   Path ownership routes follow-ups and is advisory, never an exclusive write gate.

## Commands

| Task | Command |
| --- | --- |
| Install the guards (once per clone) | `sh scripts/dev/install-git-guards.sh` |
| Write the review guide for a commit | `node scripts/dev/commit-guide.cjs --template -- <paths>` |
| Publish your owned paths | `node scripts/dev/commit-owned-paths.cjs --branch dev-swarm -F msg.txt -- <paths>` |
| Publish from any computer that has the project open | `node scripts/dev/commit-via-leader.cjs --branch dev-swarm -F msg.txt -- <paths>` |
| Bring the checkout up to a newer commit | `node scripts/dev/advance-shared-checkout.cjs <commit>` |
| Merge another branch into the checked-out one | `node scripts/dev/advance-shared-checkout.cjs --merge origin/master` |
| Preview either | add `--dry-run` |
| Resolve conflicts you prepared | add `--resolve <path>=<file>` (committed content, `-` deletes) and `--resolve-local <path>=<file>` (content to keep on disk) |
| Claim files while you resolve them | `node scripts/dev/path-lease.cjs acquire --owner <chat> --reason <why> -- <paths>`; `release <id>`; `list` |
| Merge dev-swarm through a commit into master | `node scripts/dev/merge-into-base.cjs --base master --integration dev-swarm --through <commit> [--dry-run] [--no-check]` |
| Build-check a merge or any commit against its base | `node scripts/dev/verify-merge-tree.cjs --wait --base <commit> --commit <commit>` |
| Show the configured branches and local tracking tips | `node scripts/dev/repo.cjs status` |
| Check a published integration range without pushing | `node scripts/dev/repo.cjs check <sha>` |
| Check and publish a reviewed range to the base | `node scripts/dev/repo.cjs merge <sha>` |
| Stress test whether this computer can host a swarm | `node scripts/dev/stress-dev-swarm.cjs [--agents 6] [--rounds 5]`, or **Stress test** on the project page's Checkout panel, or `p1_repo` `stress_test` |

`commit-owned-paths.cjs` publishes selected complete file content on the latest
remote tip; the last successful publisher wins. `--base` and `--lease` remain
accepted for older callers but impose no stale-base or exclusive-ownership check.
The shared index is not swapped for publication. Non-forced pushes, retrying on
remote ref movement, keep Git history linear. The short publish lock is released
before checkout advance, so updating Dev cannot block another publisher.

`advance-shared-checkout.cjs` updates the checkout's incoming baseline and HEAD
while keeping agent-written local content on overlaps. A clean merge may include
both edits; a newer save is retained. It reports no waiting paths. Existing staged
content is preserved. Its short advance lock and final ref compare-and-swap protect
Git metadata rather than granting ownership of files. Remote release guards are unchanged.

## Committing from another computer

Git runs only on the project's home computer (the leader, Agle). Other
computers open the same folder through the project share, which hides `.git`.
Work there, then commit with `commit-via-leader.cjs`: the same command and
options everywhere. On the leader it runs `commit-owned-paths.cjs`. Elsewhere it
sends the leader your paths, message, chat session and a sha256 of each file as
you see it; the leader commits only when its own copy matches, and otherwise
answers with the paths that differ. `status`, `diff`, `log` and `blame` for
named paths are answered the same way
(`node scripts/dev/commit-via-leader.cjs diff --base origin/master -- <paths>`).
Never clone the repository on a follower, and never copy `.git` or a Git
credential to one. The leader answers while
`node scripts/dev/commit-request-server.cjs` is running there.

## Required CI before merging dev-swarm

For every dev-swarm merge to master, including focused PRs and emergency fixes,
run the repository's device-owned CI on Agle against the exact proposed merge
commit and current target. Resolve both to full SHAs first.

```sh
node scripts/dev/merge-guards.cjs --base "$base" --commit "$candidate" &&
node scripts/dev/verify-merge-tree.cjs --wait --base "$base" --commit "$candidate"
```

Require both checks to pass. Record the SHAs and results in the PR. Recompute
and repeat if either side changes. A pending, skipped or failed check blocks
the merge. Bundling can succeed despite an undefined CommonJS export (TS18004).
For startup changes, also validate the actual Dev launch and authenticated CLI
readback, then confirm the installed Staging version and CLI response after rollout.

## Syncing without pausing everyone

A sync never pauses the checkout or requires agents to rebase. Advisory path
records can overlap and expire normally; neither commits nor advances consult them
to refuse a file. Prefer routing follow-ups to the chat already working in an area.
No local edit is parked. See [live Dev checkout](../development/live-dev-checkout.md)
for the removed checks and the behavior that replaces them.

`merge-into-base.cjs` merges a reviewed range (dev-swarm through a chosen
commit) into the base on the remote. It builds the merge in a temporary index,
never touches the checkout, never rewrites a published commit, and pushes
non-forced, rebuilding if the base moved.

**Build check before the push.** Dev runs dev-swarm's later commits and
everyone's uncommitted edits, so a range that works on Dev can still need
something the base never gets. Before pushing, `verify-merge-tree.cjs` checks
out the exact merge commit in a private snapshot
(`~/.aglit-ai/pipeline/merge-check/<checkout>/`), builds the shared packages,
runs each step of the `type-check` script of every package the range changes
or that depends on one, and runs `node --check` on changed scripts. A check
that already fails on the base blocks only on diagnostics the merge adds.
Agents keep working meanwhile; nothing is paused. Results are kept per Git
tree. The CLI waits for the check (`--no-check` skips it). The project page
runs it in the background and pushes when it passes, only on a computer whose
Dev runtime already builds that checkout, because the check runs the
checkout's own build scripts.

### Repository integration settings

Commit `.aglit/repo.yaml` to configure the branches and checks, for example:

```yaml
branches:
  base: master
  integration: dev-swarm
checks:
  - builtin: merge-guards
  - builtin: package-type-checks
  - name: smoke
    run: node scripts/dev/smoke.cjs
    in: root
    compare_with_base: true
    timeout_minutes: 20
```

With no branch settings, legacy `.aglit/dev-swarm.json` (`baseBranch`,
`integrationBranch`) still works. The defaults are `master` if tracked on
`origin` (otherwise the remote default) and `dev-swarm` for integration.
Omitting `checks` selects both builtins. Custom commands run in the verification
snapshot, at `root` by default or once per affected package with
`in: changed-packages`. Baseline comparison is off by default; the timeout
defaults to 20 minutes. Checks are read from the committed target base, so
the range being reviewed cannot change the checks used to admit it.

Use `p1_repo` with the registered project `path` for `status`, `sync`, `check`,
`merge`, or `rebuild_dev`. Pass the reviewed `commit_sha` to `check` or `merge`.
`check` reports the build check without pushing; `merge` uses the same project
ownership and build checks as Review. `sync` can create a missing integration
branch at the base. The local `scripts/dev/repo.cjs` wrapper exposes `status`,
`check <sha>` and `merge <sha>`; only `merge` can push, through
`merge-into-base.cjs` after verification.

### Project page actions

The project page's Review view runs the same tools on the project computer
(owner only, Git hooks disabled so synced files cannot run code there):

- **Checkout** line: branch, how far it is behind the base and origin, local
  changes, and a **Sync from <base>** preview. Sync merges
  `origin/<integration>` then `origin/<base>` and pushes the integration branch.
  It refuses if the base moved since the preview.
- **Resolve with agent** starts a chat on the project computer with the lease
  and resolve steps above and the list of conflicting paths.
- **Files that undo a recent commit**: files on disk byte-identical to the
  version before one of the last 40 first-parent commits that changed them.
- **Dev runtime**: whether Dev serves the working tree or the committed
  fallback (and which commit), the last build error with its file, and
  **Rebuild Dev** (signals the source watcher).
- **Merge into <base>** beside the review endpoint merges the integration
  branch through the selected commit with `merge-into-base.cjs`, after the
  build check above passes ("Checking the build…" until then).

## The review guide

Every commit message carries a guide after the subject's blank line:
`Guide: stable-key | Feature or fix`, an overview, and `* path` lines with
indented summaries (more chapters start with `## key | Title`). The project
Review tab builds its feature chapters from these blocks without running a
model; a commit without one lands under "Files without a guide". Reuse the key
and title on follow-up commits for the same feature. `commit-owned-paths.cjs`
and the `commit-msg` guard refuse a commit without a guide and print a filled-in
template; merges and reverts are exempt, and `--no-guide` /
`AGLIT_ALLOW_NO_GUIDE=1` exist for reconciliation commits.

Published commits are never reworded or squashed to add a missing guide: that
rewrites history other agents build on. Fix the guide on the next commit for the
feature instead.

## The guard

`scripts/git-hooks/reference-transaction` runs on every ref update. When the
checked-out branch moves, it lists the files the move changes and refuses the
move if any of them are still byte-identical to the old commit on disk, which
is exactly the stale state above. Normal `commit`, `merge`, `pull`, `rebase` and
`reset --hard` update the files first and pass, as do files carrying someone's
edits. Pushing a commit built in a temporary index never moves a local branch,
so it is unaffected.

The override `AGLIT_ALLOW_STALE_CHECKOUT=1` exists for a deliberate soft reset
and needs the checkout owner's approval.

## Rules of thumb at scale

- Keep commits path-scoped and small. Two agents editing the same file is a
  coordination problem first: give the file one owner, or merge sequentially.
- Record the base you started from when it differs from the checkout's `HEAD`
  (`--base`). A wrong base turns a merge into an overwrite.
- One integration owner advances each shared checkout; everyone else only
  pushes. Holding the advance lock across builds or waits blocks everyone.
- A file shown as modified that undoes a recent fix is a stale checkout, not
  someone's work: compare it with the previous commit (`git diff <old> -- path`)
  before committing or "restoring" it.
- Dev runs from the checkout. After a large advance, reload Dev through
  `scripts/dev/reload-private-dev-runtime.sh` and check the changed behavior.
- Git metadata synchronized between devices is not a distributed transaction.
  Install the guard in every synchronized copy and publish through the remote.

## Credential and private data checks

Install the repository guards once with `scripts/dev/install-git-guards.sh`. Preserve any local guards that already run. A normal commit checks the staged changes and commit message. A branch push checks every outgoing commit, including intermediate changes removed before the final tip. For new branches the comparison uses the destination's remote-tracking refs. A deletion sends no commits.

The shared commit, merge and staging snapshot helpers inspect candidate trees before creating commits. The Desktop project actions use the bundled scanner in the checkout worker for pushes because synced project hooks are disabled. All inspection runs locally. A missing scanner, unreadable range or oversized diff blocks the operation.

The checks flag common private keys, service tokens, literal passwords, credential URLs, sensitive files, private network identifiers, personal mailbox providers and labeled personal or payment identifiers. Findings name the category, file, line and outgoing commit when available. Move credentials to the project's managed credentials store. Remove private data from all affected unpublished commits and rotate any exposed credential. Use variable references in examples.

These heuristics do not inspect the contents of encrypted or compressed files, remote LFS objects or earlier history already present on the destination. They cannot recognize every secret. Review changes before publishing. Local hooks only protect checkouts where they run.
