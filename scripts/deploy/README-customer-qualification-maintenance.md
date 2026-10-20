# Administrative fresh customer qualification scope

This is a temporary, explicitly authorized maintenance transaction on the original
physical host. It is not installer acceptance, a VM migration, a profile override,
or an unattended privilege grant. The final installer acceptance producer must
independently prove the actual candidate's normal setup, work, video, input,
ordinary reopen and cleanup. A maintenance receipt cannot provide those outcomes.

The canonical closed request and public receipt schema is
`packages/host-setup-shared/src/contracts/customer-qualification-maintenance.schema.json`.
The Mac private checkpoint/journal schema is adjacent to the fixed Python helper.
No request accepts a path, shell command, environment override, VM action, password,
readiness flag, copy source or replacement enrollment. Unknown fields reject.

## Actual privilege boundary

`scripts/deploy/customer-qualification-maintenance-authorize.cjs` is the operator
entrypoint on macOS. It reads at most 16 KiB of a closed request from stdin,
captures the reviewed helper bytes through a stable held file, and invokes native
`osascript ... with administrator privileges`. The native OS authenticates the
administrator; the entrypoint has no password input, sudo fallback, authorization
bypass or permission-rule installer. Root independently stages those same captured
bytes exclusively as a read-only helper named by their SHA256 under the fixed
administrative maintenance root, then invokes Python in isolated mode. A modified
helper has a different source digest; the acceptance observer must require the
reviewed platform helper digest as well as exact candidate pins.

**Do not execute this entrypoint from a review or unattended source check.** Root's
physical lifecycle coordinator owns the actual OS prompt, the scope, native
installation, guest lifecycle and restoration. Source validation does not prove
that an OS authorization or native transaction has succeeded.

## Fixed Mac custody

The helper derives the real UID's home using the native account database and
requires the original physical hardware UUID. It never uses HOME/userData/TART_HOME
or a supplied path as authority. The only renamed objects are:

| Object | Canonical path | Checkpoint |
| --- | --- | --- |
| Native host app | `~/Applications/Aglit AI.app` | Same parent, `.Aglit AI.<scopeId>.original.app` |
| Native host profile | `~/Library/Application Support/Aglit Customer Host` | Same parent, `.Aglit Customer Host.<scopeId>.original` |
| Original managed enrollment | `/Library/Application Support/Aglit AI/managed/host-vm-enrollment.json` | Same parent, `.host-vm-enrollment.<scopeId>.checkpoint.json` |

Original app/profile checkpointing and preservation/restoration use exclusive
native `renameatx_np(RENAME_EXCL)` with one held parent directory FD and fixed
source/destination leafnames. The enrollment uses the same bound primitive.
Every parent is opened from `/` one component at a time with `O_DIRECTORY` and
`O_NOFOLLOW`; native UID/device/inode/mode are admitted and retained in the private
checkpoint. Each invocation holds these FDs throughout the transaction and checks
restored parent custody against that checkpoint. A mutable home, Library or
Applications ancestor cannot redirect the root rename: it never receives an
absolute user path. Changed parent identity or unknown leaves reject. Every move,
including recovery of an already-completed rename, fsyncs the held parent FD.
Existing destinations reject. No user profile contents are traversed, merged,
copied, reset or deleted. App signature/source/executable/ASAR/entry custody,
profile top-level native inode/owner/mode, root enrollment inode/owner/mode/bytes,
original enrolled VM alias/config canonical digest and disk inode are pinned.
The exact signed Tart occurrence must name the original enrolled VM, with only
the supported optional `--no-graphics` argument before or after that VM name.
macOS gives the VM disk handle to its signed Virtualization XPC service rather
than the Tart client. The helper independently queries native process
responsibility: the admitted Tart is responsible for itself and the exact
Virtualization occurrence must name that Tart as its responsible process. Both
PID/birth/executable occurrences and the service's actual open disk FD, device
and inode are checked repeatedly against a separately held read-only disk
handle. A matching process name, PPID 1, launchd creator or disk path alone grants
nothing. The metadata-only libSystem responsibility SPI must exist and return
success; unavailable/changed/unknown observations fail closed.

The private checkpoint pins that original Tart/Virtualization pair and its exact
native disk handle. It is re-admitted after viewer closure and checkpointing,
during active status, and before and after restoration. Other Tart or
Virtualization occurrences are unknown consumers and block checkpointing and
restoration. Active status admits the pinned original pair while the collector
may own its separate fresh customer VM; it does not declare that fresh VM closed.
The helper never starts, stops, clones, resets, reassigns or modifies a VM, guest
runtime, provider task, SSH identity, enrollment contents or administrative service.

Before checkpointing, the helper admits the actual existing native
`managed-update-owner.json`, its private socket, installed source and current
PID/birth/executable, then requests the existing `prepare-update` capability.
It requires the exact private acknowledgement and actual host/helper closure.
That product handoff detaches the managed viewer; it does not own employee VM
lifetime. The original VM must retain its same admitted Tart and Virtualization occurrences.

Mac occurrence `birthDigest` is SHA256 of UTF8 bytes of trimmed
`/bin/ps -p PID -o lstart=` with `LC_ALL=C`. Executable SHA256 comes from the actual
canonical native `ps comm` file. Active admission must recheck the coordinator UID,
PID, birth and executable, actual hardware, exact candidate and current authorized
job. Claimed IDs, persisted JSON or a digest without those native checks grant
nothing.

## Journal and recovery

The fixed root is
`/Library/Application Support/Aglit AI/customer-qualification-maintenance`.
Root-owned `scopes/<scopeId>` is private (0700). It retains an immutable checkpoint
and root-only write-ahead journal. Every rename is preceded by a durable phase and
followed by directory fsync. The checkpoint digest binds original native objects
and the closed request; the journal cannot substitute another source or inode.
Only one active scope is allowed under a held root-owned native advisory lock.

The helper publishes root-owned, read-only `active.json` only after the canonical
app, profile and administrative enrollment are actually absent and their exact
originals remain checkpointed. A full customer app can then follow the unchanged
normal fixed-profile fresh setup path. A managed-existing-vm artifact cannot be
used as a fresh customer artifact. The collector must independently recheck the
absence/fresh-profile witness and exact installed candidate bytes; it cannot infer
freshness from a profile rename alone.

Interruption safety means original bytes/inodes and exact pending phases remain
recoverable; it does **not** claim automatic successful restoration after a crash,
reboot, unknown consumer or lost native evidence. Keep the physical host in its
explicit maintenance scope and do not reopen another app until root's normal
`restore` operation has completed. `checkpoint` never retries an existing scope.
`restore` resolves only the exact original inode on one side of each pending
rename, relative to the retained original parent identity. A replaced or moved
parent blocks automatic restoration rather than selecting another directory by
its spelling. Both sides, an unknown inode, changed original VM/config/app, another Tart
occurrence, or any live app/profile helper blocks; there is no force/relabel path.
A new explicit native OS authorization may restore after the coordinator exits.

Restoration removes active eligibility first. It preserves the actual fresh app
and profile by opaque same-parent renames to `.qualified.app` / `.qualified`,
restores original enrollment/profile/app to their canonical paths, and re-admits
native original custody before emitting a terminal receipt. It never launches the
restored app. Pending or partial restores remain blocked and retained for root;
no success is inferred from a signal, timeout, journal phase or absent caller.

A source-owned observer may create only the fixed private profile journal
`customer-download-native-observation/events.jsonl` (at most 1 MiB). On restoration
the helper hashes stable held bytes, preserves the same profile, and includes
`nativeEventJournalSha256` in the terminal receipt when actual nonempty journal
bytes exist. It does not parse those events into acceptance or trust them as
native execution. Missing events omit that field and cannot qualify a release.

The immutable root-owned terminal receipt is
`receipts/<scopeId>.json`, phase `restored`, with exact original checkpoint and
candidate/source/owner/coordinator pins. Read-only final acceptance must join the
actual retained native event chain, original live observations and this actual
restoration receipt. `originalRestored` describes this observed transaction; it
does not establish final installer usability or a working automatic cycle.

## Windows counterpart boundary

Windows uses the same closed request/receipt contract with `{sid,hostBinding}`.
The separate elevated native implementation must derive the runtime SID's home
from authoritative HKLM ProfileList, use its fixed roaming profile and LocalAppData
app, and preserve the original ProgramData administrative enrollment. Its fixed
root is `CommonApplicationData\Aglit AI Host Controller\customer-qualification-maintenance`.
Admin/SYSTEM file ownership, protected DACLs, no reparse points, held native file
IDs and immutable original Hyper-V identity replace POSIX checks. Runtime SID
read access never grants write authority. It must retain the actual native
update-pipe closure and original tasks/services/VM unchanged, and preserve fresh
app/profile data without deletion. The Mac helper refuses Windows outright;
shared schema availability is not a Windows implementation/qualification claim.

The responsibility-query signature is also used by the native Chromium process
implementation: https://chromium.googlesource.com/chromium/src/+/24aa2a50ac03698e7ec5a11251a615b965f5874d/base/process/process_info_mac.cc .
A bounded read-only observation on the original physical host independently
confirmed the current service-to-client association before this source guard was
added. That observation is not execution or acceptance of this administrative
transaction; the complete native checkpoint/restore qualification is still required.

The Windows helper preserves either canonical Hyper-V enrollment shape: the
original fixed fields, optionally plus the existing closed SSH or PowerShell
Direct `transport` metadata. Transport references remain opaque, bounded strings;
maintenance never reads credential/key paths, executes a guest transport or
uses those metadata fields as identity or permission. The existing native host
transport reader retains its own transport authentication checks. Administrative
enrollment ownership, original host/SID/device/key/VM checks and exact original
enrollment-byte checkpoint/restoration remain mandatory. This does not admit a
VBox replacement original or establish an employee replacement mapping.
