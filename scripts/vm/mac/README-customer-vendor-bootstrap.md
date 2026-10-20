# Fresh vendor image: local customer bootstrap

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
starts a VM. It observes the original build VM's Apple compiler, freezes all
source/import bytes, maps task source paths to a neutral compilation prefix,
signs a new flat hardened helper with no entitlements and verifies its relocated
signature. `AglitVendorBootstrap.bundle` is a signed resource-only packet containing
the helper, its native manifest and the genuine compilation receipt. Packaging
verifies the sealed packet before extracting the fixed helper/manifest resources;
a caller-created JSON manifest is not signing or source authority.

Primary references: [Tart's pinned attached Exec implementation](https://github.com/cirruslabs/tart/blob/2.32.1/Sources/tart/Commands/Exec.swift),
[official vendor base recipe](https://github.com/cirruslabs/macos-image-templates/blob/main/templates/base.pkr.hcl),
[vendor account/automatic-login recipe](https://github.com/cirruslabs/macos-image-templates/blob/main/templates/vanilla-tahoe.pkr.hcl),
and [native OpenDirectory password change](https://developer.apple.com/documentation/opendirectory/odrecord/changepassword(_:topassword:)).
Apple's [Security tool implementation](https://github.com/apple-oss-distributions/SecurityTool/blob/main/keychain_set_settings.c)
and [native ABI declaration](https://github.com/apple-oss-distributions/Security/blob/main/OSX/libsecurity_keychain/lib/SecKeychainPriv.h)
describe the keychain rotation call.
