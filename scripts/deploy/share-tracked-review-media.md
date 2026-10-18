# Share preserved review screenshots

Old independent review repositories can retain gigabytes of identical committed
screenshots. A commit absent from the main repository does not establish that
its original repository has lost those objects. Preserve both repositories and
all files; `share-tracked-review-media.py` shares only their verified identical
media bytes using APFS copy-on-write clones.

This is an explicit macOS maintenance operation, not an automatic collector.
It supports exact original independent Git roots below
`~/Documents/Codex/<date>/task-<number>/`. Select a donor and target with their
expected full HEADs, plus a private outside-Git ledger:

```
python3 scripts/deploy/share-tracked-review-media.py \
  --donor <absolute-review-root> --donor-head <40-character-commit> \
  --target <absolute-review-root> --target-head <40-character-commit> \
  --ledger <absolute-owned-outside-Git-path> --max-files 128
```

Preview is the default. After reviewing its ledger, use `--apply`, first with
`--max-files 1`. Subsequent bounded calls can reuse the same ledger; successful
entries whose exact resulting file identities remain unchanged are skipped.
The maximum is 6,000 files and ten minutes per invocation. Do not add a scheduler.

Only supported image/video files beneath `docs/remote-access/screenshots/` qualify.
Each path must have identical HEAD and stage-zero index blobs in both original
repositories, locally available recovery objects, and matching unfiltered native
file hashes. Repositories with other registered worktrees are protected. Native
process/cwd/open-file references, ACLs, links, flags, changed indexes, changed
HEADs, modified media, ownership or attribute differences defer sharing. Complete
native inventories repeat every 128 files; process admission and file/index stamps
are checked again before each atomic replacement. The scoped open-file query uses
existing noninteractive sudo access to include other native UIDs; missing access
defers sharing and never changes permissions.

Every clone is verified before replacement and again afterward. Modes, UID/GID,
modification time and extended attributes are preserved. Original Git objects,
refs, index, sparse configuration, source paths and every authored file remain.
An interruption may leave its own UUID-named temporary clone; preserve its intent
and original sources for inspection. There is no deletion, full-copy or hard-link
fallback. These operations do not authorize checkout retirement or adoption of
unknown lifecycle records.

Retain actual before/after free bytes separately from nominal media sizes and
directory accounting: other writers and APFS sharing affect the observed recovery.

The byte verifier streams the exact Git SHA-1 blob header and unfiltered file
bytes in-process, rechecking original native file identity after hashing. This
removes four Git subprocesses per image while retaining HEAD/index blob checks,
native process/reference admission and complete before/after clone verification.
Qualify it against native `git hash-object --no-filters` on actual selected files.
The owned maintenance child retains nice>=15 and clears only its Darwin
background role before native inspection; no other process priority is changed.
