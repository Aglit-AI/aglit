# Never-first-boot customer Mac bootstrap

These new v2 sources are a native prototype prerequisite, separate from the frozen
1814 app, legacy 93ea worker/payload, and every employee image. No factory operator
account is created. The original dedicated Apple-IPSW factory must remain stopped
after restoration. The offline command installs public bootstrap files only on
that image's Data volume; it never starts a guest, signs a binary, creates a user,
copies an AI account, exports, publishes, or admits an image.

The three entry points are:

- `customer-factory-offline-bootstrap.schema.json` and
  `install-customer-factory-offline.py`: exact public inputs, plan output and
  offline installation receipt.
- `customer-guest-pristine-enrollment.schema.json`: separate, closed v2 request,
  identity challenge, account receipt and factory manifest contracts.
- `customer-guest-pristine-enrollment.swift` plus its matching `-native.swift`:
  the new compiled root RPC wrapper. Compile this pair, not either legacy source.

## Public preparation and privileged installation

Create one new factory through the existing reviewed Apple-IPSW preparer on the
explicitly authorized original Apple Silicon Mac. Do not open its VM window or
complete Setup Assistant. Its old `created-for-operator-setup` receipt describes
creation only; this new path does not perform that operator step. Preserve the
exact original `factory-birth.json`, `factory-preparation.json`, private Tart
home, disk, configuration and NVRAM. Any previous offline output, suspended state,
socket, additional VM or other unexpected entry rejects.

The release owner must compile the new Swift pair against the actual Apple SDK,
with `-parse-as-library`, target `arm64-apple-macos14.0`, and a private output/module
cache through the real finite queue. Sign the resulting `customer-guest-enrollment`
binary with the existing full Aglit Developer ID identity, hardened runtime and
no entitlements. Retain an actual compilation/signing record binding the reviewed
three source/schema hashes and final signed binary hash. A supplied hash or commit
alone does not prove how a binary was compiled.

Use the exact official guest-agent v0.15.0 bytes at source
`26268c6d77d1c1059cd4a0fb88ae170c64cd2d9a`, signed with that same identity. The
offline installer preserves the legacy preparer's independent per-architecture
Mach-O code-prefix checks, strict native signatures, hardened-runtime checks and
no-entitlements policy. It never executes either supplied binary. No account,
credential, URL, device, mountpoint or arbitrary command is an input.

Stage the exact public JSON input outside the factory directory, mode 0600 and
owned by the native user invoking the command. For privileged execution it must
be root-owned. Fill every digest from independently admitted actual bytes; do not
use placeholders. `workerSourceCommit` and `toolingSourceCommit` are the same full
reviewed clean commit. The factory directory must belong to its original native
user in that user's private `~/.aglit-ai/builds/customer-mac-factory/<UUID>` tree.

Default invocation validates only the closed public configuration and returns a
separate `plan-only` shape. It performs no native command or mount:

```sh
/usr/bin/python3 -I -S scripts/vm/mac/install-customer-factory-offline.py \
  --input /absolute/owned-public-input.json
```

Installation requires explicit native root authority, the genuine heavy and
finite ancestor leases, actual priority 19, immutable reviewed launcher bytes,
and exact source/artifact/input custody. Use absolute launcher paths so native
ancestry can identify the real source entry points. Preserve the release owner's
existing `AGLIT_DEPLOY_WORK_DIR`, `AGLIT_LOW_RESOURCE_LOCK_ROOT` and `TMPDIR`; never
invent a different machine budget or a lease file. Privilege elevation must
preserve only the public queue variables required by the reviewed launchers:

```text
AGLIT_LOW_RESOURCE_ACTIVE
AGLIT_LOW_RESOURCE_LEASE_HELD
AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID
AGLIT_DEPLOY_WORK_DIR
AGLIT_LOW_RESOURCE_LOCK_ROOT
TMPDIR
```

Run the final fixed command under those actual queues, with native privilege
approval outside any recording. Do not provide a password to argv, environment,
input JSON or a regular file:

```sh
/usr/bin/python3 -I -S /absolute/reviewed-checkout/scripts/vm/mac/install-customer-factory-offline.py \
  --input /absolute/root-owned-public-input.json \
  --install --confirm-pristine-data-bootstrap
```

Git admits only the already-custodied source directory with per-command
`safe.directory`; it changes no global trust setting and reads no user/global
Git configuration. The original factory user remains the custody owner; IDs in
input do not grant native privilege or access to another device.

## Offline effects and interruption

Tart 2.32.1's default raw VM disk is
`<private TART_HOME>/vms/<new factory>/disk.img`. The installer takes the same
whole-file POSIX record lock on `config.json` used by Tart's `PIDLock`, preserving
one deduplicated writable descriptor through detach. BSD `flock` is not a substitute.
Disk, config, NVRAM and creation-receipt hashes must match before attachment.

Native `hdiutil attach -nomount` returns the exact owned GUID-partition device.
Only its unique main `Apple_APFS` store is enumerated. A unique Data/System volume
group is required; only Data is mounted, at a fresh private mountpoint with
ownership honored. System, Preboot, Recovery, host volumes, Sharing settings,
SIP, authenticated root, Gatekeeper and TCC are never written. Native crypto-user
output must report zero; unknown formats reject. OD record contents, credentials
and profiles are never read. Offline checks inspect only expected system record
names/metadata; the boot worker independently checks actual native UIDs.

All new file writes are exclusive and descriptor-relative below the held Data
root. New directories/files get explicit root/wheel ownership and permissions;
existing parent permissions are preserved. The new fixed SSH policy is
`/private/etc/ssh/aglit_customer_sshd_config`; Apple's existing policy is untouched.
The root guest-agent daemon auto-loads on cold boot. The separate
`ai.aglit.customer-ssh` daemon is initially disabled and runs Apple's `sshd` with
only that fixed key-only policy. No operator password or original SSH backup is
stored in the image.

Before normal detach, every written public file is rehashed and verified. The
owned device's native media identity is rechecked before unmount/detach. Known
mounts/devices receive bounded cleanup on error and SIGINT/SIGTERM/SIGHUP. An
unparseable native attach, abrupt kill or failed cleanup can leave attachment
state unknown; the exact disk and new pending output are preserved, and only its
owner may recover it in place. There is no automatic rollback, deletion, adoption
or retry. No failed or prepared receipt authorizes a clone, account copy or runtime.

## First clone and account

The original factory stays unbooted. A future reviewed controller must prove its
own clone and private Tart socket custody, independently compare the original
and new serialized VZ machine-identifier bytes/config hashes, and explicitly
randomize MAC and VZ identifier before cold boot. The current app has no such
factory consumer yet. A worker's echoed digest is public binding context, not
proof that the host randomized anything.

The fixed attached command remains:

```text
tart exec -i <owned fresh clone> /usr/local/libexec/aglit-customer/customer-guest-enrollment --enroll
```

`identify` accepts exactly the public schema fields, no password, key or expected
serial. Native root parent/group, private FIFO, signed artifacts, fixed daemon,
VirtualMac identity, expected MAC, pristine account/home/host-key/marker absence,
zero crypto users and native security all have to pass. It returns the actual
native serial with fresh nonce/provenance and readiness false. The host must check
the genuine attached exit and exact owned-channel bindings, then send a new
`enroll` request with that observed serial.

Each clone needs a new native-CSPRNG UUID, nonce, ED25519 client key and 64-character
credential. Send credential JSON only through the bounded private non-TTY pipe;
never a regular request file, command, environment or recording. The worker
creates and verifies the first local UID501 account, new home/client key and new
ED25519 host key. Exact policy bytes, hashes and daemon configuration are checked
before enrollment; native effective `sshd` policy is checked only after the host
key exists, because Apple's `sshd -T` rejects a missing host key. Only then does it enable/bootstrap its own fixed guest SSH
service and create the root `.AppleSetupDone` marker. It changes no host Sharing
setting and uses no `systemsetup -setremotelogin` or Full Disk Access workaround.

The marker is a native implementation transition, not proof of completed Setup
Assistant, a working GUI, SecureToken, volume ownership or cold-reboot behavior.
All those receipt fields remain false. `status` rechecks the same account, marker,
SSH keys, provenance and security; it does not accept or reverify a password.

```mermaid
sequenceDiagram
  participant Build as Authorized build owner
  participant Data as Owned unbooted Data volume
  participant Host as Future native controller
  participant Boot as Signed root RPC gate
  Build->>Data: Verify pristine image and install public bootstrap only
  Build->>Data: Unmount/detach; preserve original factory unbooted
  Host->>Host: Own clone; new MAC/VZ identity and private credentials
  Host->>Boot: Cold boot and public identify challenge
  Boot-->>Host: Native identity and security; readiness false
  Host->>Boot: Exact bound enrollment over private pipe
  Boot-->>Host: First account, host key and fixed guest SSH receipt
  Host->>Host: Strict SSH pin; actual GUI/token/reboot and browser proof
```

Compilation, native signed-artifact admission, boot RPC behavior, native output
formats, first GUI/token/volume ownership and cold reboot have not been validated
by this source change. OAuth reuse, vendor Chrome/Codex permission/extension setup,
successful model response and an actual AI browser action remain separate required
acceptance. Retain the existing consumer guards until those native outcomes pass.

Source validation covered JSON parsing and Python AST syntax only. One bounded
native `sshd -T` observation used a new public config pointing to a nonexistent
owned key; it rejected with no host keys. It read no actual SSH key or user config
and does not establish guest enrollment, GUI, token or runtime readiness.

Primary references: [Tart disk layout](https://raw.githubusercontent.com/openai/tart/2.32.1/Sources/tart/VMDirectory.swift),
[Tart POSIX PID lock](https://raw.githubusercontent.com/openai/tart/2.32.1/Sources/tart/PIDLock.swift),
[Tart identity generation](https://raw.githubusercontent.com/openai/tart/2.32.1/Sources/tart/Commands/Set.swift),
[Apple token/volume ownership](https://support.apple.com/guide/deployment/use-secure-and-bootstrap-tokens-dep24dbdcf9e/web).
