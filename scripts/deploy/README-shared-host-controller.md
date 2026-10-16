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
