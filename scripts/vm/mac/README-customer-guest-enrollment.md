# Customer Mac guest enrollment worker

This is new factory-only source, separate from the frozen `1814` installer and
every employee VM. It does not admit an image for distribution, start a guest,
enable Screen Sharing, weaken macOS security, import an account or activate Aglit.
The existing factory preparer remains creation-only. Compile, sign, install and
exercise this worker only after release-owner review on a new clean factory.

## Boot channel and identity

The factory must install a source/digest-pinned Tart guest agent that actually
supports `--exec-wrapper`. Current vendor source supports it; this does not prove
that a released binary has it. Build and verify the exact reviewed vendor commit.
Install its native binary and this worker below root-owned, non-writable parents:

- `/usr/local/libexec/aglit-customer/tart-guest-agent`
- `/usr/local/libexec/aglit-customer/customer-guest-enrollment`

Both binaries must have the existing Aglit Developer ID signature, hardened
runtime, strict validity and no entitlements. In particular, loader injection,
debugging and library-validation exceptions are rejected. Sanitizing environment
inside `main` cannot repair pre-main injection into an unsealed executable.

The root LaunchDaemon at
`/Library/LaunchDaemons/ai.aglit.customer-bootstrap.plist` has exactly these keys:

```xml
<dict>
  <key>Label</key><string>ai.aglit.customer-bootstrap</string>
  <key>ProgramArguments</key><array>
    <string>/usr/local/libexec/aglit-customer/tart-guest-agent</string>
    <string>--run-rpc</string>
    <string>--exec-wrapper=/usr/local/libexec/aglit-customer/customer-guest-enrollment</string>
    <string>--exec-wrapper=--rpc-gate</string>
  </array>
  <key>UserName</key><string>root</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>WorkingDirectory</key><string>/</string>
  <key>Umask</key><integer>63</integer>
  <key>EnvironmentVariables</key><dict>
    <key>PATH</key><string>/usr/bin:/bin:/usr/sbin:/sbin</string>
    <key>HOME</key><string>/var/root</string>
    <key>USER</key><string>root</string>
    <key>LOGNAME</key><string>root</string>
    <key>LANG</key><string>en_US.UTF-8</string>
    <key>LC_ALL</key><string>en_US.UTF-8</string>
  </dict>
</dict>
```

This service runs before GUI login. It must not be a LaunchAgent or depend on a
shared factory account logging in. Do not enable clipboard, resizing, shared home
mounts, network RPC, user overrides, TTY or detached execution. The mandatory
wrapper admits only its own absolute path with `--enroll`. The JSON action selects
enrollment or a read-only status challenge. All other RPC commands fail closed.
Native root UID, parent PID/path, parent UID, launchd ownership, fixed environment,
current directory and root-owned file digests are checked independently of caller
IDs. IDs and nonce alone grant no authority.

## Factory prerequisite and request

The one-time operator completes Apple Setup Assistant in this new factory without
Apple, model, company or browser-sync sign-in. Native Remote Login must be enabled
in that factory phase; this worker never requests Full Disk Access or changes the
Sharing settings. Screen Sharing stays explicitly disabled and unloaded. Keep SIP,
authenticated-root and Gatekeeper on; FileVault must be off during provisioning.
The public, reviewed `/etc/ssh/sshd_config` must select the ED25519 host key,
`AllowUsers aglit`, public-key authentication, no password/keyboard-interactive
authentication and no root login. The worker checks the effective configuration.

Before sealing a factory, remove its temporary operator account, home, authorized
keys and host keys. Remove all usable bootstrap credentials and account profiles
through a separately reviewed factory sanitization process. Preserve normal OS
security. Account deletion is **not** proof that the operator's SecureToken/APFS
cryptographic ownership disappeared. This source does not delete crypto users,
transfer volume ownership, retain an operator password, write `/etc/kcpassword`,
enable automatic login or patch TCC.

The worker currently requires a native `diskutil apfs listUsers /` verdict reporting
zero crypto users before enrollment. Any retained user, unsupported output or
unconfirmed guest lifecycle rejects before mutation. The exact guest's removal
and subsequent account activation must be independently established. If macOS
cannot safely satisfy that prerequisite, this factory design remains blocked;
do not alter this gate to manufacture a clean image.

Place a root-owned mode-0600 flat JSON factory manifest at
`/private/var/db/aglit-customer-factory/manifest.json`; its parent is mode 0700.
Its exact fields are `$defs.factoryManifest` in the request schema. It binds the
audited factory ID, original native MAC/serial, worker source/binary, actual vendor
agent source/binary, daemon plist, SSH configuration and factory recipe hashes.
This marker does not replace signed external image provenance or a real audit.

The host controller must first prove custody of its own fresh clone and local Tart
control socket. It explicitly randomizes MAC and serial and passes their expected
values; the worker compares actual guest values and requires both differ from the
factory. The controller generates a new UUID, 256-bit nonce, ED25519 keypair and
64-character base64url password using native CSPRNG for **each clone**. Password
format/policy acceptance does not prove entropy; the worker says so explicitly.

Send the schema's exact flat JSON over the scoped interactive non-TTY channel:

```text
tart exec -i <owned fresh clone> /usr/local/libexec/aglit-customer/customer-guest-enrollment --enroll
```

Only public command/argument constants enter argv. The credential JSON is supplied
through a private pipe, never a command, environment, regular input file, TTY,
recording or log. Inside the guest, fd 0 must be a root-owned private FIFO; input
is limited to 16 KiB and 30 seconds. Unknown keys, duplicate keys, nested values,
escapes and wrong types reject before side effects. Do not use shell interpolation.
Never log the request. Swift/OpenDirectory can make transient credential copies in
memory; no claim is made that every framework allocation can be zeroed.

## Effects, proof and recovery

After all admission checks, an exclusive persistent lock prevents duplicate
enrollment. The worker generates a new ED25519 host key, creates a fresh local
`aglit` account with UID 501, assigns its first password through OpenDirectory,
verifies that password through the native API and adds the account to native
administrators. A new home and mode-0600 `authorized_keys` contain only the supplied
public key. No default or inherited user credential is used. Secret credentials
never enter a child argument, environment, output or receipt.

The public receipt binds the request nonce, owner VM ID, factory/source/binary
provenance, actual MAC/serial, native new account ID, regenerated SSH host public
key/fingerprint and actual security probes. It is written once, mode 0600, in the
root-private factory directory and returned over the same local RPC. Host code must
check the genuine attached command exit and every binding; a detached process-start
acknowledgment is insufficient. Pin the returned exact ED25519 host key before the
first SSH connection. Never set `StrictHostKeyChecking=no` or use network TOFU.

```mermaid
sequenceDiagram
  participant Host as Owner's installer
  participant Tart as Owned local Tart socket
  participant Gate as Boot root RPC gate
  participant OS as Native macOS APIs
  Host->>Tart: Fresh clone, public binding + private FIFO request
  Tart->>Gate: Fixed enrollment command, interactive without TTY
  Gate->>OS: Verify publisher, clone, account absence and security
  Gate->>OS: Create fresh credential/account and SSH trust
  OS-->>Gate: Actual account/password and security results
  Gate-->>Host: Nonce-bound public enrollment receipt
  Host->>Host: Strict host-key pin; independent cold reboot / GUI proof
```

The receipt always leaves distribution, model-account import, post-login volume
ownership and runtime readiness false. Native GUI login, permissions, cold reboot,
OAuth reuse and actual browser control are separate acceptance steps. No account
copy may begin from a preparation marker or a synthetic receipt.

On failure after mutation, the lock and exact partial guest remain for its owner.
There is no automatic rollback, account deletion, key replacement, lock purge or
cross-device recovery. Retry status only against the same owned clone; pending or
missing receipt stays rejected. Status accepts no password, verifies the current
native user ID, authorized public key and regenerated host key, rechecks security
and returns a fresh challenge/time. It explicitly sets `guestCredentialVerified`
false because it did not reverify a credential. Historical enrollment remains in
the root-private receipt; do not promote that past claim into a fresh password
verification. Root must review actual cold-clone evidence before
any runtime integration, factory export or customer promotion.

## Source validation

Independent static review covered the effect, private transport, publisher and
failure cleanup contract. The two Swift sources compile with Apple Swift 6.3.3,
`-parse-as-library`, target `arm64-apple-macos14.0`, on Darwin 25.5.0 arm64 through
the actual finite-work queue with a private output/module cache. The SDK uses
`kODAttributeTypeGUID`; its Cocoa membership check is imported as throwing `Void`,
including rejection when the native Boolean result is false. No worker was run,
signed, installed or admitted. The native output formats and factory/clone/account,
crypto, GUI, SSH, OAuth and browser behavior still require actual guest evidence.

## Primary references

- [Vendor RPC/wrapper implementation](https://raw.githubusercontent.com/openai/tart-guest-agent/main/internal/rpc/exec.go)
  uses a private stdin pipe for attached interactive/no-TTY calls and applies
  requested environment/workdir/user overrides to the wrapper too.
- [Vendor guest-agent documentation](https://github.com/openai/tart-guest-agent)
  documents root LaunchDaemon RPC and mandatory execution wrappers. Pin a reviewed
  commit instead of treating current main as an artifact.
- [Apple record creation](https://developer.apple.com/documentation/opendirectory/odnode/createrecord(withrecordtype:name:attributes:))
  and [password change](https://developer.apple.com/documentation/opendirectory/odrecordchangepassword(_:_:_:_:))
  provide native account creation and first password assignment.
- [Apple SecureToken and volume ownership](https://support.apple.com/guide/deployment/use-secure-and-bootstrap-tokens-dep24dbdcf9e/1/web/1.0)
  explains why removed directory accounts do not alone prove clean cryptographic
  ownership or a working fresh user.
