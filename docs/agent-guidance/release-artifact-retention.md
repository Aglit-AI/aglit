# iOS release output ownership and cache retention

New iOS deploys reserve an exclusive per-attempt directory under
`~/.aglit-ai/release-artifacts/ios/<version>-<build>/<uuid>/`. Archive, export,
export options and logs stay there independently of the executing source checkout.
The printed path is the release owner's durable handoff. `--output-dir <path>`
(or `AGLIT_IOS_OUTPUT_DIR`) selects another durable destination. Existing output
directories are rejected for builds, including failed/partial attempts; select a
new directory. Source, cache and temporary destinations (including resolved
symlink aliases) are rejected. Signing fallback preserves the failed signed
archive before creating its unsigned replacement.

Upload-only requires `--upload-only --output-dir <printed-directory>` (or the env
override). It never guesses the latest release or falls back to disposable
`ios/build/export`. Existing IPA security and signing checks still run.

Both ordinary and disk-pressure committed-source pruning claim the existing stage
lock first, then inspect that stage before any removal. Any `.ipa`, `.xcarchive`
or `.aglit-release-output.json` protects the whole stage, including detached
payloads and source archives. Partial exports count as protected. Inspection is
read-only, bounded to one million entries per stage, and fails closed on unreadable
or uncertain trees. It does not follow symlinks; deletion unlinks external targets
without traversing them. Ordinary caches retain the existing bounded policy.
Disk-pressure pruning counts artifact-protected stages separately from its
completed-cache retention allowance. Ordinary pruning selects its reusable cache
allowance before artifact inspection, so a protected completed stage can occupy
that allowance while other artifact-free caches are reclaimed.

There is no automatic artifact migration, verification bypass, age expiry, or
artifact deletion command. The release owner must copy artifacts to durable
storage, verify the copy (content hashes plus applicable signing/archive checks),
then explicitly remove only the owned cache copies and reservation markers after
releasing its lease. Only then may normal cache pruning reclaim that stage. Never
remove an active release owner's outputs. Durable attempts also require explicit
owner cleanup; rebuilds do not overwrite them.

This change prevents recurrence; it does not recover any previously lost IPA.
Validation uses temporary fixture trees and no native builds or signing. The
one-million-entry bound may retain unusually large caches until the owner resolves
the inspection limit. Real device signing/export and artifact recovery remain
separate release-owner responsibilities.

Output path validation resolves existing symlink ancestors before reservation;
it does not atomically prevent concurrent replacement of those ancestors. Cache
exclusions recognize known cache path components, not every custom cache root;
the caller owns the durability of an explicit override. Version/build metadata
changes precede output validation and reservation. Reservation markers remain
`reserved` on success and failure until explicit owner cleanup.
