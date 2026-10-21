# Windows local builds and explicit public acceptance

Normal native package builds default to signed. A private source-bound Windows
PackageCD descriptor may select `unsigned-build-only` for a local build. Its
immutable private build receipt uses that value; public receipts and the public
publisher reject it. The existing managed `allowUnsignedWindows` setting grants
no public acceptance. No signing key, certificate or trust change is made.

After reviewing the actual held artifacts, a human may approve their unsigned
publication separately. The native owner records that decision in the fixed
private `.deploy-state/windows-publication-acceptance-<canary|stable>.json`, using
`package-windows-publication-acceptance.schema.json`. The record pins the actual
original build receipt SHA-256 and its three exact asset rows. It grants no
identity, GitHub permission, inspection result or gate change. There is no source
command that creates an approval automatically.

The normal package deploy/verify command reads this record only for an original
`unsigned-build-only` build, holds the original receipt and actual asset files,
and rechecks their custody. It then selects the existing explicit public policy
`unsigned-user-accepted` for that operation. The original receipt and asset bytes
stay unchanged; no rebuild or receipt relabel occurs. Canary and stable approval
records are separate. Signed and already explicitly accepted legacy builds retain
their existing policy semantics.

Public `github-package-release.cjs` supports only `signed` or the explicit
`unsigned-user-accepted` policy. Pipeline performs native Authenticode, ZIP/NSIS
identity, privacy/source, checksum, updater and candidate inspection before direct
GitHub upload. GitHub stores the verified assets; no workflow performs the release.
An unsigned installer must actually be `NotSigned`; invalid, self-signed or
unexpectedly signed bytes cannot pass. Normal cohort/runtime QA, channel gates
and source freshness still apply. Windows may show its normal unknown-publisher
or SmartScreen prompt; this policy does not weaken Windows trust protections.
