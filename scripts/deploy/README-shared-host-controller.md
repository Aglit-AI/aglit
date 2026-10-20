# Shared host controller installation and Pipeline updates

The native adapters install admitted signed host artifacts. The ordinary customer
flavor retains full fresh-VM resources; the explicit managed-existing-vm flavor
requires existing native enrollment and cannot be a public customer download.
Adapters never publish, build, set up a VM, stop a guest, import accounts, or
change enrollment. Missing installer bytes or failed admission is a blocker.

On an Apple silicon Mac, no Node, Python or Command Line Tools are needed:

```sh
/bin/sh install-shared-host-controller.sh \
  --installer /absolute/Aglit.Customer-VERSION-mac-arm64.dmg \
  --manifest /absolute/customer-installer.json \
  --source REVIEWED_40_HEX_COMMIT --sha256 REVIEWED_64_HEX_DIGEST
```

The default destination is `~/Applications/Aglit AI.app`. `--target` also accepts
`/Applications/Aglit AI.app` with existing write permission. The installer verifies
customer manifest fields, exact DMG bytes, actual thin-controller entry/source,
Apple publisher, and notarized Gatekeeper admission before replacing an app.
An adopted controller with the native update handoff detaches its owned viewer
and tunnel before exiting, preserving its original VM. The adapter checks the
actual process owner/executable/source and waits for real process exit. Legacy,
unadopted or unknown running apps still block instead of invoking unsafe quit
handlers. No force-kill fallback exists.
After successful installed publisher/source admission and native handoff, the
Mac adapter retires only inactive app bytes in its own fresh private stage. No
inactive app copy is retained for rollback: a rollback is a new deployment. It
checks complete native arguments, cwd, open and mapped references, freezes exact
file/link bytes and native flags, creation time, xattrs and ACLs, and uses bounded
held directory/file descriptors with durable per-entry unlink intent. It never
follows an app symlink, crosses a nested native filesystem or adopts an older
stage. The mounted-app size census is read-only and accepts its native ownership;
destructive retirement requires the original owned app on its fresh stage device. An active old VM/helper, unknown
entry, changed bytes/metadata or unavailable native primitive defers cleanup and
preserves custody; the already successful installation remains successful. A
small completed receipt records successful retirement. Interrupted or deferred
custody requires exact operator reconciliation; the next install does not replay
or broadly remove it. Host profiles and existing VM files are never installed over.

Before staging and immediately before copying the mounted admitted app, Mac
requires 10 GB currently free plus the actual input/app payload allowance and
512 MiB for control and mount overhead. This is an admission observation, not a
reservation or prediction of later free space. One atomic owner-only lease per
Applications parent serializes allocating admission, staging, handoff and cleanup.
Its exact receipt binds the original native owner and directory identity; unknown,
partial or stale leases require reconciliation and are never automatically removed.
Verification skips this allocation lease. Two existing candidate/previous
app payloads block another install with a reconciliation diagnostic; small control
records and completed receipts do not count as retained app payloads. These guards
bound repeated unresolved stages without treating unknown data as disposable.

Windows uses `install-shared-host-controller.ps1 -Installer <EXE> -Manifest <JSON>
-Source <SHA> -Sha256 <DIGEST> -AllowUnsignedWindows`, only under the existing
explicit unsigned policy. It invokes that same per-user NSIS installer and checks the installed controller
entry. Inactive old app payloads are eligible for retirement after successful
admission under the same zero rollback-copy policy. It does not
change group membership, obtain a guest password, or enable a hypervisor.

For existing managed hosts, optional expected-device/public-key arguments require
an already administrator-enrolled original host before any installation. This is
an additional preserving check on the same installer, not device authorization
inferred from a caller-supplied ID. Existing SSH/OS and Pipeline authorization
remain required. Both adapters reject missing or changed original enrollment.
Windows checks the original Hyper-V power state; Mac checks the original Tart
configuration digest. Neither check proves live desktop or model readiness.

Native receipt flags explicitly leave `desktopVerified` and `modelAccountsVerified`
false. Installing host-controller source is separate from updating guest runtime
source; Pipeline must retain independently observed guest inventory.

## Pipeline binding and immutable admission

The existing authenticated Build/Canary/Promote path selects the explicit
`deploymentTarget: "host-controller"` contract. Existing disabled switches,
production workflow and post-canary QA gates remain authoritative. An omitted
target continues to deploy guest desktop artifacts as before.

Runner configuration `hostControllerProducers` connects Build to the ordinary
customer producer. Its closed entries use `pipeline-host-producer.schema.json`:
exact `sourceCommit`, native `platform`, allowed original `deviceIds`, and pinned
public `inputs` (`path` and `sha256`). Mac additionally requires the existing
public `publisherIdentity` and Keychain `notaryProfile` name. Credentials never
belong in this configuration. The native producer requires qualified factory,
restore helper, guest baseline and fleet exclusions; it cannot generate those
qualification results from flags. Windows requires its actual baseline/archive
and the existing explicit unsigned policy. Mixed-platform target sets require
separate native builds.

Build uses an exclusive persistent host-app source lane, frozen dependencies
filtered to host-app, the ordinary controller compiler and customer builder, and
the ordinary Mac DMG packager. It records compilation, packaging, total time and
actual installer bytes. Mac signing, notarization and Gatekeeper remain required.
Failed outputs are preserved; no guest or host is changed by Build. A configured
producer takes precedence over pre-produced bindings and fails closed rather than
silently falling back to an older installer. Deployment continues to consume only
the sealed ordinary installer. Routine VM runtime updates use their separate path
and do not rebuild the host.

For already-produced ordinary artifacts, `hostControllerUpdates` contains
bindings using `pipeline-host-controller-update.schema.json`. Each binding has
`kind`, an operator label `releaseId`, `sourceCommit`, authorized original
`deviceIds`, and `installers.mac`/`installers.win` with absolute `manifestPath`,
`manifestSha256` and `installerPath`. Build requires exactly one matching binding;
inputs must already be produced by the ordinary customer installer builders.
This adapter admits and retains those bytes; it does not manufacture a successful
compilation or signing receipt when producer outputs are unavailable.

Build retains private immutable installer copies and seals the full configured
allowed target set under its actual Pipeline job ID. Canary/Promote rechecks that
sealed receipt against the authenticated release digest, then delivers the same
installer and native adapter to each device's original registered physical host
using existing SSH trust. No guest credential, OAuth material or repository token
is transferred. No repository checkout is installed on customer or employee hosts.

Host completion uses independently bound `hostControllerReceipts`; it emits no
invented guest generation. Every host gets a fresh, read-only installed admission
after serial installation so early receipts do not age out of the freshness gate.
Original native install receipts remain in private runner state. Existing guest
sanity checks run independently. Host rollback/reconciliation is not substituted
with guest rollback or permission-reset operations.

For a direct guest SSH connection (`transport: "ssh"` with `guestDns`), configure
`devices[deviceId].physicalHostSshUser` to the existing enrolled physical-host
account. This is separate from the guest's `sshUser`. Host delivery refuses to
infer it from the guest account. The original registered physical host and VM
bindings remain mandatory; this field grants no SSH access or new host assignment.

The Mac adapter also preserves the administrator-pinned `vmDirectory` and verifies
that the original Tart alias still resolves to that canonical directory, allowing
legitimate UID-owned Tart symlinks without accepting alias replacement.

## Authenticated native update handoff

The installed controller publishes a private ephemeral owner descriptor in its
protected `Aglit Customer Host` profile. Mac uses an owner-only Unix socket;
Windows uses a local-only protected named pipe with an exactly owned native
broker. The installer independently checks the actual installed main process,
its native owner/executable/source, and the socket or broker identity before
sending the private capability. That capability never goes into command-line
arguments, exported environment, logs or acknowledgement receipts.

The only request is the closed `prepare-update` operation bound to installed
source, instance and a fresh request ID. Only an adopted managed controller may
acknowledge completed viewer/tunnel detach. The native adapters then wait for the
actual main process and owned viewer/broker children to settle before replacing
application bytes. Old or unsupported apps remain blocked. Mac needs no Node,
Python or developer tools for this handshake; Windows uses native .NET pipes.

After host installation Pipeline independently observes that the original guest
supervisor, active generation, source and runtime PID remain unchanged, retains
that preserving evidence privately, and leaves ordinary guest inventory/QA
ownership untouched. Installed host source is never reported as guest source.

## Existing enrolled VM artifact

Pipeline may explicitly select protected `buildFlavor: "managed-existing-vm"`
on a host producer or preproduced update binding. Its `inputs` is empty: it
builds the same host controller and VM control capabilities without fresh-VM
factory, restore or baseline resources. Mac retains Developer ID signing,
notarization and Gatekeeper admission; Windows requires an actual pinned signer,
never the legacy unsigned policy. The signed installed entry carries this flavor
and refuses to start without the existing administrator-enrolled original VM.
It neither creates a new VM nor changes enrollment or guest runtime.

These private artifacts use `aglit-managed-host-installer` and `Aglit.Managed-`
filenames. The sealed Pipeline release binds the flavor, source and original
targets; native installation requires matching enrollment and signed entry.
Ordinary customer download manifests continue to require
`aglit-customer-installer` and `Aglit.Customer-`, so this flavor cannot substitute
for a public customer release. Omitted flavor retains the full qualified factory
path. Missing factory qualification remains a blocker for fresh customer setup.
A successful build or installation still requires actual original VM control
acceptance; it does not prove frames, clicks, typing or native prompts.
