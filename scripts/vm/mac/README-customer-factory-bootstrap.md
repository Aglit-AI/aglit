# Customer Mac factory boot-service payload

`prepare-customer-factory-bootstrap.cjs` prepares the missing public installation
payload for the clean factory. It never connects to a guest, signs or executes a
supplied binary, installs a service, activates Aglit, copies a model account,
deletes a user, exports an image or admits distribution. Its receipt leaves all
of those acceptance states false. The frozen `1814` app and employee images are
outside this operation.

## Actual artifact inputs

The reviewed worker source is
`93ea93e8e00722a59065fb645e90a9e766a2078e`. Its two source hashes are checked
against the actual Apple-SDK compilation inputs, `8726cc27456ef753762b46f2e8b6b36fe9fc314d07c944107c02b7aad705577f`
and `268aaef65943d8308b2da5f86860651cfdec3ff2bd27acc533e1d517301c08f9`.
The release owner must independently inspect its compile/signing record and
provide the full SHA-256 of that signed executable. A supplied hash or source
commit is not proof that a worker was compiled from that source.

The obtainable official [Tart guest-agent v0.15.0 release](https://github.com/openai/tart-guest-agent/releases/tag/v0.15.0)
resolves to source `26268c6d77d1c1059cd4a0fb88ae170c64cd2d9a` and includes the
mandatory repeated `--exec-wrapper` implementation. The actual Darwin archive
is 10,057,123 bytes, SHA-256
`eb47f402f18e742a8ea96344115ca776179f9c4c67494bc0c46a10a68db280b7`.
Its single universal `tart-guest-agent` executable is 25,936,022 bytes, SHA-256
`8bbbffe09d207164cbabc06a2b2f5085e041290e75247d28db0a0e1fa852646e`.
These bytes were checksum-verified and inspected without executing them.

The signing owner must sign those preserved public vendor bytes, and the reviewed
worker, with the existing full Aglit Developer ID Application identity, hardened
runtime and no entitlements. The preparer verifies exact signed artifact digests
and native signatures for every admitted architecture. It also compares both
vendor Mach-O code prefixes against hashes derived from the actual release:
only signature-size fields and `__LINKEDIT` signing-size fields are normalized;
no executable content, source/version strings, signature offset or other load
command can change. It does not execute vendor `--help` or `--version` to infer
capability. Actual RPC behavior remains a native acceptance gate.

Use a mode-0600 flat JSON input conforming to
`customer-factory-bootstrap.schema.json`. Duplicate keys, escapes, unknown
properties and credential fields reject before effects. Bind the native MAC and
serial of the **new original factory** from its actual creation record, its new
factory UUID, and the independently observed current `/etc/ssh/sshd_config` hash.
No employee VM, account, image or user data is an input. `toolingSourceCommit` is
the full clean source commit of this preparer, separate from the worker/vendor
commits. Keep all public inputs in canonical owner-controlled directories without
group/other write permission.

The output is a new UUID directory directly under the native user's existing
mode-0700 `~/.aglit-ai/builds/customer-mac-bootstrap` directory. Default invocation
validates the public configuration and source pins and returns `plan-only`:

```sh
node scripts/vm/mac/prepare-customer-factory-bootstrap.cjs --input /absolute/private-input.json
```

Preparation requires the real finite-work queue and its live ancestral lease:

```sh
node scripts/dev/low-resource-run.js -- \
  node scripts/vm/mac/prepare-customer-factory-bootstrap.cjs \
  --input /absolute/private-input.json --prepare --confirm-public-payload
```

It emits only the two signed binaries, exact root LaunchDaemon, exact public-key
SSH policy, compatible worker factory manifest, fixed operator installer and
public hash receipt. Existing output is refused; an interrupted output is retained
for its owner. No readiness boolean can authorize installation or distribution.

## One concrete native factory action

The release owner first verifies the exact original fresh factory and public
payload hashes through the existing authorized VM console. Complete the
[factory operator prerequisite](README-customer-factory.md) inside that VM, with
no Apple/model/company/browser sign-in. Keep Screen Sharing off and native Remote
Login on. The installer checks SIP, authenticated root, Gatekeeper, FileVault-off,
Screen-Sharing-off, native VM model, MAC and serial before any mutation.

Transfer only these public payload files into that same factory. Using its native
Terminal, stage them as root-owned files in the new mode-0700
`/private/var/tmp/aglit-customer-bootstrap-<factoryId>` directory. Verify its hashes
against the producer's original receipt before execution. Enter any temporary
operator credential only in that VM's native privilege prompt, never in a command,
input file, recording or distributed image. The fixed installation command is:

```sh
sudo -H /usr/bin/env -i PATH=/usr/bin:/bin:/usr/sbin:/sbin \
  HOME=/var/root USER=root LOGNAME=root LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8 \
  /bin/sh /private/var/tmp/aglit-customer-bootstrap-<factoryId>/install-public-bootstrap.sh
```

The actual command must use the observed factory UUID in place of the placeholder.
No arguments, arbitrary command hooks, URLs, credentials or account changes are
accepted. The installer refuses an existing bootstrap, changed SSH policy,
non-root/writable parents or an identity mismatch. It installs root-owned files,
saves the admitted original public SSH policy once, replaces it with the fixed
key-only policy and invokes only:

```sh
/bin/launchctl bootstrap system /Library/LaunchDaemons/ai.aglit.customer-bootstrap.plist
```

It never changes a parent directory's existing permissions, enables Sharing,
repairs an old image or retries/rolls back partial installation. Preserve the
exact factory on failure. The boot RPC always uses the compiled enrollment
worker as its mandatory execution wrapper; no unrestricted root shell is exposed.

## Evidence still required

Payload preparation and installation are not fresh-VM or runtime acceptance.
Before wiring this into consumer setup, independently prove:

1. Actual signed binary admission, root-owned daemon PID/argv/environment and
   attached RPC exit; arbitrary commands, overrides, TTY and detached calls must
   reject. The native stdout/stdin transport must match the worker's bounded
   private-FIFO and process-group assumptions.
2. Removal of the temporary factory account, credentials, home, public keys,
   Keychains/profiles and all APFS crypto users by a separately reviewed process.
   Directory-record deletion alone does not satisfy the zero-crypto-user gate.
   No deletion or cryptographic-ownership transfer is performed here.
3. A genuine cold clone gets new native MAC/serial, per-clone CSPRNG credentials,
   account UID/GUID, SSH host key and controller key before any account copy.
   Validate the worker's exact nonce/provenance receipt and native strict SSH pin.
4. That new account obtains SecureToken/volume ownership and reaches its own GUI
   after a cold reboot. This payload does not configure automatic login or reuse
   the removed operator's user-specific permissions.
5. Actual selected owner OAuth reuse, Chrome/Codex installation, guest-native
   permission/extension grants and the original successful AI browser action.

The consumer custody path still creates from Apple IPSW and asks for manual SSH
setup. Do not remove those guards or accept a factory marker as image provenance.
Replace that path only after the real cold-clone and account/GUI proof above.

```mermaid
sequenceDiagram
  participant Build as Reviewed build owner
  participant Payload as Public fixed payload
  participant Factory as Original clean factory console
  participant Boot as Root boot RPC gate
  Build->>Payload: Source, signed-byte, native signature and public policy checks
  Payload-->>Build: Prepared files and hashes; all readiness false
  Build->>Factory: Verify original factory and stage only public files
  Factory->>Boot: Native fixed installer + launchctl bootstrap
  Boot->>Boot: Deny arbitrary commands; require compiled enrollment guards
  Note over Factory,Boot: Sanitation, cold clone, owner GUI, OAuth and browser proof remain required
```

Primary source: [vendor startup and wrapper at the release commit](https://github.com/openai/tart-guest-agent/tree/26268c6d77d1c1059cd4a0fb88ae170c64cd2d9a/internal),
[Apple SecureToken and volume ownership](https://support.apple.com/guide/deployment/use-secure-and-bootstrap-tokens-dep24dbdcf9e/web).
