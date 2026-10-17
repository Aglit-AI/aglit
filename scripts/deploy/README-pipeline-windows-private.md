# Native Windows Pipeline build custody

Windows Node reports synthetic mode bits such as `40666` for directories.
`mode & 077` cannot prove that an NTFS directory or record is private. Native
Pipeline store, source-owner, credential-helper and pending dependency checks
use `pipeline-windows-private.cjs` and the existing native controller custody
adapter instead.

New build directories receive protected ACLs owned by the actual runtime SID,
with full access only for that SID and SYSTEM. Existing directories must already
pass the same native proof. Setup never changes an existing directory's owner or
ACL. Unknown paths, links/reparse points, foreign ownership and extra principals
fail closed. Directory operations yield between native checks so job leases can
renew while preparing a new lane.

Store locks remain exclusive; an existing or interrupted lock is not adopted.
Native held-file admission binds the actual original owner and private parent
before source ownership, helper bytes, store nonce or pending install evidence
can be reused. POSIX checks on macOS keep their existing behavior.

This does not claim Windows allocated-byte accounting. The existing Windows
native artifact/free-space admission remains in force, including the exact
25,000,000,000-byte running reserve. Unavailable Windows allocation accounting
still prevents idle retirement from claiming an observed store cap.
