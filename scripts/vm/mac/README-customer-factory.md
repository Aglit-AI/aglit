# Clean customer Mac factory prerequisite

This factory build is separate from customer app installation and every
employee VM. The preparer creates a new Apple-IPSW VM in a new private `TART_HOME`.
It never imports an image, finds an employee VM, starts a guest, accepts a password,
copies an account, exports an image, publishes, or issues image readiness.

## Preparation

Review this recipe and its source before executing it. Supply a private mode-0600
JSON input conforming to `customer-factory-input-v4.schema.json`, with kind
`aglit-customer-mac-factory-input-v4` and the actual seven-field `restoreHelper`
record from `customer-controller-restore.json`. Its signed hash must equal
`appleRestoreVerifierSha256`. The preparer independently checks the original
source/compiler binding, normalized native code, hardened Aglit signature and
sole virtualization entitlement. Its tooling source must be the full reviewed
commit of this checkout. Source artifacts must be canonical
regular single-link files with independently reviewed SHA-256 digests. Use the
sealed Aglit `customer-restore-image` verifier and the official signed Tart 2.32.1
application; the preparer verifies their digests and publisher identities before use.
The official pinned 2.32.1 archive contains a 72,771,024-byte Tart executable;
the preparer requires this exact size in addition to its independently reviewed
SHA-256, strict vendor signature, Gatekeeper and native version checks.
Stage these public tools in canonical owner-controlled directories without group
or other write permission; an installed application under a group-writable parent
is not admitted directly. Preserve its complete signed bytes when staging it.
No URL, image tag, guest account, password or employee identity is an input.
Output is confined to a new `customer-mac-factory-<fresh-v4-uuid>` directory
directly under the current native user's `~/.aglit-ai/purgeable-artifacts`.
Its existing parent must be canonical, owned by that user and mode 0700. The
offline bootstrap admits this same exact namespace and retains the UUID suffix
as the factory identity. Existing legacy directories and receipts are never
renamed, adopted or migrated. Build outputs stay outside source worktrees.

Default invocation reads this public build configuration and prints a plan only:

```sh
node scripts/vm/mac/prepare-customer-factory.cjs --input /absolute/private-input.json
```

Creation uses the canonical background-work wrappers at priority 19. Independent
jobs run concurrently; actual ancestor-owned invocation records retain process
custody. Preserve an existing deployment root when configured. Environment
markers alone do not satisfy native process admission.

```sh
AGLIT_LOW_RESOURCE_NICE=19 node scripts/deploy/with-heavy-deploy-lease.js \
  --label customer-mac-factory -- \
  node scripts/dev/low-resource-run.js -- \
  node scripts/vm/mac/prepare-customer-factory.cjs \
  --input /absolute/private-input.json --create --confirm-fresh-factory
```

Use Apple Silicon and macOS 14 or newer. The command checks real ancestral queue
ownership, a clean source commit, fresh output, native publisher admission, Apple
restore compatibility and storage headroom. It disables Tart automatic pruning
and explicitly randomizes MAC and serial before the operator first boots it.
The preparer never resumes or removes a named factory VM and preserves its owned
workspace on interruption. Tart may clean its temporary, in-progress restore.
Preserve that private workspace for its owner.

Restore-image staging is APFS clone-only. The preparer byte-checks the fixed
`clone-customer-restore.c` source against the reviewed tooling commit and compiles
it through the canonical queue into a new private `native-preparation-<uuid>`
directory in that workspace. This is local factory tooling, never a distributed
or separately signed helper. It receives only the held source and original
private output-directory descriptors, and creates the fixed `apple-restore.ipsw`
name with `fclonefileat`. Source and destination must be on the same APFS volume;
an existing target or unsupported filesystem rejects without a stream-copy
fallback. The clone gets mode 0600, separate inode admission, bounded native
readback and file/directory fsync. The preparer independently reads and hashes
the entire held clone, then checks a freshly observed 64 GiB Important Usage
capacity requirement immediately before Tart creation. It queries the actual
destination through the exact admitted helper and requires startup Data-volume
identity, internal APFS boot/Data group and container agreement. A separate raw
free-space floor of 16 GiB is checked before output and every two seconds through
the owned compiler, clone, Tart create and identity-setting commands. Unknown
queries or a breached floor abort only the exact invocation’s current child.
The check never assumes shared blocks, subtracts clone savings, allocates
placeholder files or purges storage. Write and ENOSPC errors remain failures.
`restore-staging.json` records the actual source/helper/image pins and leaves
distribution eligibility false. Its closed record links the sole private
`native-preparation-<uuid>` directory, whose exact contents are the mode-0700
`clone-customer-restore` binary and mode-0600 `compiler.json`. Birth and successful
preparation v4 records carry the actual staging-record SHA-256 and the capacity
basis, unchanged 64 GiB requirement, 16 GiB raw floor, actual observations and
signed helper/source record. Capacity observations may differ between snapshots;
identity and policy must agree. Historical v1 staging receipts retain their
original raw-reserve meaning; v2 records retain their exact 32 GiB floor and v3
records retain their exact 28 GiB floor. No historical family is rewritten or
admitted as v4. Birth is written after verified image staging and before
Tart creation; earlier failure partials never qualify for offline admission.
The offline bootstrap holds and verifies all these records and exact directory
contents. It compares the fixed preparation source leaves against both actual
Git snapshots when preparation and offline tooling commits differ. Failure
preserves this exact owned workspace.
Native compilation, clone rejection and factory creation still require actual
focused validation; this source change is not such evidence.

Preparation v4 has a separate `customer-factory-input-v4.schema.json` grammar.
A diagnostic from the fourth fresh restore proved the v3 raw-floor check stopped
the exact owned Tart child: 29,970,194,432 raw bytes were observed against its
30,064,771,072-byte requirement. It recorded 263 stdout bytes, no output overflow,
no captured native stderr and no external interrupt. Earlier attempts without
that exact failing observation remain unclassified. The new 16 GiB reserve is an
explicit preparation-only policy, consistent with ordinary customer headroom;
it is not an Apple minimum or a promise that a restore will fit. The full 64 GiB
native Important Usage admission, continuous raw monitoring and ordinary write
failure handling remain mandatory. Export and first/cold runtime qualification
retain their separate 32 GiB floor.

Both the preparation output and offline input schemas require the fresh central
factory namespace. The native owner and canonical parent checks remain decisive;
a matching path string alone grants no admission.

The offline input additionally requires `workerCompilationReceipt`,
`workerCompilationReceiptSha256` and `workerUnsignedBinary`. The receipt digest
is the independently reviewed original `7317c46799b0efe003717f69a59f7d936a39c86ef0741e7f49a46173fbc225f4`;
its preserved worker source is `50d773a69276c4f04cf6e2b0718bf5bf9066a4bf`.
The closed receipt describes the actual original 434,776-byte unsigned worker;
its output-directory/compiler metadata never selects artifacts. The bootstrap
holds that binary, verifies its original digest, and derives a normalized
Mach-O code-prefix from its actual bytes. The actual signed worker must retain
that prefix and pass strict publisher, hardened-runtime and no-entitlements
admission. Exactly the Swift, native Swift and worker schema leaves must equal
the actual Git blobs at both the original compile commit and current tooling
commit. A changed source stops; do not relabel the original compilation receipt
or silently accept a new compiler output. New compilation evidence requires
another explicit source review. These gates create no native readiness claim.

## Install the offline bootstrap before first boot

Keep the newly created VM stopped. The current `install-customer-factory-offline.py`
v2 path requires a pristine Data volume with no local account, cryptographic user,
SSH host keys, `.AppleSetupDone` or prior enrollment. Do not open the factory in
Tart or complete Setup Assistant first. The historical preparation state
`created-for-operator-setup` means preparation finished; it does not authorize
manual OS setup. The preparer now prints this order explicitly.

Prepare the closed offline input from the exact stopped VM configuration, disk,
NVRAM and birth/preparation receipts. Supply the reviewed signed worker and
public guest agent plus the original worker compiler receipt and unsigned binary.
Run the existing privileged offline installer under the genuine machine queues;
retain all source, signature, native owner and pristine-volume gates. The native
first-boot worker creates the new per-clone account during later enrollment.
Never create or copy a temporary factory account to work around a failed gate.

Only after offline admission, use the reviewed fresh-clone qualification flow to
boot a distinct customer clone and validate its first account, GUI login and
volume ownership. No Apple, model, company, browser-sync or employee account
belongs in the distributable factory. Keep Screen Sharing off and SIP,
authenticated-root and Gatekeeper enabled. Never import stock CI policy,
passwordless-sudo rules or TCC databases.

If an operator has already booted the scratch factory, preserve that attempt and
start a fresh factory from the pinned Apple restore image. Do not remove boot
markers or stale sockets to present an already booted VM as pristine. A native
boot or Setup Assistant screenshot proves neither offline admission nor customer
installer acceptance.

## Distribution remains blocked

The signed first-boot worker and offline installer are separate inputs. Their
presence does not prove a fresh-clone run, interactive login, volume ownership or
customer readiness. There is no export/admission switch in this preparer and no
boolean or caller attestation can turn its preparation receipt into customer
readiness. Its receipt always says `distributionEligible: false`.

Before a future image can be admitted, independently verify:

1. The temporary factory account is removed and all usable bootstrap
   credentials, authorized keys, Keychains, model/browser profiles and identifiers
   are absent from the distributable image. Keep only audited public binaries.
2. A real fresh clone receives an explicit new MAC and serial, per-clone account
   credential and SSH host keys before any customer OAuth copy or app activation.
   Secrets must travel only over bounded private stdin into a reviewed native
   worker, never through argv, environment, logs or a published artifact.
3. Native guest security probes prove SIP, authenticated-root and Gatekeeper
   enabled and Screen Sharing off. The actual RPC agent, source digests, user
   context and first-boot lifecycle must match the reviewed recipe.
4. The native controller can use the scoped guest channel to enroll its fresh
   public SSH key and obtain the regenerated host key, then reuse current strict
   SSH custody and account-copy flows without customer key paste or fingerprint UI.
5. An independent cold-clone/reboot demonstrates the genuine lifecycle. Probe or
   installation receipts alone do not prove OAuth use, native control or readiness.

Enrollment does not prove an interactive GUI session. The fresh account must
reach its own GUI session and satisfy any required native consent without reusing
the removed operator's user-specific permissions. Prove that lifecycle and the
actual browser action separately before admitting a customer image.

Keep runtime provenance/schema integration separate until this artifact and its
actual first-boot proof exist. Preserve existing customer and employee receipts.

## Primary source references

- [Tart 2.32.1 exec](https://raw.githubusercontent.com/openai/tart/2.32.1/Sources/tart/Commands/Exec.swift)
  requires a running guest agent and macOS 14+, and streams stdin with `-i`.
- [Tart 2.32.1 clone](https://raw.githubusercontent.com/openai/tart/2.32.1/Sources/tart/Commands/Clone.swift)
  does not always regenerate the MAC and can automatically prune storage.
- [Tart 2.32.1 set](https://raw.githubusercontent.com/openai/tart/2.32.1/Sources/tart/Commands/Set.swift)
  exposes explicit random MAC and macOS serial generation.
- [Guest-agent RPC interface](https://github.com/openai/tart-guest-agent/blob/main/README.md)
  supports a root LaunchDaemon and fixed command wrapper; the factory must pin
  the reviewed source commit and corresponding binary.
- [Apple VZMacOSRestoreImage](https://developer.apple.com/documentation/virtualization/vzmacosrestoreimage)
  supplies native restore-image compatibility; the existing signed Aglit verifier
  remains the admission gate for local Apple restore bytes.

Historical `f6cca55b69e237f920105c43034601364c198c7c` managed bootstrap
`tart_shell`/`tart_shell_input` shows command/stdin reuse. Its managed permissions,
identity, credentials and profiles are outside this customer recipe.

[Apple recommends Important Usage capacity](https://developer.apple.com/documentation/foundation/checking-volume-storage-capacity)
for user-requested resources. It is advisory and reserves no bytes. A bounded
read-only admission on this Mac on 2026-10-20 observed 265,561,575,910 Important
Usage bytes and 58,888,523,776 raw available bytes with the actual 84,208-byte
signed helper. This admitted only the native capacity query; no VM was created.
Every actual invocation must query capacity again.
