# Shared project files

A registered project lives on its source Mac. Windows and Mac desktops open an encrypted SMB volume. Android and iOS access the share through the mobile Files client. Changes go directly to the original folder. Access requires the source to be online. See [mobile project access](mobile-folder-sync.md).

## Retired replication design

The remainder of this document describes the previous implementation for historical reference.

Use the project chip above the chat input to choose a project for the selected
team, then open Sync to manage that team’s project across computers. There is
no separate Synced folders panel in agent settings.
Every participant can create, edit and delete files; there is no authoritative
source or read-only follower. The existing persisted role names `share` and
`follow` select an existing path versus a new managed path, not a direction.
Source authoring policy still applies to actual development checkouts.

## Engine and transport

The MIT-licensed `@automerge/automerge` 3.5.0 dependency runs in the existing
Aglit Node process. There is no downloaded executable, daemon, listening port,
firewall exception, public discovery or third-party relay. Automerge owns the
causal history, synchronization protocol, peer state and concurrent registers.
The small filesystem adapter inventories files and materializes library state.

Each file version is an atomic byte-valued Automerge register containing its
path, hashes, block references and executable flag. Its content is stored on disk as
SHA-256-addressed 64 KiB blocks, outside the Automerge document. Automerge sends
missing metadata changes using its own sync messages; the filesystem adapter
requests missing content hashes, compresses them with deflate when smaller, and
batches up to 256 blocks within a 1 MiB compressed-content allowance. Existing
verified blocks are reused after reconnects and process restarts. Fixed block
boundaries mean insertions may change subsequent blocks. No automatic textual
or binary merging is attempted.

`POST /agents/{employeeId}/folder-sync/exchange` carries bounded fragments of
Automerge messages through the existing signed, encrypted private-device HTTP
client. The worker requires the existing private transport: HTTPS Tailscale in
local development and Cloudflare private bindings in production. Public-route
fallback is forbidden. Fingerprint verification, Remote Access approval/code
requirements and original-owner admission remain in force. The adapter cannot
contact arbitrary peer addresses; replicated membership is routing data, not an
access grant. Each contacted computer must independently pass the authenticated
account inventory and the destination's original employee-owner checks.

```mermaid
flowchart LR
  A[Writable folder A + embedded Automerge] <--> AT[Aglit authenticated tunnel]
  AT <--> B[Writable folder B + embedded Automerge]
  AT <--> C[Writable folder C + embedded Automerge]
```

Members replicate their existing Aglit connection identifiers in the document.
After bootstrap, every participant attempts its known peers; the initial peer
need not remain online for already connected members to exchange changes.
There is no fixed participant limit. Account groups admit enabled original
computers owned by the account, including its owned-team registrations. Merely
viewing a computer or joining another owner’s team does not grant folder access.

## Project chip and storage

### Aglit Drive discovery

Sync startup automatically exposes the existing dedicated folder as **Aglit Drive**.
Windows reuses its existing mapping or selects a free drive letter, labels it in
Explorer, and adds a per-user sign-in shortcut using the built-in `subst` utility.
A desktop shortcut opens the backing folder even if a drive letter is unavailable.
Mac creates a native Finder alias on the Desktop, falling back to Home if the
Desktop is unavailable or its name is already occupied. Existing user files and
other drive mappings are never replaced. Setup is idempotent and best-effort: a
shortcut failure does not block synchronization. No files, profiles or installation
paths move, and no driver, service, mount or additional transport is installed.


1. Copy a project folder into `~/aglit-ai` to register it and enable synchronization
   automatically. Alternatively, register an existing directory with
   `aglit repos register`, or initialize a named project through `p1_system`.
   The project picker discovers the shared catalog. Each device remembers its
   own selected project and otherwise selects the first available project.
   The authenticated account registry stores the stable group ID, pinned source
   identity and settings; it never stores absolute paths or file contents.
2. Other compatible signed-in runtimes on the account discover the group and
   create their managed writable folder automatically. No per-device opt-in or
   copied connection JSON is needed. Offline devices join when they return.
   If another project or account reserves the same local name, an incoming
   replica uses a stable ID suffix. Its shared name stays unchanged and the
   existing folder remains untouched.
3. Native filesystem events wake synchronization after a short debounce; a
   periodic 30–35 second pass covers missed events. Sync now requests a pass.
4. Pause or resume the team’s project from its project chip → Sync dialog.
   Management stays within the selected team; other teams’ project records are
   preserved. The change applies across the group; local files and recovery
   history remain in place. Older manually paired groups remain supported.

Account exchange uses `/folder-sync/groups/{groupId}/exchange` through the same
private tunnel. The existing managed-device library signs and seals each request
for its enrolled destination key. Both gateway and destination recheck the
account, group, enabled original identities and local execution authority. This
limited capability does not grant desktop control or bypass generic Remote
Access approvals. Legacy manual groups retain their existing owner pairing.

```text
~/aglit-ai/
  <project-name>/                 # visible writable project folder

~/.aglit-ai/drive/
  state/<employee-id>/<folder-id>/
    state/config.json
    state/receipt.json
    state/document.automerge
    blocks/<sha256>
    recovery/<content-version>/<relative-file>
    logs/
  state/.profiles/<runtime-profile-hash>.json
  state/.profiles/<runtime-profile-hash>.sync-budget.json
  projects/                      # private owner/group and source bindings
```

An existing external directory can be exposed through a top-level Mac symlink or
Windows junction. Its contents synchronize; other devices receive a normal
project directory. Renaming preserves the group ID and updates the visible drive
name. Existing external original directories remain in place. Private metadata,
recovery and compatibility aliases are not additional projects.

Managed employees use their authoritative employee assignment; personal employees
use their stable local agent ID. Profile, owner, employee and original-device
bindings are checked before filesystem work and each request. Account changes
preserve other accounts' configurations without exposing or running them.

Project contents synchronize by default, including `.git`, dotfiles,
Git-ignored files, dependencies and build products. Git metadata cannot be
excluded: participants share the branch state. The engine inventories the
filesystem rather than using Git's ignore rules. Its own in-flight atomic-write
temporary files are never published.

An optional `.aglitignore` at the project root declares common exclusions using
Git ignore syntax, including comments, `!` negation, root-anchored paths,
directory-only patterns, character classes, escaped characters, `*` and `**`.
For example:

```gitignore
# Shared exclusions; keep the portable report
/coverage/
build/*
!build/report.txt
```

As with Git, an excluded directory must be re-included before a child can be
re-included. `.gitignore` remains independent and does not control project sync.

The monorepo excludes `.aglit-ai/` from both Git and Folder Sync. See
[Git on a newly enrolled device](git-onboarding.md) for the per-device SSH
key location.

Keep OS overrides in optional JSON `.aglit-config`. They apply only on that OS
during local capture, block requests and materialization. Excluding a local build
does not publish a deletion to other participants. For example:

```json
{
  "sync": {
    "platforms": {
      "darwin": { "exclude": ["build/windows/**"] },
      "win32": { "exclude": ["build/macos/**", "Pods", "DerivedData"] },
      "linux": { "exclude": ["build/macos/**", "build/windows/**"] }
    }
  }
}
```

Patterns use project-relative forward slashes and match case-sensitively. OS
patterns use the same Git ignore syntax and follow common rules, so later rules
can override earlier ones. The supported OS keys are Node's `darwin`, `win32`
and `linux`. Existing explicit folder exclusion settings are also honored before
the project rules. Move common JSON `sync.exclude` lists into `.aglitignore`.
Neither exclusion files nor a wildcard can exclude root `.git`, `.aglitignore`
or `.aglit-config`. Both policy files synchronize first so a new participant
applies its OS policy before requesting build payloads. Invalid config or
conflicting policy versions stop that project's content synchronization until
corrected; no policy is silently discarded. Each policy file is limited to
64 KiB, with 64 patterns per OS list.

Unsafe paths, cross-platform name collisions,
external links and non-regular destination files are refused. Source file links
may be read only inside the selected root; destination links are never followed.
Source links remain intact when their contents match. A remote edit or deletion
of a source link is retained as a conflict instead of replacing the link or
writing through it to its target.
Whole-home, filesystem-root and private application directory shares are refused.
Sync does not pull master, commit Git changes, install dependencies, orchestrate
emulators, activate HMR, or perform builds.

## Conflicts and limits

Concurrent versions remain as separate Automerge register values. All available
content variants are retained in recovery, and the local file is left in place.
Other paths continue synchronizing. To resolve, place the intended version in
this computer's folder and choose **Resolve using this computer's files**. This
explicitly replaces the conflicting registers, including intentional deletions;
resolution then propagates. Replaced/deleted local content is archived before
application. Recovery copies are retained until the user deliberately removes them; disk-space
checks stop new writes safely.

There is no fixed per-file, folder-byte, saved-history, recovery-byte,
daily-transfer or daily-request quota, and no artificial bandwidth throttle.
Usage counters remain for observation; old exhausted daily counters do not block
new transfers. Native filesystem and runtime allocation constraints still apply.
Automerge retains metadata/history in memory. File bytes live in the local
block store; initial file data no longer expands into millions of CRDT byte
operations. Native allocation and disk capacity still bound practical size.

Metadata fragments remain at most 128 KiB; bounded compressed block batches
travel alongside them. Encrypted envelopes are limited to 4 MiB. Each peer receives one request at a time, providing backpressure. Fair scheduling yields after roughly five seconds,
then resumes automatically; this is a scheduling slice, not a transfer quota.
Partial library messages survive those yields while the runtime remains alive;
restarts or expired sessions renegotiate against saved document history.
Completed sessions are released and incomplete sessions expire after ten minutes.
Concurrency bounds, input validation, owner admission and the authenticated tunnel
remain unchanged. Retained versions are never automatically pruned. State writes,
recovery copies and replacements check available disk space and reserve 256 MiB
of headroom; failed atomic writes clean up their own temporary file.
Failures back off with jitter to five minutes. Idle polling backs off to five
minutes; active peers can still push into an idle participant.

Filesystem writers are not OS-locked. Content is rechecked before replacements;
a race retains the local file for another pass. A synchronized working directory
is not an atomic multi-file build snapshot or proof that an emulator uses it.

## Qualification boundary

Disposable Windows folders exercised A→B, B→A, third-peer propagation and
synchronization with the initial peer offline. Further bounded native checks
covered restart from saved library state, concurrent-version retention,
explicit resolution, deletion and changed-block transfer: changing one byte of
a 512 KiB file transferred about 134 KiB across two peer exchanges. Environment
files remained excluded. An 18 MiB initial copy resumed across bounded passes,
and a Windows case-only rename propagated. Native filesystem notifications
also propagated edits automatically in both directions. These used an injected in-process channel with no
subprocesses/listening ports; no development repository was synchronized.

On November 5, 2026, a disposable folder also exercised the real native Dev
runtimes on Agle and Mike through the existing private Aglit gateway and HTTPS
Tailscale Serve transport. Normal owner pairing, pinned device identity and the
encrypted channel remained required. Mike-to-Agle transfer and an automatic
Agle-to-Mike filesystem edit matched SHA-256 hashes. Independent edits remained
as two conflict versions, both were retained in recovery on both Macs, and the
explicit resolution converged to the same file hash after a Dev runtime restart.
Membership was configured separately on the two runtimes for this check.

The native surface mounts these routes directly behind remote channel and owner
admission; they must not fall through to the localhost SDK proxy. Runtime schema
imports use the same generated source as route matching, and Electron bundles
include Automerge's pinned WASM asset beside their JavaScript. Native bootstrap
does not send the legacy optional `cryptoEnabled` flag; encryption is enforced
by the existing channel. Private Dev gateway refresh uses its development health
endpoint rather than requiring a favicon asset.

The account-wide disk-backed implementation passed a real Agle→Mike native
private-tunnel copy on November 5, 2026: 7,260 files / 529,596,697 bytes matched
the applied receipt hashes, with a stable revision and no conflicts. Automatic
Agle→Mike and Mike→Agle edits plus deletion propagated in the full synced repo;
the task-owned proof file was removed afterward. Completed chunk storage also
survived native generation restarts and a transient registry failure. A bounded in-process check transferred a random
24 MiB file plus 100 small files in 102 requests and propagated a replica edit
back to the original folder. This is engine evidence, separate from native
tunnel acceptance. Production Cloudflare operation, installed settings UI
save/reopen and complete fleet rollout still require acceptance. The existing Dev account
registry contains three native Dev identities; this does not establish enrollment
or source binding of the production employee fleet. No production deployment or native binary build was performed.

### Starting from an existing checkout

An explicitly configured follower that uses an existing checkout as a seed treats its files as a cache during its first synchronization. It records the local baseline and content-addressed blocks without publishing file versions, then converges with the configured source before applying that initial snapshot. Matching blocks are reused. Stale or source-absent seed files are retained in the follower's recovery directory before replacement or removal. Changes made after the baseline scan remain protected by the normal racing-writer check. After catch-up, ordinary edits synchronize in both directions. A failed initial connection never publishes that cache seed as new edits. A newly copied top-level drive folder joining an existing same-name group instead retains its explicit local-import intent: its files participate in synchronization with the normal racing-writer and conflict-recovery protections.

Windows preserves Unix executable metadata received from peers because its filesystem does not expose those permission bits. Folders outside the drive remain device-local until registered; top-level drive folders register automatically. Dependency folders and private state remain excluded. Retained Automerge history, file blocks and recovery copies are not an independent backup or a verified catastrophic-restore guarantee.

Each device persists its last observed executable permissions separately from incoming metadata. A pending remote content/permission change must not cause unchanged local bytes to be republished. A genuine local permission-only edit preserves pending remote content. Existing receipts establish this baseline without treating the first observation as a new edit. Explicit conflict resolution also accepts retained filesystem-writer conflicts.

Existing native runners may retain their originally admitted physical source at `~/aglit-ai/folder-sync/<employee-id>/<folder-id>/source`. This is a runner custody compatibility path, not the visible project layout or a place for users to copy new projects. The flat drive entry points to that original source; private managed aliases retain the same source identity across rename and name reuse. Do not relocate a running runner or create a parallel task/provider checkout. Any later runner source relocation must use its supported shutdown, source-admission and restart workflow. Current-profile legacy sync metadata migrates into the private drive state with original account/device checks and retained recovery; unknown or foreign bindings are not adopted. Machine-local `.dev` profiles, VM data and `.dev.vars` files remain excluded.

A transient storage-move error is retried by the existing supervisor; it does not poison that runtime until restart. Concurrent startup also recognizes a migration already completed by another profile while it was checking the legacy directory. Real conflicting storage trees still require reconciliation.

## Identity, team metadata and migration holds

A synchronized connection contains only the original employee UUID, canonical registered device ID, folder ID and identity fingerprint. Workspace routing is not part of that identity. The original installed profile/device/key binding and original account authorization are checked independently.

Project ownership is account-group metadata (team_id). The project chip supplies the selected team's actual team ID for management; it is never copied from a workspace ID or placed in a connection. The registry validates the owning account's accepted team catalog and original source-device enrollment. Replicas outside that team are not created; retained copies are disabled rather than deleted when enrollment is lost.

Development state starts empty under the current employee layout. Recreate synchronized folders with the installed employee UUID and actual owned team through the normal authenticated API. Do not convert legacy workspace fields, registry rows, memberships or history; runtime schemas accept only the current format.

For an original native restart during this migration, set AGLIT_FOLDER_SYNC_PAUSED=1 in the actual launcher environment before starting the process. The service rejects initialization before constructing either synchronization supervisor and reports migration-paused status. This startup guard is not an in-flight write drain or registry writer lock. Keep the group paused until all metadata, schemas and compiled peers are qualified together.

### Recent project selection

The project chip opens recent and shared projects first. Folder browsing appears only after **New project**. The last explicit selection is the default for new chats. Selection history is a private account preference, scoped by team, written through `p1_system` actions `get_project_preferences` and `select_project`; the HTTP routes adapt the same account preference store. No additional cloud resource, polling job or synchronization daemon is provisioned. The existing `USER_OPENED_CHATS` account-preference namespace stores these small records under a separate key prefix.

Shared choices retain the folder account-group ID so each authorized computer resolves its own local path. A raw path from another computer is never reused. An unavailable shared project leaves the default empty and reports its status. Local phone projects remain local until native folder synchronization is supported. Browser storage retains a local choice when account preference persistence is unavailable, with that limitation shown in the picker. Updated desktop tooling, public API and renderer builds are required; source and fixture tests alone do not establish deployed mobile acceptance.
