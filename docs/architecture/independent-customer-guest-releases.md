# Independent customer guest releases

The host controller and the desktop runtime have separate release identities.
The notarized host carries native VM setup, a bootstrap protocol and a pinned
Ed25519 release verification key. The guest archive carries the desktop runtime,
shared product UI and native helpers. A guest source commit or version does not
need to equal the host's source commit or version.

`customer-guest-release-trust.json` is an immutable signed-host resource. It pins
the public key, its SPKI SHA-256, protocol and minimum release sequence. A separate
release producer seals a bounded archive descriptor in an Ed25519 envelope.
Signatures cover exact UTF-8 payload bytes with a protocol-specific domain prefix.
The consumer rejects unknown fields, incompatible protocols/platforms, expired
releases, sequences below the trust floor, Git-feed descriptors and invalid
signatures before using archive metadata. Native publisher/app identity, archive
hash/length and guest build fingerprint checks remain mandatory.

```mermaid
flowchart LR
  Host[Notarized host: VM setup + release trust] --> Verify[Verify independent signed guest release]
  GuestBuild[Separately versioned signed guest archive + shared UI] --> Seal[Existing Ed25519 release signer]
  Seal --> Verify
  Verify --> Bytes[Check immutable archive digest / length]
  Bytes --> VM[Original enrolled VM]
  VM --> Native[Verify guest native publisher / build identity]
  Native --> Runtime[Install desktop runtime + shared UI in VM]
```

For current private qualification, the native host reads only these fixed files
inside its original private `app.getPath('userData')` profile:

- `customer-guest-release-darwin.json` and `customer-guest-release-darwin.zip`
- `customer-guest-release-win32.json` and `customer-guest-release-win32.zip`

The JSON file is a signed envelope, never an account token or a caller-selected
path. The archive is separately staged by the authorized release operator. Mac
requires original UID/private modes; Windows requires the original SID, protected
ACLs and no other allowed principal except SYSTEM. Both require canonical regular
single-link files and stable custody stamps. Staging does not publish any bytes,
copy provider accounts or put repository credentials in the host/VM. The selected
archive is independently verified again during original-VM installation.

Native acquisition prefers this verified independent selection. An absent
selection retains the older embedded baseline descriptor for compatibility; a
present malformed, expired or untrusted selection fails closed without fallback.
The trust key is required when selecting an independent release. The older
packaged Windows guest archive path remains a compatibility fallback only; new
thin-host packaging must not embed a guest runtime.

`seal-customer-guest-release.ts` is a producer API using an existing native
Ed25519 signing capability. It does not read/export a private key, build, notarize
or publish an app. Mac guest binaries retain Developer ID/native signatures needed
for runtime/TCC identity. Guest bootstrap does not require a notarization ticket or
change global Gatekeeper policy; the host's notarization requirements remain.
Windows keeps the explicitly accepted unsigned guest policy with exact archive
and native tool/file closure checks.

This implements independent release selection and private staged archive
acquisition. It does not create a public feed, implement Git pulls, silently grant
update authorization, or claim automatic active-VM update/restart acceptance.
Existing guest update delivery must consume the same admitted descriptor while
preserving original enrollment, active sessions and the guest's rollback rules.
