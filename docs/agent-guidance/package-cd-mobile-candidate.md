# Retained mobile candidate identity

`readMobileCandidate(target, sourceCommit, state)` is an optional read-only native report
projection. The controller must enable its emission only after a real completed
Public API publication proves the candidate reader from
`63b15a29d39f19c0d88d247f8fda3543ce72c804` is deployed. The helper does not change
the report or native configuration itself.

Only an explicitly selected mobile platform on the original Mac runner qualifies.
The dedicated clean checkout, authored package version, private selected build
receipt, original owned UUID release output and actual artifact SHA256 must agree.
The private queue state must match this target/source, have finished its build,
and predate the selected receipt. A same-source rebuild waiting for capacity or
held during its build cannot reuse an older uploaded candidate.
iOS version/build comes from the exact completed IPA upload checkpoint. Android
versionCode comes from the exact submitted no-upload production continuation,
whose binding includes the selected AAB digest and private build-receipt digest.
Neither tracked build-number defaults nor the latest store release supplies identity.

Missing, changed, malformed or unresolved evidence yields no candidate. In
particular, an old Android internal-only upload has no durable per-artifact
versionCode checkpoint and remains unverified until the safe production adapter
records it. This does not start that adapter or settle any held upload, review or
publication. A candidate identity itself proves no approval or publication; the
reader separately requires a fresh exact store match.

Receipt/source reads and artifact hashing are bounded. Hash results are cached
only in memory for up to eight unchanged file identities, including inode, size,
ownership, permissions and nanosecond change/modification times; every projection
rechecks source, receipts and custody. There are no store calls, credential reads,
package commands, source/ref changes, artifact writes or output retirement.
