# Pipeline build reuse and timing

Native installer builds already reuse completed dependency trees with the same
frozen lockfile in isolated committed-source checkouts. Existing action-tool
component and prepared runtime payload caches remain enabled. Native enrollment
still forces compilation when needed to establish the trusted key and feed;
this change does not reuse a shell signed for different enrollment settings.

Code-only Build jobs look up the signed archive before installing dependencies
or compiling. Entries bind the exact source commit, desktop tree, native baseline,
OS/architecture, trusted key and feed. Signature, archive hash and baseline checks
run on every reuse. A changed input requires a fresh compilation. Publication
still verifies the GitHub commit, tree and all bytes; a hit grants no deployment
authority and does not bypass cleanup, health, continuity or rollback gates.

Signed archives have no time-based expiration. Old two-hour and 24-hour receipts
remain readable; their former expiry fields no longer discard otherwise valid
bytes. Reuse never changes the original compilation provenance. The cache remains
limited to three archives and 192 MiB; only capacity pressure evicts the oldest
verified entries. Unknown owners or content are preserved for inspection. Fresh installs prefer the package manager's cached
packages, retain the frozen lockfile and fetch only for the current OS/CPU with
network concurrency four. Mutable build outputs stay in the candidate worktree.

The bounded private runner log now records `runtimeJobTiming` with exact job ID,
source, phase, elapsed milliseconds and cache hit where applicable. Phases are
archive lookup, dependencies, compile/sign, publish/verify, build total and
activation total. `pipelineJobTiming` records claimed-job execution total for
native and runtime jobs, including gates/waits during execution. It excludes
queue wait before claim. Runtime build total starts before eligibility checking
and candidate creation; it excludes outer runner cleanup and post-build admission.
Read admission timestamps for the admitted-build interval. A publication wait is
part of publish/verify, not compiler time. Timings never include command arguments,
environment values, tokens, signing material or raw error content.

## Public API preparation

Explicit `--managed-rollout --managed-public-api-only` preparation installs the
Public API, Pipeline and shared-renderer dependency closures. The renderer is
built from the desktop package, so its build dependencies remain present while
`--ignore-scripts` prevents native/Electron install lifecycle execution. This
mode does not calculate Chrome extension history, add a desktop rebuild flag,
read desktop bundle metadata, or resolve/prune desktop release storage.
Desktop preparation still verifies complete extension history before
installing dependencies; desktop packaging and resource receipt checks remain
mandatory.

Committed-source cache provenance and manifests bind the dependency scope.
Public API closures cannot seed desktop caches, and older unscoped entries are
accepted only as desktop entries. A successful Public API publication never
establishes desktop runtime build provenance. Publication authorization, native
repair records, listener tickets, and approval requirements are unchanged.

## Measurements available before these cache changes

These are actual Pipeline receipt intervals on Agle, not equivalent release
benchmarks or claims about the new revision:

| Operation | Source/job | Measured interval |
| --- | --- | --- |
| Native enrollment build to admission | b72709ee5c6f / 5f159e31 | 1061.140 s (17m 41.14s) |
| Signed compiled archive reuse to admission | cc110f0f7108 / 1b994095 | 19.363 s |

The second row demonstrates the pre-existing warm archive path. It does not
measure first compilation, GitHub's initial upload or VM activation. No successful
end-to-end customer update/rollback timing was available at implementation time.
Measure a cold build and same-source warm build through Pipeline on the upgraded
runner, then record GitHub publication, original-VM activation and rollback
separately before reporting an after-change release time. Do not report the local
cache custody check or a different native/runtime path as that measurement.

Public API dependency caches use `public-api-renderer-scriptless-v1` so older
API-only caches that omitted renderer dependencies cannot seed this closure.
