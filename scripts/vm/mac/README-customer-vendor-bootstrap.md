# Fresh vendor image: local customer bootstrap

The historical vendor-consumer sections describe the separate Developer ID/Tart
path. Current Mac Store provisioning imports its pinned OCI disk through the
native Virtualization engine; it does not install or invoke Tart. The
[native 128 GB template procedure](#native-128-gb-template-production) below is
build-only Apple tooling and adds no Tart runtime or producer fallback.

The customer Host downloads an immutable official Cirrus **base** image into its
own private Tart home and bootstraps it locally on the original Mac. No Aglit
factory, employee image, factory export, root host installation or image
publication is involved. The Host verifies the actual pulled manifest digest,
randomizes MAC and serial before the first headless boot, and retains the exact
owned lifetime and private control socket. Existing employee Tart homes are never
used. A vendor image receipt and its native owner binding have a separate family
from historical Apple-IPSW and Aglit factory receipts.

The official base includes a GUI admin account, automatic login, Tart guest RPC,
developer tools and vendor CI permission defaults. It is not an untouched Apple
installation. The fixed local RPC runs attached, without a TTY, and carries the
closed nine-field request through a private stdin pipe. The password never enters
arguments, environment, host logs, public metadata or a request file. The public
helper is staged through a read-only share, copied to its fixed root-owned guest
path, verified, and executed with the vendor's existing guest-local sudo. This
does not request or grant control of the physical Mac.

`customer-vendor-bootstrap.schema.json` defines the request, actual enrollment
receipt and signed native build packet. The helper preserves the existing admin
account and correlates its directory GUID with an explicit native APFS volume
owner result. It verifies the public vendor password, changes the login keychain
and account password through native APIs, verifies the new password and preserves
automatic GUI login with the rotated native credential. It generates a new SSH
host key and admits only the owner's public key. A dedicated guest SSH service
uses key-only authentication; vendor SSH and Screen Sharing services are disabled,
and Gatekeeper is enabled and verified. No account is copied or deleted and no TCC
database is patched. The existing vendor TCC defaults do not establish permission
for the installed OpenAI apps.

Login-keychain rotation uses the exact Security.framework native entry point
used by Apple's `security set-keychain-password` implementation. Public Swift
headers omit that entry point; the helper resolves the fixed Apple framework and
typed C symbol before mutation. Unsupported systems reject without a command-line
password fallback, keychain reset or deleted account. This compatibility still
requires the actual downloaded guest to pass bootstrap and a cold restart.

A root-private pending marker precedes mutation. Failure preserves that guest and
the pending marker; it cannot be retried as a fresh bootstrap or silently replaced.
The successful public receipt binds the actual guest MAC, serial, native UUID,
existing admin UID/GUID, verified volume owner and newly generated SSH key. It
leaves runtime readiness, model-account copy and native permissions false. First
SSH uses the exact host key returned over the owned local RPC. Native cold reboot,
the real Codex login and browser/computer-use acceptance remain product checks.

`produce-customer-vendor-bootstrap.py --input <private-input>` defaults to a plan.
The explicit produce form is `--produce
--confirm-reviewed-vendor-bootstrap-producer`; flags do not replace native queue,
source, compiler and signing admission. The producer never executes the helper or
starts a VM. It supports the original admitted physical or virtual Apple Silicon
build Mac and its root-owned Apple Xcode or Command Line Tools compiler. It freezes all
source/import bytes, maps task source paths to a neutral compilation prefix,
signs a new flat hardened helper with no entitlements and verifies its relocated
signature. `AglitVendorBootstrap.bundle` is a signed resource-only packet containing
the helper, its native manifest and the genuine compilation receipt. Packaging
verifies the sealed packet before extracting the fixed helper/manifest resources;
a caller-created JSON manifest is not signing or source authority.

For a dedicated Developer ID keychain, use the closed `aglit-customer-vendor-bootstrap-producer-input-v2` input with `signingKeychain` pointing to the build account’s existing `~/Library/Keychains/aglit-desktop-developer-id.keychain-db`. Prepare that keychain through the normal GUI-session signing helper; the producer selects it explicitly and preserves the global search list. Job output remains under that account’s Pipeline artifacts directory. Source, native queue, compiler signature, file custody and publisher checks remain required.

Primary references: [Tart's pinned attached Exec implementation](https://github.com/cirruslabs/tart/blob/2.32.1/Sources/tart/Commands/Exec.swift),
[official vendor base recipe](https://github.com/cirruslabs/macos-image-templates/blob/main/templates/base.pkr.hcl),
[vendor account/automatic-login recipe](https://github.com/cirruslabs/macos-image-templates/blob/main/templates/vanilla-tahoe.pkr.hcl),
and [native OpenDirectory password change](https://developer.apple.com/documentation/opendirectory/odrecord/changepassword(_:topassword:)).
Apple's [Security tool implementation](https://github.com/apple-oss-distributions/SecurityTool/blob/main/keychain_set_settings.c)
and [native ABI declaration](https://github.com/apple-oss-distributions/Security/blob/main/OSX/libsecurity_keychain/lib/SecKeychainPriv.h)
describe the keychain rotation call.

## Native 128 GB template production

The retained factory qualification image uses **128,000,000,000 bytes** of virtual
disk capacity for development. The Host resource preference defaults to 64 GB.
The existing catalog remains unchanged until a real image qualifies;
its current 50 GB images and all already-enrolled VMs retain their original
identity, partitions and data. Changing a catalog number or enlarging an ASIF
file does not enlarge the main APFS filesystem behind its trailing Recovery
partition. Never resize or remove that Recovery partition to manufacture proof.

The build-only `customer-native-template-producer.swift` uses Apple's
`VZMacOSInstaller` with a **new blank 128 GB ASIF disk created before installing
macOS**. It has no Tart dependency, imports no employee/template disk and never
boots an existing VM. Supply an already downloaded, independently reviewed Apple
macOS Tahoe 26 IPSW. The producer fixes the guest major version at 26;
`VZMacOSRestoreImage` checks host compatibility and the Apple installer performs
installation. The producer leaves the new machine stopped,
then attaches only that new disk read-only to inspect GPT and APFS. It requires:

- Exactly 128 GB of guest-visible logical disk capacity.
- One main APFS container of at least 100 GB, with System and Data volumes and at
  least 64 GB free immediately after Apple installation.
- A separate, preserved Recovery partition; no partition move/resize operation.
- Hashes of the actual stopped disk, auxiliary storage, configuration and source
  IPSW. The receipt remains `bootstrapQualified:false`, `runtimeReady:false` and
  `distributionEligible:false`.

Compile the producer once on the original developer Mac and sign it through the
existing Keychain/GUI signing workflow. Do not export keys or install it in a
customer Host. The producer is factory tooling; customer App Store apps continue
using their admitted sandbox/native engine and immutable catalog.

```sh
xcrun swiftc -O -target arm64-apple-macos26.0 \
  scripts/vm/mac/customer-native-template-producer.swift \
  -o /absolute/owned-tools/customer-native-template-producer
codesign --force --options runtime --timestamp \
  --identifier ai.aglit.customer.native-template-producer-v1 \
  --entitlements scripts/vm/mac/customer-native-template.entitlements.plist \
  --sign 'Developer ID Application: Aglit AI, Inc. (8DVJD3J343)' \
  /absolute/owned-tools/customer-native-template-producer
```

Create a private mode-0600 input matching `customer-native-template.schema.json`
`$defs.input`, including the actual helper hash and IPSW size/hash. The output must
be a new `aglit-native-mac-template-<UUID>` directly inside the existing private
`~/.aglit-ai/purgeable-artifacts` directory. The source-fixed capacity is 128 GB;
the input cannot choose a different size or adopt an existing destination.

```sh
node scripts/vm/mac/prepare-customer-native-template.cjs --input /absolute/private-input.json
node scripts/vm/mac/prepare-customer-native-template.cjs --input /absolute/private-input.json --create
```

The first command prints a plan only. The second verifies the virtualization-only
signed helper and full IPSW digest, then joins the native installation. Preserve
partial output on failure. Cancellation uses `VZMacOSInstaller.progress.cancel()`
and waits for its completion; never force-stop a VM during Apple installation.
The initial capacity guard requires a 64 GB installation allocation budget plus
a 10 GB physical-host reserve, checked through both Important Usage capacity and
`statfs` available bytes. The 128 GB ASIF disk is sparse: its guest-visible size
is not a requirement to reserve 128 GB of physical storage. The initial budget
does not guarantee the installation will fit; the existing two-second installer
watch cancels and joins installation if physical free space falls below the 10 GB
reserve, preserving partial output for owned recovery. Qualification still
requires the full 128 GB virtual disk and at least 64 GB free in its main guest
APFS container. This factory guard changes no catalog, existing VM capacity or
customer Host admission.

### Visible first boot and one cold restart

The factory-only `customer-native-template-first-boot.swift` opens the original
capacity-qualified template in a visible `VZVirtualMachineView`. It rechecks the
private template namespace, capacity receipt, full disk/NVRAM hashes and unchanged
configuration, then reuses its hardware model, machine identifier, MAC, CPU and
memory. It performs no clicks, credential entry, permission changes or bootstrap.

Compile and sign this separate helper through the existing developer Keychain
workflow, using the producer's virtualization-only entitlements and identifier
`ai.aglit.customer.native-template-first-boot-v1`:

```sh
xcrun swiftc -O -target arm64-apple-macos26.0 \
  scripts/vm/mac/customer-native-template-first-boot.swift \
  -o /absolute/owned-tools/customer-native-template-first-boot
/absolute/owned-tools/customer-native-template-first-boot --template /absolute/private/aglit-native-mac-template-UUID
/absolute/owned-tools/customer-native-template-first-boot --cold-restart --template /absolute/private/aglit-native-mac-template-UUID
```

Run under the existing logged-in GUI account and retain its Terminal/owned parent
for the whole session. Complete the normal macOS Setup Assistant directly in the
visible guest. Closing the window, quitting or cancelling requests guest OS
shutdown; only a positive native stopped event permits final hashes and exit.
An uncertain stop preserves the helper and files; use the guest's normal Shut
Down menu or the existing recovery procedure, never a force-stop or RAM-state
removal. Hash verification can take time before the window appears.

The first pass writes exclusive `firstboot-started.json` and, only after confirmed
stop, `firstboot-stopped.json`. The explicit second pass binds that receipt and
uses separate `cold-restart-started.json`/`cold-restart-stopped.json`. An incomplete
attempt or repeated completed pass is refused; there is no reset or general VM
launcher. The small stopped receipts bind the original capacity/configuration,
initial and current disk/NVRAM hashes, helper PID and native process birth. Their
bootstrap, runtime readiness and distribution flags remain false: merely showing
or restarting a guest does not qualify its account, Desktop, tools or audio.

`capacity.json` is **filesystem capacity proof**, not a catalog publication gate.
A pristine Apple installation lacks the existing vendor admin/auto-login and
guest RPC/bootstrap environment. Before admitting an image for new customer VMs,
qualify the actual native first boot/account setup, original-owner bootstrap,
normal cold restart, Desktop installation/update peak, inference, computer tools
and audio. Package its stopped disk/config/NVRAM into the existing verified image
format and independently verify its compressed/uncompressed layer hashes. Review
the exact repository/source and immutable digest through the closed catalog
admission path; the present parser admits only its reviewed vendor repositories.
Do not add an arbitrary registry, runtime flag or an unqualified placeholder digest.
Only then update `customer-mac-vendor-image-catalog.json`, its native compiled
pins and the default for **future** creations. Existing records keep their pinned
image digest. Packaging/upload success alone does not establish usable 128 GB
APFS capacity or product readiness.

Apple references: [VZMacOSInstaller installation](https://developer.apple.com/documentation/virtualization/installing-macos-on-a-virtual-machine),
[VZ disk image storage](https://developer.apple.com/documentation/virtualization/vzdiskimagestoragedeviceattachment),
and [DiskImageKit filesystem boundary](https://developer.apple.com/documentation/DiskImageKit).

### Finalization and retained templates

Apple installation success may leave the producer-owned VM running. Finalization
stops that VM through `VZVirtualMachine.stop`, joins the stopped state, and releases
its writable attachment before capacity inspection. Cancellation after installation
still joins shutdown, preserves the image, and does not produce a success receipt.
Shutdown failure or its sixty-second deadline preserves the exact output.

Do not reinstall a completed retained template just to reach capacity inspection.
Use a private input matching `$defs.retainedInput` and run:

```sh
node scripts/vm/mac/prepare-customer-native-template.cjs --input /absolute/retained-input.json --qualify-retained
```

This separate operation requires the original stopped template's full disk,
configuration and auxiliary-storage hashes, its reviewed restore size/hash/build,
and the current signed producer hash. It admits only the three pristine template
files, takes the original configuration lock, and attaches the disk read-only.
It never boots the template, installs macOS, resizes partitions or adopts an
employee guest. The existing helper signature and entitlement checks still apply.
Its capacity receipt leaves bootstrap, runtime and distribution eligibility false;
first boot, cold reopen and actual customer setup remain separate gates.

### Resizing an enrolled original Mac

Agent Settings → Virtual machine and the canonical `p1_vm` tool expose the same
grow-only request. The minimum increase is 1 decimal GB, up to 1024 GB. The
original enrolled guest must be running for identity, root-volume and existing
noninteractive administrator checks. Queueing is admission; a full macOS shutdown
and subsequent Host start apply the change. Suspension preserves the old size.

App Sandbox rejects DiskImages device attachment, including image-only resize.
The Host therefore uses file I/O on its stopped original ASIF disk, preserving an
APFS clone and a durable operation journal. The admitted standalone ASIF v1
profile has 512-byte sectors, 1 MiB chunks and metadata chunk `0xffffffff`.
Unknown layouts fail before mutation. Appending replacement chunks and a new
directory permits overlapping 1 GB Recovery moves without overwriting their
source. The original APFS data mapping remains unchanged during this phase.

The same enrolled guest then grows its root APFS container through its existing
pinned SSH identity and existing administrator authority. A root-owned journal
prevents replay after a lost SSH reply. The Host requests guest OS shutdown,
joins that exact native VM's stopped event, verifies Recovery's full checksum,
all original volume identities and the pinned backup, then starts normally.
An uncertain filesystem operation holds for read-only qualification. Never
force-stop the engine, delete saved RAM or run a second filesystem mutation to
turn an uncertain result into success. Retain all original recovery copies.

Apple's `resizeContainer` may report an error after capacity has changed. Keep
that operation in `filesystem-started`; an explicit app Retry only observes the
original guest and qualifies the expected geometry and identities. It never
replays the native resize command. Mike's 128 → 129 GB qualification exercised
this recovery path, followed by OS shutdown, offline verification and commit.
