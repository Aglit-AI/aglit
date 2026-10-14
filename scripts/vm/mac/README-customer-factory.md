# Clean customer Mac factory prerequisite

This factory build is separate from the frozen `1814` customer app and every
employee VM. The preparer creates a new Apple-IPSW VM in a new private `TART_HOME`.
It never imports an image, finds an employee VM, starts a guest, accepts a password,
copies an account, exports an image, publishes, or issues image readiness.

## Preparation

Review this recipe and its source before executing it. Supply a private mode-0600
JSON input conforming to `customer-factory-input.schema.json`. Its tooling source
must be the full reviewed commit of this checkout. Source artifacts must be canonical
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

After release-owner review, creation must enter the real machine queues once:

Preserve the release owner's current shared `AGLIT_DEPLOY_WORK_DIR` and finite
queue root when they are configured. Do not create a separate machine budget
or substitute environment flags for a real ancestral lease.

```sh
AGLIT_LOW_RESOURCE_SERIALIZE=1 AGLIT_LOW_RESOURCE_NICE=19 node scripts/deploy/with-heavy-deploy-lease.js \
  --label customer-mac-factory --wait-ms 1800000 -- \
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
the entire held clone, then checks a freshly observed 64 GiB reserve immediately
before Tart creation. The initial reserve check does not assume shared blocks.
`restore-staging.json` records the actual source/helper/image pins and leaves
distribution eligibility false. Its closed record links the sole private
`native-preparation-<uuid>` directory, whose exact contents are the mode-0700
`clone-customer-restore` binary and mode-0600 `compiler.json`. Birth and successful
preparation records carry the actual staging-record SHA-256 and agree on every
field except state. Birth is written after verified image staging and before
Tart creation; earlier failure partials never qualify for offline admission.
The offline bootstrap holds and verifies all these records and exact directory
contents. It compares the fixed preparation source leaves against both actual
Git snapshots when preparation and offline tooling commits differ. Failure
preserves this exact owned workspace.
Native compilation, clone rejection and factory creation still require actual
focused validation; this source change is not such evidence.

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

## One-time factory operator prerequisite

The operator must start **only this fresh factory VM**, complete macOS Setup
Assistant and create a temporary local factory account through its native UI.
Enter its credential only inside that VM; do not put it in a command, environment,
input file, recording or distributable image. Do not sign into Apple, model,
company, browser-sync or employee accounts. This is an image-build step, never a
customer setup instruction.

Install a separately reviewed, source/digest-pinned guest agent and first-boot
worker using public artifact inputs only. Configure the guest agent for
`--run-rpc` alone, without clipboard sharing, home mounts or a network RPC listener.
The enrollment channel must be a boot-safe, root-owned LaunchDaemon that operates
before GUI login. A user LaunchAgent alone cannot enroll a clone with no usable
login account. Require a fixed executable wrapper that admits only the exact
reviewed enrollment/status operations and rejects arbitrary root commands,
unsafe execution contexts and terminal input. Require native root identity,
fixed environment/working directory and bounded private nonterminal stdin.
Admit its actual binary and
configuration signatures, root ownership and hardened-runtime policy before use;
the current vendor source capability is not proof of a distributed binary.
Any initial native account or OS permission interaction belongs to this factory
operator phase. Keep Screen Sharing off and SIP, authenticated-root and Gatekeeper
enabled. Never import stock CI policy, passwordless-sudo rules or TCC databases.

## Distribution remains blocked

The reviewed first-boot rotation worker and fresh-clone proof do not yet exist.
There is no export/admission switch in this preparer and no boolean or caller
attestation can turn its preparation receipt into customer readiness. Its receipt
always says `distributionEligible: false`.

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
