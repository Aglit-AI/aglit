# Public Codex Mac source proof

`public_codex_macos_provenance.py` supports only the observed Mac arm64 optional
alias `@openai/codex-darwin-arm64` from the desktop importer's Codex 0.159.2 lock.
The closed packet and schema pin the exact official wrapper and platform npm
tarballs. The wrapper's actual optional dependency must name that exact alias
target; arbitrary aliases, versions, URLs and paths are rejected.

The verified platform tarball contains 44 regular files, totaling 331,570,126
bytes. Every original member must match its recorded whole-file SHA-256. Thirty
members are thin arm64 Mach-O executables or libraries. Their public prefixes
are derived again from actual upstream bytes, normalizing only the existing
code-signature size and `__LINKEDIT` size fields used by the shared native
verifier. A changed installed native member must match that exact normalized
prefix; its final Apple signature, entitlements, certificates and padding remain
subject to the ordinary privacy scan. An unchanged public member must match the
complete verified upstream bytes.

This module performs no Codex execution, installation, signing or native
qualification. It grants no whole-file exception based on a pathname or signer.
The scanner's existing closed archive and actual native signature admission
remain separate requirements. Source proof alone does not admit a final ZIP.

The importer proof accepts the exact `0.159.2` pin as well as the historical
`^0.159.2` spelling, only when both resolve to `0.159.2` and retain the same
wrapper/platform SRI and optional alias. Other versions, ranges, duplicate
entries and changed integrity values still reject. This does not change public
source packets, native prefixes or the ordinary scan of signing bytes.
