# Exact Windows Electron provenance

This content proof reproduces the existing Electron-builder Windows resource
edits, including its canonical unsigned Aglit icon and version resources. It does not normalize a candidate PE or admit an arbitrary candidate hash.
Its scope is unsigned Electron **43.8.1 win32-x64**, app-builder-lib **26.15.3**
with the source-pinned patch, resedit **1.7.2**, and pe-library **0.4.1**. A different
version, extra edit, fuse change, or resource layout fails closed. Signed
Desktop publication compares the same generated image byte for byte, apart
from the PE checksum, security directory and aligned certificate trailer.
The signed build uses Electron-builder's full fixed branding and enables its
embedded ASAR integrity and load-only-from-ASAR fuses. The replay regenerates
those exact resources and two fuse states before comparing the image. The
native scanner verifies the embedded signature and inspects the signing bytes.
For the temporary Microsoft Artifact Signing profile it classifies only
the exact approved public attributes in the validated signing leaf.

The fixed JSON packet pins the official Electron ZIP and unique `electron.exe`
member by full size/SHA-256. It also pins all three npm tarballs by full
size/SHA-256/SHA-512 SRI and every byte of the 58-module CommonJS source closure.
The observed original lock digest is provenance history; current source must
still bind the exact package SRIs, dependency edges and builder patch bytes.
No code is loaded from installed packages, environment hooks or caller paths.
The packet itself has a fixed digest in both helpers. Its branding policy pins
`assets/icons/icon.ico` by size and SHA-256 and bounds the candidate to the
official executable size plus 64 KiB. The actual source icon crosses the closed
source envelope and binary frame; it is never read from a candidate or caller path.

The branded resource template admits exactly the reviewed public product names
`Aglit Mini Computer` and `Aglit Computer Use`, with `FileDescription` equal to
the selected name. The latter is the source-approved Desktop product identity
introduced by the Computer Use packaging change. A real frozen 5.0.16355 ZIP
contained that identity while the proof template still regenerated only the
historical name. The packet now retains both identities; the engine reads no
arbitrary branding from source paths, environment or caller fields. Every PE
resource is still regenerated from the pinned official bytes/editor/icon before
the generated image must equal the candidate outside the bounded signing fields.

## Integration ownership and required joins

The containing canonical inspector must retain its existing archive budgets,
source/build-info checks, closed ASAR coverage, file paths, unpacked mappings,
private byte scans, and native interpreter/source ownership. This helper adds
one exact public-byte proof; it supplies no device, task, build or publication
authority. It never exempts the sibling ASAR's contents or signature metadata.

1. In the same closed containing archive/root, retain the candidate main
   executable and its actual `resources/app.asar`. A ZIP can list the executable
   first: defer its admission until the sibling exists and the ordinary ASAR
   inspector has validated it. Never pick an ASAR from another nested app/root,
   caller hash, file name alone, previous release, or unrelated archive.
2. `public_electron_windows_sources.prepare_request(candidate, length,
   sibling_asar, asar_length, source_commit, source_lock, builder_patch)` reads only the retained sibling's
   raw header, the fixed source lock/patch, and immutable public sources. It
   returns a binary frame iterator and join context. It restores stream offsets.
   The full ASAR coverage/privacy checks must still complete normally.
3. Execute `public-electron-windows-provenance.cjs` only through the release
   verifier's **already admitted native Node runtime and exact source bytes**.
   The Python adapter deliberately has no arbitrary `node`/PATH/process launcher.
   Do not turn a caller-provided JSON receipt, file, env value or claimed digest
   into admission. The actual owned child/function must execute this code now.
   Its parent must scrub credentials/runtime injection variables, drain bounded
   output/error concurrently, enforce an overall deadline, and observe the
   actual owned process close. A runtime/source admission failure is unavailable
   proof, never stable/default admission or a retry of publication.
4. Compare the response to the same candidate's independently recorded full
   SHA-256/length and the returned sibling-header/source join context. Require
   the exact response keys/kind/version, packet digest, official source digests,
   actual source-lock/patch digests, and module closure digest. Keep all normal
   outer original-job/source/worker custody. Reject unknown fields, nonzero exit,
   nonempty stderr, missing/truncated output, stale occurrences or mismatches.
5. Only this successful same-occurrence, same-container full-byte proof can
   establish public provenance for the entire candidate executable. It does not
   qualify an installer, guest, runtime launch, model/task behavior or release.

The Windows scanner now defers each exact root main executable in its own ZIP
or native-directory context. It retains that occurrence and the actual sibling
ASAR header; complete ASAR privacy, inventory and unpacked mapping admission
finishes before the proof can classify the executable. Mac behavior stays on its
existing path.

The existing publisher launches `windows-release-inspector.cjs` on its own
natively admitted Node image. A private PID/nonce-bound inherited channel joins
the actual Python inspector to that guardian. The guardian executes the admitted
engine and packet buffers in an owned same-image child with a closed module
facade, bounded framing/output, a deadline and observed process closure. Python
never selects Node, an engine command, a proof path or an asserted success receipt.
Native source/runtime snapshots are rechecked before returning. These snapshots
are read proofs; the exact engine buffers, rather than a reopened source path,
supply the executed code.

The closed v2 source envelope supplies the actual artifact-source lock and builder
patch from Git blobs. Native guest callers read those exact source objects. The
adapter does not substitute a newer tooling lock or require those files to be
materialized in the independent sparse publisher checkout.

The current packet pins the 10,884-byte builder patch `e035b1ffcfde39eff24628d1be5fd111552c53b023477cdc46c9bf9daa57a26a`.
Compared with the previous 8,063-byte patch, only the pnpm dependency collectors
changed (exact alias identity and pnpm 12 hoisted configuration). All 58 EXE
transform modules retain their reviewed hashes, including Electron branding and
ASAR integrity. Older artifact-source patches require their matching retained
inspection tooling; this packet never substitutes a different patch.

## Engine API and framing

The engine exports one async function:

```js
proveWindowsElectron({
  candidate,       // Buffer: retained exact PE, bounded by packet branding policy
  asarHeader,      // Buffer: actual raw JSON from the same closed sibling ASAR
  officialExe,    // Buffer: unique hash-verified official Electron member
  sourceLock,     // Buffer: fixed current source pnpm-lock.yaml
  builderPatch,   // Buffer: exact source-pinned builder patch
  brandingIcon,   // Buffer: actual source icon, exact packet size/SHA-256
  moduleSources,  // closed object of all 58 packet IDs -> verified Buffer bytes
  sourceCommit,   // actual inspector source context, canonical 40-hex SHA
})
```

All buffers and code identities are checked before executing public module code.
The exact upstream `integrity.js` hashes the retained header. The exact upstream
`electronWin.js` appends `INTEGRITY/ELECTRONASAR` using the verified resedit and
pe-library closure. Its read/write capabilities point only to memory buffers;
its log capability is silent. The candidate is never written, executed, stripped
or repaired. The generated buffer must equal every candidate byte outside the
explicitly verified Authenticode fields. A mismatch in any image byte fails.

For the branding profile, only a strict `5.0.<patch>` release number with 16-bit
components is read from the candidate. The verifier replays the exact upstream
`util/resEdit.js` with fixed product strings and the pinned icon against the
generated official executable. It copies no candidate resources. Every final
byte still has to match; original outer source/version and ASAR checks remain.
The upstream ASAR-only profile remains supported.

CLI stdin is a four-byte little-endian metadata length, UTF-8 metadata JSON
(maximum 1 MiB), then exactly these binary buffers in order: official executable,
candidate, raw ASAR header, source lock, builder patch, source icon. Metadata has exactly:
`version` (2), `sourceCommit`, `candidateBytes`, `officialExeBytes`, `asarHeaderBytes`,
`sourceLockBytes`, `builderPatchBytes`, `brandingIconBytes`, and `moduleSources` (canonical base64).
The adapter yields this framing without creating an executable file. Unknown
fields, missing/extra bytes, noncanonical base64 and all size mismatches fail.

Stdout is one bounded JSON object (version 2,
`aglit-public-windows-electron-byte-proof-v2`) with `sourceCommit`,
`candidateBytes`, `candidateSha256`, `asarHeaderBytes`, `asarHeaderSha256`,
`officialMemberSha256`, `officialArchiveSha256`, `sourcePacketSha256`,
`sourceLockSha256`, `builderPatchSha256`, `brandingIconSha256`, and `moduleClosureSha256`. There is no
caller-selected pass flag or candidate-hash allowlist. Error output is static.
The CLI has a 180-second child deadline; the owner must bound the entire public
source download/stream/child operation too. Frames are at most about 508 MiB;
allow roughly 2 GiB of transient interpreter memory under the normal native
resource queues. No watches, servers, App launches or persistent processes exist.

## Source evidence and validation limit

The repaired two-name template reproduced the frozen 5.0.16355 executable from
source `286c37fc668c13fc54f7c93081035a6b1edbd88c`: all 235,566,592 bytes equaled
the candidate, SHA-256
`ef4e1bc591200bf738698db1cad6ee791bd12a0e47ff8b980a4c91566e77273a`, using its
actual same-ZIP ASAR header, SHA-256
`036106521c999e25920e5b3ee0e38f713f7f99c180a0920770383e2cb39832ed`.
The canonical content engine ran with full official archive/member, tarball/SRI,
module and source-blob checks, without executing or changing the candidate.
This content qualification is not the full guardian/privacy inspector or runtime
acceptance; those gates remain required.

The retained original Windows proof reproduced source
`029825d4f4d2378e28c54d31429b3228fb2c33cb` in memory with its actual sibling header:
235,533,824 generated bytes equaled all packaged bytes, SHA-256
`0f81e14525e8d929e994f9b73faddf6f7dd5babc6fd5d17d4aae0fc65b9ea8a1`.
That measured candidate digest is historical evidence, **not** an admitted row.
A later source cut must reproduce its actual own sibling/candidate. The fixed
builder/hash entry files in that proof match the official npm files exactly.

The original Windows builder reproduced all 235,566,592 bytes of the saved
5.0.15260 executable with its actual sibling header (SHA-256
`4558ca2f7ea4fd7805eb85dc9417a877e81200f051a96097fa76e54663241c7e`).
Changed code, icon, sibling header, product resource and unknown metadata were
rejected. These were Limited interactive native checks with unchanged originals
and closed temporary framing files. Full canonical ZIP, installer, publication
and employee acceptance are separate gates; this byte proof alone supplies none
of those authorities.

The full canonical native scan of the saved 5.0.15260 Windows ZIP passed on the
original Limited interactive builder using tooling `fb51feaaac38390aa122ef8a632864a7835ef406`
and artifact source `bb023fb898537b0bb3308897f4f1f37146cd0bd0`. The native child
closed successfully; its receipt digest is
`65b342d6009cfd1c5c0e9497aa2ffc81ef266590c3d9500ec6c2e0c8bfdce616`.
This exercises the real guardian, Python channel and same-image proof engine.

Windows also admits only the exact retina tray path and same-source PNG bytes,
with every image byte still scanned. Generated API descriptions use the existing
exact authored-context proof on both platforms, retaining original non-email
checks. Unknown emails, wrong contexts and plain/UTF-16 credentials still reject.
Both source images are included in Desktop/Host Windows release inputs.
