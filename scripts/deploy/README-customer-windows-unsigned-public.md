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

The normal package deploy/verify command admits this exact record only for an
original `unsigned-build-only` build when no continuous policy is configured.
It holds the original receipt and actual asset files and rechecks their custody.
It then selects the existing explicit public policy
`unsigned-user-accepted` for that operation. The original receipt and asset bytes
stay unchanged; no rebuild or receipt relabel occurs. Canary and stable approval
records are separate. Signed and already explicitly accepted legacy builds retain
their existing policy semantics.

## Separate continuous policy

For explicitly authorized unattended Windows releases, the native owner may
separately configure the protected fixed file
`.deploy-state/windows-publication-policy.json` using
`package-windows-publication-policy.schema.json`. This is a standing decision,
not a claim that a human reviewed every future build. It names one package,
platform `win`, the exact canonical checkout `sourceRoot`, the actual frozen
`nativeBuildInputSha256`, the allowed `canary`/`stable` channel subset, and
`unsigned-user-accepted`. Duplicate keys, unknown fields and duplicate channels
are rejected. This change creates no policy file or automatic approval command.

The selected original receipt must still say `unsigned-build-only`. Its fixed
private `windows-native-inputs-<build-receipt-sha256>.json` producer seal must
match the package, source, original receipt hash and allowed native input hash.
A manual build without that seal, another checkout or another descriptor is
not admitted by this policy. The policy, seal, original receipt, parents and
three real assets participate in the existing held-descriptor/recheck/close
lifecycle. Their bytes must remain unchanged for the command.

An existing continuous policy takes precedence: invalid bytes, missing seals
or an excluded channel fail closed without falling back to an exact approval.
If the continuous file is absent, the existing exact per-channel approval path
is unchanged while it remains absent; a policy appearing during that command
fails its next custody check. Signed defaults and the native input descriptor's
build-only semantics are unchanged. Neither policy route rewrites the original receipt or
creates a per-build human approval record. Both leave actual native inspection,
source freshness, GitHub authority, channel gates and real cohort QA mandatory.

Public `github-package-release.cjs` supports only `signed` or the explicit
`unsigned-user-accepted` policy. Pipeline performs native Authenticode, ZIP/NSIS
identity, privacy/source, checksum, updater and candidate inspection before direct
GitHub upload. GitHub stores the verified assets; no workflow performs the release.
An unsigned installer must actually be `NotSigned`; invalid, self-signed or
unexpectedly signed bytes cannot pass. Normal cohort/runtime QA, channel gates
and source freshness still apply. Windows may show its normal unknown-publisher
or SmartScreen prompt; this policy does not weaken Windows trust protections.

Unsigned acceptance does not establish that Windows will launch the packaged App.
On Windows 11 Pro enforcing `VerifiedAndReputableDesktop` (Smart App Control),
the actual packaged 5.0.14904 App was rejected with Win32 error 4551 and Code
Integrity event 3077 before Electron or SQLite initialized. A successful archive
inspection or PE/native dependency check cannot substitute for that launch.
Exercise the actual packaged App and its owned native helpers on the original
protected host before qualifying the release. If Windows rejects unsigned bytes,
retain the native event and report the signing blocker; use an existing trusted
company signing identity for the normal signed release path. Do not disable
Smart App Control, add trust exceptions, change file provenance or repurpose a
vendor signature to manufacture qualification. See Microsoft’s
[Smart App Control signing guidance](https://learn.microsoft.com/en-us/windows/apps/develop/smart-app-control/code-signing-for-smart-app-control).
