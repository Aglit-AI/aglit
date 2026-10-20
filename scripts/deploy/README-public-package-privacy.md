# Public package privacy admission

Both `host-app` and `desktop-app` GitHub releases use `scan-github-release.py`
before the first draft upload. The independent master-only publication workflow
downloads the exact draft assets and runs the same native inspection again.
Publication requires installer/update-ZIP payload equality, source binding,
checksums and updater equality in addition to privacy admission.

Inspect the bytes actually selected for release, including ASAR entries,
unpacked files, nested ZIP/tar archives, installer extras and blockmaps. The
same private-state path rules apply at every nesting level. Reject embedded
emails, credentials/private keys, developer profile paths, private network
addresses, environment files, private account/profile stores, internal device
registries and workspace/team configuration files. Public vendor bytes require
the existing immutable provenance proof; a vendor filename grants no exemption.
Matches and surrounding private data must never appear in diagnostics.

macOS re-signing can zero the first unused byte of the original Electron
signature allocation. Every remaining padding byte must match the hash-verified
public vendor archive at the same offset. This permits only that single zero,
and the complete signature region remains subject to the private-data scan.
The exact ICU locale-data file is also pinned to the same public Electron
archive. Its unchanged public data does not authorize modified vendor resources
or any application configuration. ReactiveObjC, Squirrel, ShipIt and Mantle
use executable-prefix pins from that same archive, with the existing native
load-command and signature-shape validation. Their actual signing regions are
still scanned.

The desktop API's private-managed-data build plugin redirects its three internal
Pipeline JSON imports to the existing identity-bound runtime loader. With no
independently installed private runtime data, that loader returns empty registry,
workspace and device collections. Customer name, instructions, model and selected
accounts are runtime setup choices and must not come from the build machine.

Source inspection is not a passing artifact receipt. Retain native receipts for
the final installers and update ZIPs, then exercise a fresh customer install on
the original Agle Mac and Eglit Windows host. Verify customer-selected name,
instructions, provider/account and model, a working chat and simple tool action,
reopen persistence, then an actual CD-delivered update preserving those choices.
Preserve the hosts' existing employee identity, agents and work. Never package a
profile populated during acceptance back into a release or factory image.

Follow AGENTS.md: focused syntax/compilation and actual native/product inspection;
no automated test runners or formatting tooling.

Nested Windows members reuse the outer ZIP verifier's filename constraints before
private-name matching: trailing dot/space aliases, reserved names and invalid
characters reject. All container inventories reject case-insensitive member
collisions; ASAR JSON rejects duplicate fields. Keychain directory components
reject even with a trailing slash or descendants. No filename is normalized into
an accepted private name.

A macOS ditto AppleDouble sidecar can itself be named `._app.asar`. Admit only
its bounded version-2 Finder metadata shape with an empty resource fork, and scan
every metadata byte. It does not become an ASAR payload or a vendor exemption.
Private underlying sidecar names still reject. The retained real native Mac guest
archive has 400 sidecars with this exact native shape; only their metadata shape
has been observed so far, not a passing final content/privacy scan.


The native Mac guest archive producer also requires
`scan-public-native-guest.py /absolute/archive.zip mac <actual-source>`. This
read-only native adapter applies the same nested scanner and source binding to
the baseline ZIP, derives a closed hash receipt, and emits no baseline descriptor
on failure. The adapter supports native Windows ZIP inspection too; a separate
Windows baseline producer/installation still needs its normal admission.


Windows Claude2.1.241 uses its own closed Anthropic npm provenance packet,
`public-anthropic-windows-provenance.json`. It is not attributed to Electron.
The two exact physical executable paths are the win32-x64 optional package and
the official wrapper's postinstall copy. Admission requires the complete actual
size/SHA256 tuple, explicit Windows platform and exact source-lock package SRIs.
The packet retains both immutable npm URLs, tarball hashes/SRIs, package metadata
and the wrapper installer script hash from the original public-source proof.
Unknown paths/versions, mismatched bytes and the same paths on Mac do not inherit
this admission. No executable is run, downloaded, normalized or re-signed by this
rule; all other files and normal scanner rules remain unchanged. This is source
classification support, not a passing full-artifact privacy or release receipt.
