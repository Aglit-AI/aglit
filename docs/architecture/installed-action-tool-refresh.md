# Installed action-tool content and app upgrades

An app generation and its installed custom tools have separate provenance. A
successful application upgrade does not establish that a separately installed
Gmail tool, its generated action contract, or its shared runtime was upgraded.
Packaged resources can also omit an independently installed tool entirely.

`LocalToolsProviderService` resolves the configured root preference and records
`.aglit-loaded-tool-provenance.json` under the user-data `action-tools` directory.
The receipt contains the selected directory, descriptor hash, loaded input-schema
hash, entry-file hash, process id and discovery timestamp. It describes discovery;
it is not a successful action execution receipt. It includes no access credentials.

Packaged-overlay seeding and remote release installation share
`action-tools-content-refresh.cjs`. A content baseline records SHA256 fingerprints
of admitted entries, including permission bits. Source mtimes are not identity.
An existing identical legacy copy can establish a baseline without replacement.
Differing legacy content, local edits and locally deleted managed content require
review. Unknown target-only entries survive. Removed managed entries are removed
only when they still match the recorded baseline. Any conflict prevents that
package's replacement, including shared bridges, and writes a conflict report.
Remote manifests remain independently versioned: an application upgrade compares
but does not overwrite an installed remote release with packaged resources.

```mermaid
flowchart TD
  Source[Reviewed packaged or remote content] --> Compare[Hash source and installed content]
  Compare --> Identical[Record baseline without replacement]
  Compare --> Conflict[Legacy difference or local customization]
  Conflict --> Report[Preserve content and report required review]
  Compare --> Managed[Installed content matches prior managed baseline]
  Managed --> Stage[Stage merged content preserving target-only entries]
  Stage --> Recheck[Recheck source and installed fingerprints]
  Recheck --> Backup[Retain original directory outside discovery roots]
  Backup --> Activate[Activate staged directory and write provenance]
```

Every replacement retains the original directory under
`action-tools/.remote-update/backups`. The refresh lock serializes participating
writers. Both inputs are checked immediately before activation, and the renamed
original is checked again before the incoming directory is activated. Unsupported
symlinks and special files are rejected. Supply canonical filesystem paths (macOS
`/var` and `/tmp` aliases contain symlink ancestors). Windows overlap admission
accounts for case aliases and drive roots; POSIX paths retain case distinctions.
Sibling names that merely share a prefix stay separate. Backups are not automatically
pruned. Windows refresh currently permits read-only inspection and rejects every
mutation before creating a lock, directory, backup or report, with
`action_tools_windows_custody_unqualified`. POSIX fingerprints and `fs.cpSync`
cannot establish DACL inheritance or held-handle custody. Windows activation
requires a native implementation and qualification of ACL, ownership, reparse
point, held-handle and rename/rollback boundaries; macOS checks do not qualify it.
Separate packages can complete before a later package fails; the remote updater
must not record the overall manifest as applied on that failure. Each completed
replacement has its retained backup and individual report.

For an authorized single-tool recovery, prepare a reviewed standalone compiled
tool directory. It must contain matching `metadata.json`, `main.js`, and its entire
relative JavaScript dependency closure. Parent/shared bridge changes are refused
by the scoped command. Inspect the old and new tool contract and implementation,
then run the command without `--apply`:

```sh
node scripts/tools/refresh-installed-action-tool.cjs \
  --source-tool=/canonical/reviewed-artifact/custom_web_gmail \
  --user-data=/canonical/actual-user-data \
  --package=tools --tool=custom_web_gmail \
  --provenance=reviewed-commit-and-artifact-sha256
```

Inspection does not create a report, baseline or lock. After reviewing the emitted
`installedHash`, repeat exactly that command with `--apply` and
`--expected-target-sha256=<installedHash>`. A changed fingerprint rejects the
operation. This explicit scoped operation permits replacing differing reviewed
files, retains an exact backup and preserves target-only files. It does not change
OAuth, device identity, tool authorization, app preferences, unrelated tools or
catalog definitions. Refresh the catalog through the existing authorized product
path; inspect the new loaded provenance and execute the original bounded action
with its actual generated schema. A filesystem refresh alone is not product
acceptance. Never duplicate a possibly completed email send for proof.
