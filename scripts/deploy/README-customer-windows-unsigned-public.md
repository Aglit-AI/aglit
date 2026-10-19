# Explicit unsigned Windows customer releases

The public release owner may choose an unsigned Windows customer installer with
`--windows-signing-policy unsigned-user-accepted`. This applies only to
`host-app` on `win`. Omitting it keeps the existing signed publisher requirement.
Mac and desktop-app releases cannot opt into this exception.

Pass the option to `github-package-release.cjs host-app --platform win --mode stage`
alongside the normal reviewed source, version and native release inputs. Without
`--release-dir`, the canonical native builder receives the same policy and disables
Windows signing and certificate discovery. Existing signer configuration must be
absent; the Windows package configuration rejects mixed signed/unsigned settings.
`build-github-package.cjs host-app win` also accepts this exact option for a local
build without publication. No key or certificate is generated for this mode.

The stage forwards the policy as the `windows_signing_policy` input to the
independent master-only workflow. Both inspections must observe native
Authenticode `NotSigned` on the actual NSIS installer. A self-signed, invalid,
untrusted or unexpectedly signed installer cannot pass as unsigned. The native
NSIS extraction, identical ZIP payload, privacy scan, clean reviewed source,
checksums, updater metadata and immutable candidate checks still apply.

Unsigned receipts carry `windowsSigningPolicy: "unsigned-user-accepted"` and no
publisher. The customer download manifest reports `signed: false`; the release
title and notes identify the unsigned Windows build. Signed receipts retain the
existing publisher pins. Promotion must explicitly repeat the same policy, and
the independent workflow defaults to signed when its input is omitted.

Windows may display an unknown-publisher or SmartScreen prompt. This exception
does not install a certificate, modify Windows trust, or change independently
admitted guest baselines, device identity, fresh-VM qualification or fleet
exclusion requirements. The existing managed unsigned policy is separate and
cannot substitute for a public customer artifact.

Use focused CJS/Python syntax checks, JSON/YAML parsing and the actual native
Windows inspector/build result. Follow `AGENTS.md`: no automated tests or formatters.
