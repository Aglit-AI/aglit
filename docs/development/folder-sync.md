# Employee synced folders

Agent Settings → Synced folders configures device-local source shares and
source-following working copies. Source authoring remains on the canonical Agle
checkout. This feature does not pull master, commit, switch branches, install
dependencies, launch emulators, or rebuild applications.

To connect a folder:

1. In the source employee's settings, choose **Share a folder from this computer**
   and enter its existing absolute project path. The source stays in place.
2. Copy that share's connection details from the authenticated source settings.
   These contain the persistent device identity fingerprint, routing identifiers,
   and folder identifier, not credentials or a new access grant.
3. In the receiving employee's settings, choose **Keep a local copy in sync** and
   paste those details. Both endpoints must already be authorized personal
   computers on the same signed-in account. Shared/team visibility alone is not
   sufficient. Existing Remote Access approval/security-code requirements apply.
4. Choose **Sync now**, or allow the native supervisor's next automatic pass.
   Security codes are held for the current request only and are never persisted.

## Storage and ownership

```text
~/.aglit-ai/folder-sync/
  <employee-id>/<folder-id>/
    source/
    state/config.json
    state/receipt.json
    recovery/<version>/<relative-file>
    logs/
  .profiles/<runtime-profile-hash>.json
  .profiles/<runtime-profile-hash>.export-budget.json
```

Managed employees use their authoritative assignment's employee ID. Personal
local employees use their stable local agent identity. IDs are validated before
filesystem access; renaming an employee or folder does not move its files.
Profile, owner, employee, and original-device bindings are rechecked before
requests and applying changes. Changing an account retains the previous
account's records and files without exposing or running its configurations.

Only the selected project contents transfer. State, recovery, credentials,
dependencies, Git metadata, and generated outputs remain local. Git-root shares
use Git's tracked/unignored file inventory; other folders use a bounded walk.
Built-in sensitive/build exclusions always apply, with additional per-folder
patterns. Internal source file links are materialized only when their canonical
targets remain inside the shared root and pass the same exclusions. External or
directory links and unsupported filesystem entries are rejected; local follower
paths never follow symlinks. Skill-discovery links and Python runtime copies stay
local. Private application/credential directories and whole-home/filesystem
root shares are refused.

Disabling or removing a setting stops transfers and retains the managed copy,
receipts, and recovery versions. A different source requires a new folder ID.

## Transport and admission

```mermaid
flowchart LR
  UI[Shared Agent Settings] --> API[Employee owner admission]
  API --> Follower[Device-local follower]
  Follower --> Channel[Existing signed encrypted device requests]
  Channel --> Tunnel[Aglit private tunnel]
  Tunnel --> Source[Authorized source share]
```

The source manifest and block endpoints are OpenAPI-defined runtime routes.
The consolidated native middleware admits the original employee owner before
their handlers; an employee or folder ID alone conveys no authority. The source
requires an enabled configured share and an unexpired, owner-bound snapshot.
Unknown request fields, traversal, unsafe cross-platform filenames, duplicate
case-folded paths, and non-regular files are refused.
Account inventory eligibility is cached for at most five seconds per owner
session; the source's normal authorization still runs on every request.

Worker admission places manifest/block requests behind the existing private
transport boundary: configured HTTPS Tailscale routes in development and
Cloudflare private bindings in production. No direct peer fallback, public
discovery, new tunnel, cloud storage, cloud queue, or cloud coordinator is added.
Do not weaken signature, encryption, fingerprint, or owner validation to make
an unavailable route succeed.

## Transfer behavior and limits

The native supervisor resumes saved followers after startup and checks every
30–35 seconds. Failures back off with jitter to five minutes; exhausted daily
allowances defer automatic retries until the next UTC day. Manual synchronization
uses the same code and still enforces allowances. It transfers fixed
64 KiB blocks, verifies SHA-256 for every block and completed file, reuses matching
local blocks, and batches small files. This is not Mutagen or a rolling-rsync
algorithm: an insertion can invalidate later blocks, and a small file generally
transfers in full. Unchanged revisions avoid another full manifest transfer.
Local known files are checked before accepting a no-change response.

Limits are two concurrent follower jobs, source manifests, and source transfers
per runtime profile, 256 KiB file-payload
batches, 16 MiB per file and transfer pass, 50,000 files per share, and 512 MiB of
daily payload per follower. Source exports additionally share one persistent
512 MiB/day budget per runtime profile and serialize payload rate limiting.
Both sides pace payload at no more than 1 MiB/s. Failed or uncertain requests
consume reserved allowances. These are payload limits, not a Cloudflare billing
ceiling; manifests, authorization, framing, and retries add overhead.

Work stops before applying files without 256 MiB of disk headroom. Recovery
versions have a 256 MiB per-folder allowance; exhausting it pauses work instead
of automatically deleting retained versions. Existing copied files allow later
passes to continue large initial transfers without starting over.

Conflicting local edits and deletions pause the follower. They are not overwritten
or automatically merged. Previously applied contents are retained before remote
replacement/deletion. Reconcile the working copy with the source and retry.
Independent local files are retained. The user can review recovery versions in
the local filesystem; there is no automatic recovery deletion or merge UI.

This is an evolving source projection, not an atomic multi-file checkout. External
filesystem writers are not locked out; final content checks reduce races but do
not provide an OS-level write transaction. Builds and release acceptance must
continue using the existing source-bound Pipeline inputs. App/HMR revision
adoption is separate from file synchronization status.

## Validation boundary

Bounded Windows native-engine checks exercised source-to-follower copying,
small-file batching, a one-byte edit transferring one 64 KiB block, built-in
environment-file exclusions, conflicts with an unchanged source, recovery of
replaced/deleted files, pause/removal preservation, and owner revocation. API
contracts are generated from OpenAPI; focused compiler/schema checks cover the
new integration paths.

These checks do not establish authenticated two-computer tunnel operation,
installed UI save/readback, macOS filesystem behavior, or HMR adoption. Those
require source-bound local product qualification on authorized devices before
release acceptance. No native build, deployment, or simulator launch is implied.
