# Embedded employee folder synchronization

Agent Settings → Synced folders connects writable folders across computers.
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
path, hashes, block references and executable flag. Its content is stored as
SHA-256-addressed 64 KiB byte blocks. Unchanged blocks are not added again;
Automerge sends missing changes using its own sync messages. Fixed block
boundaries mean insertions may change subsequent blocks. No automatic textual
or binary merging is attempted.

`POST /agents/{agentId}/folder-sync/exchange` carries bounded fragments of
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
Groups support up to 16 participants. Existing authorization currently admits
personal computers on the same Aglit account; team visibility does not grant
new cross-account access.

## Settings and storage

1. Start a group with an existing project folder, or join using connection details
   copied from any participant's Synced folders setting.
2. A joining employee receives a writable managed folder under the reserved
   top-level directory below. Changes in that folder also propagate outward.
3. Native filesystem events wake synchronization after a short debounce; a
   periodic 30–35 second pass covers missed events. Use Sync now for a manual pass.
   Share connection
   details are identifiers and a pinned device fingerprint, never credentials.
4. Pause or remove a setting to stop its traffic. Existing files, history and
   recovery copies remain. Changing peers uses a new setting, preserving old data.

```text
~/.aglit-ai/folder-sync/
  <employee-id>/<folder-id>/
    source/                       # writable managed path for joined folders
    state/config.json
    state/receipt.json
    state/document.automerge      # persistent library state, including history
    recovery/<content-version>/<relative-file>
    logs/
  .profiles/<runtime-profile-hash>.json
  .profiles/<runtime-profile-hash>.sync-budget.json
```

Managed employees use their authoritative employee assignment; personal employees
use their stable local agent ID. Profile, owner, employee and original-device
bindings are checked before filesystem work and each request. Account changes
preserve other accounts' configurations without exposing or running them.

Git metadata, dependencies, build products and sensitive files stay local.
Built-in exclusions include environment/key/credential files and private app
state; users can add patterns. Git roots inventory tracked/unignored files;
other paths use a bounded walk. Unsafe paths, cross-platform name collisions,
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
Automerge retains the document/history in memory, so removing application caps
does not make memory consumption independent of repository size.

Transport frames remain at most 128 KiB and are sent one request at a time per
peer, providing backpressure. Fair scheduling yields after roughly five seconds,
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

Production Cloudflare operation, installed settings UI save/reopen, full repository
synchronization and automatic account-wide enrollment remain unverified or
unfinished. No production deployment or native binary build was performed.
