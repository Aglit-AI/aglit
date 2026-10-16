# Shared host controller installation and Pipeline updates

The native adapters install the ordinary customer artifact, not a separate managed
package. They never publish, build, set up a VM, stop a guest, import accounts, or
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
A running target app blocks the update rather than invoking an old quit handler
that could stop its guest. Save work and close the host viewer before retrying.
The old application stays in the retained `.aglit-host-install.*` directory for
rollback review. Host profiles and existing VM files are never installed over.

Windows uses `install-shared-host-controller.ps1 -Installer <EXE> -Manifest <JSON>
-Source <SHA> -Sha256 <DIGEST> -AllowUnsignedWindows`, only under the existing
explicit unsigned policy. It invokes that same per-user NSIS installer, retains
old application bytes, and checks the installed controller entry. It does not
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

Runner configuration `hostControllerUpdates` contains source-only producer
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

The Mac adapter also preserves the administrator-pinned `vmDirectory` and verifies
that the original Tart alias still resolves to that canonical directory, allowing
legitimate UID-owned Tart symlinks without accepting alias replacement.
