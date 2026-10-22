# Publication staging custody

Host and Desktop `github-package-release.cjs` preserve their selected build output.
Before allocating another publication staging directory, an existing platform
release is independently inspected against that selected output and the normal
public asset digest contract. A matching release returns without staging.

Fresh staging reserves a private original operation under
`~/.aglit-ai/release-artifacts/.package-publication-staging/<UUID>` before creating
`release/github-stage-<UUID>/artifacts`. This is a new producer boundary; legacy
`github-build-*` output is never adopted. The original build, current/rollback
selectors, installed applications and public release outcomes are not retired.

Numeric release timings use `release/github-build-<UUID>/timings.jsonl` when the
selected build belongs to this checkout, or the new owned
`release/github-stage-<UUID>/timings.jsonl` when publishing another producer's
artifacts. Both exact namespaces retain the canonical private-directory,
regular-file, single-link and size checks. This telemetry admission does not
replace privacy, native custody or publication verification.

Both native platforms use a single exclusive admission lock. Default capacity is
eight pending operations and a 16 GiB aggregate reservation budget, with at most 4096 durable
capsules, and actual filesystem free space of 10,000,000,000 bytes plus the exact
input assets and a 64 KiB metadata allowance. A reservation counts full logical
bytes even when native filesystem blocks are shared. These limits retain the
existing three-asset contract and 2 GiB per-asset ceiling. Unknown records, an
abandoned admission lock or exhausted capacity stop allocation for original-owner
inspection; no record is pruned and no stale lock is guessed away.

Windows additionally supports one explicit native-owner capacity policy at the
fixed source-root path `.deploy-state/windows-publication-stage-budget.json`.
Without it, the eight-operation and 16 GiB defaults remain unchanged. A private
policy conforming to `windows-publication-stage-budget.schema.json` can select
only ten, twelve or fourteen pending operations and 24 GiB (25,769,803,776 bytes), bound to that exact
source root and Windows. Unknown fields, duplicates, invalid limits, nonprivate
files or parents, changed policy bytes and newly present policies fail closed.
The publisher holds and rechecks the policy during reservation and records its
digest and effective limits in each new opted-in capsule's `stageBudget` field;
the helper and schema join its immutable Windows tooling roster.

The twelve- and fourteen-operation options each require their own explicit owner
capacity decision. Existing ten- and twelve-operation policies retain their count;
adopting this source does not create or update a policy. All three choices retain
the same 24 GiB byte budget.

This is a separately approved capacity decision, not automatic activation or a
publication approval. No policy is created by the producer. All retained
capsules and every reserved byte remain charged. The exclusive admission lock,
10,000,000,000-byte free-space reserve plus new reservation, per-asset and native
child bounds, source/native custody, inspection, publication and QA gates stay
unchanged. There is no environment or CLI budget override and no deletion or
count exemption in this policy.

The accounting census has a 30-second deadline. On Windows it uses fresh native
directory and held private-file proofs in batches of at most 256 exact paths,
rather than starting the native custody compiler for each capsule and receipt.
Every capsule, receipt and cleaned-completion hash remains admitted; the census
also rechecks its complete names and original directory/file identities before
returning. Batching changes neither reservations nor retention, and provides no
deadline or capacity override. Old attention records remain pending.

On macOS each asset uses Darwin `copyfile(COPYFILE_CLONE_FORCE)` with no full-copy
fallback. Original and destination identities, owner, metadata and full hashes
must agree; the clone has a separate inode. Different volumes or an unsupported
filesystem stop before upload. Every native command receiving staging paths runs
in its own native process group, with exit status and observed group absence
recorded. An incomplete terminal record protects its payload without changing a
successful public release outcome.

Only the original waiting publisher can retire its new staging payload after the
existing public publication verifier succeeds. Private custody binds source,
tooling bytes, hardware, volume UUID, original output directory and every asset.
Fresh complete native process-group, argv, cwd, open-file and mapped-file inventories
must show no other staging references. The original owner remains present, while
every recorded child and isolated group is absent. Full held-file hashes and native
identities are checked, then native reference guards are repeated after hashing
immediately before each exact unlink and final empty-directory removal. A durable
private intent precedes deletion and a per-file fsynced journal and completion
receipt follow it. Completion records actual filesystem free bytes before/after
and the observed delta; logical unlinked bytes do not claim unique APFS recovery.
Small timings and custody records remain.

`ownedNativeCommandGroupsClosed` describes only the instrumented command groups.
`nativeDescendantClosureVerified` remains false: this does not prove historical
genealogy or authorize cleanup of escaped or legacy producers. Unknown native
state, changed bytes, an external holder, a source transition, an uncertain upload
or a partial cleanup preserves the remaining payload and consumes pending capacity.
There is no automatic replay or legacy cleanup command.

Windows retains the same exact copy transport. A fresh waiting publisher first
admits read-only native retirement capabilities before allocating a reservation,
then captures its original stage custody before payload inspection or publication
children run. Only that in-process owner can request retirement after the genuine
public publication result. The helper re-admits the exact five staged payload
files and native reference/handle closure, writes its private intent and deletion
journal, and retains the workspace metadata and capsule. The stage becomes
`cleaned` only after its completion receipt hash is joined to the original
operation. See [the Windows retirement contract](README-package-publication-windows-retirement.md).

Existing stages without that fresh binding cannot be adopted or retired by a
later process. Unknown or incomplete custody, a changed reference, or partial
cleanup preserves the remaining payload and records `cleanup-deferred` without
turning successful publication into an upload retry. All pending count and byte
caps remain unchanged; legacy attention records still consume their reservations.

Normal frozen package-CD source preparation includes the complete `scripts` tree
from the admitted commit (`packages/pipeline-app/scripts/package-cd-build-current.cjs`).
The publisher and its sibling helpers must be adopted together through a new
normal source selection after merge. Never overlay helpers into an admitted or
running source. Source integration alone does not prove a live worker used them.

Windows may separately qualify an inactive original preseal operation under the
closed [count-only retention policy](README-closed-windows-publication-plan.md).
Its append-only private proof leaves the original operation, every payload and
the full reserved byte budget intact. Only the active-operation count can be
exempted; retention does not change the configured count or byte caps. This is neither cleanup
nor publication authority, and the Mac accounting path is unchanged.
