# Mac guest portable Git producer

This build tool runs only on the original Agle guest, derived from its native
hardware UUID, UID and architecture. It uses a frozen clean tooling commit and
the real canonical heavy and finite queue ancestors. The fixed second entry in
the qualification supervisor retains its private IPC, original child group,
guardian, deadline and unconditional settlement. It accepts no arbitrary command.

The input schema is `customer-mac-portable-git-build.schema.json`. Put the exact
public source archive in a fresh protected
`/Users/admin/.aglit-ai/purgeable-artifacts/customer-portable-git-source-<v4-uuid>/`.
The producer pins Git 2.56.0, 12,765,691 bytes and its official checksum. It creates
only a new `customer-portable-git-build-<outputId>` namespace. The source archive
and compiled original binaries are retained; a failure preserves its partials.

Upstream provenance:

- [Official source archive](https://www.kernel.org/pub/software/scm/git/git-2.56.0.tar.gz)
- [Official checksum catalog](https://www.kernel.org/pub/software/scm/git/sha256sums.asc)
- [Git 2.56.0 Makefile](https://github.com/git/git/blob/v2.56.0/Makefile)
- [Git COPYING](https://github.com/git/git/blob/v2.56.0/COPYING)

The archive checksum is verified over actual bytes; no OpenPGP verification is
claimed. Compilation uses the original guest's Xcode 26.2 SDK, one make worker,
an isolated HOME and system-only PATH. Upstream-supported flags disable
Homebrew/Fink/MacPorts, gettext, Tcl/Tk, Perl, Python, Rust, expat and OpenSSL.
System libcurl provides HTTPS. Git's runtime prefix supports relocation.
Only `git` and `git-remote-http` are built. The HTTPS alias is a regular copy of
the same upstream helper, matching the upstream alias implementation. Upstream
test, GUI and translation directories are not extracted. Keep Documentation for
generated core headers and `gitweb/Makefile` for the top-level Makefile's
unconditional include; neither becomes part of the shipped payload. No tests or
installation on this builder or a customer host are performed.
Actual public archive inspection found 5,082 members and 50,416,387 expanded
bytes. Its optional `RelNotes` and GUI subproject symlinks are omitted with
those disabled components; selected compilation sources remain regular files.

The `compile` phase creates an unsigned receipt with actual original binary
hashes, normalized Mach-O code-prefix hashes and system-library observations.
It does not sign or unlock any keychain. The root release owner must separately
review and sign the three fixed payload binaries using the existing approved
private signing path. No password, key, signing selector or credential alias
enters this producer.

The `qualify` phase requires the original compiled receipt and original raw
binaries, unchanged code prefixes, Developer ID team `8DVJD3J343`, hardened
runtime, secure timestamp, no XML/DER entitlements, and only system dylibs.
The canonical reviewed `qualify-portable-runtime-git.cjs` qualifier then executes
the signed Git under a new isolated HOME, with no Homebrew PATH/config/credential
helper, against the small public `octocat/Hello-World` HTTPS repository. It requires
nonempty heads, bare initialization, an actual shallow fetch, exact commit
readback and `cat-file`. Only after that real probe passes does it emit
`git/portable-git.json` with
`result: passed` and hash the final signed full closure. A source review or
successful unsigned compilation does not create a passed manifest.
Each qualification attempt uses the canonical qualifier's fresh protected
temporary HOME and exact owned cleanup; no previous home is adopted by a retry.
The reviewed `244a7bcc80429fe9fb612024bd33175e4ae54916` qualifier and its
`portable-runtime-git.cjs` dependency must exist in the frozen tooling checkout.

Public archive privacy is a separate admission. The reviewed
`public-portable-git-source-ranges.json` packet binds the three exact signed
executables to individual email spans in the checksum-verified upstream C/H
source. Every other category still scans the original bytes and encodings.
A rebuilt or re-signed executable needs a new reviewed binding; native Git
qualification alone does not issue a guest archive privacy receipt.

The final payload is copied into the guest baseline at
`dist-electron/runtime/git/`: `bin/git`, the two `libexec/git-core` helpers,
`COPYING` and `portable-git.json`. The original source archive remains available
with its official URL/hash and exact build flags in the retained build receipt.
The runtime owner's closed manifest validator and build-info manifest hash must
admit these actual signed bytes before baseline packaging. The thin host never
needs or ships Git, developer tools, provider runtime or this build tooling.

Invocation (only after source/egress/native execution review):

```sh
node scripts/deploy/with-heavy-deploy-lease.js --label customer-portable-git -- \
  node scripts/dev/low-resource-run.js -- \
  node scripts/deploy/build-customer-mac-portable-git.cjs \
  --input /absolute/protected/input.json --build --confirm-native-portable-git-build
```

Use the real queue's priority 19 and serialization policy; setting its flags
without genuine ancestry and lease custody is rejected. The internal worker
argument is accepted only through the native supervisor handshake.

Darwin adds `__CF_USER_TEXT_ENCODING` even to an explicit child environment. The
worker validates its bounded encoding fields and native UID instead of rejecting
that platform field; other inherited aliases remain excluded. Apple identity
verification passes the inline requirement as a literal argument starting with
`=` after `-R`; omitting it makes `codesign` treat the requirement as a filename.
