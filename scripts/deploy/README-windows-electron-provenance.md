# Exact Windows Electron provenance

This content proof reproduces the existing Electron-builder Windows resource
edit. It does not normalize a candidate PE or admit an arbitrary candidate hash.
Its scope is unsigned Electron **43.4.1 win32-x64**, app-builder-lib **26.15.3**
with the source-pinned patch, resedit **1.7.2**, and pe-library **0.4.1**. Another
version, extra edit, signature, fuse change, or resource layout fails closed.

The fixed JSON packet pins the official Electron ZIP and unique `electron.exe`
member by full size/SHA-256. It also pins all three npm tarballs by full
size/SHA-256/SHA-512 SRI and every byte of the 57-module CommonJS source closure.
The observed original lock digest is provenance history; current source must
still bind the exact package SRIs, dependency edges and builder patch bytes.
No code is loaded from installed packages, environment hooks or caller paths.
The packet itself has a fixed digest in both helpers.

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
   sibling_asar, asar_length, source_commit)` reads only the retained sibling's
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

Existing Mac vendor behavior and existing scanner files are unchanged by these
new files. Scanner integration and native runtime admission are separate owned
changes; the helper alone does not activate a privacy exception.

## Engine API and framing

The engine exports one async function:

```js
proveWindowsElectron({
  candidate,       // Buffer: exact candidate PE, 235533824 bytes
  asarHeader,      // Buffer: actual raw JSON from the same closed sibling ASAR
  officialExe,    // Buffer: unique hash-verified official Electron member
  sourceLock,     // Buffer: fixed current source pnpm-lock.yaml
  builderPatch,   // Buffer: exact source-pinned builder patch
  moduleSources,  // closed object of all 57 packet IDs -> verified Buffer bytes
  sourceCommit,   // actual inspector source context, canonical 40-hex SHA
})
```

All buffers and code identities are checked before executing public module code.
The exact upstream `integrity.js` hashes the retained header. The exact upstream
`electronWin.js` appends `INTEGRITY/ELECTRONASAR` using the verified resedit and
pe-library closure. Its read/write capabilities point only to memory buffers;
its log capability is silent. The candidate is never written, executed, stripped
or repaired. The generated buffer must equal **every candidate byte**, including
all headers, sections, resources and trailing bytes. A one-byte mismatch fails.

CLI stdin is a four-byte little-endian metadata length, UTF-8 metadata JSON
(maximum 1 MiB), then exactly these binary buffers in order: official executable,
candidate, raw ASAR header, source lock, builder patch. Metadata has exactly:
`version`, `sourceCommit`, `candidateBytes`, `officialExeBytes`, `asarHeaderBytes`,
`sourceLockBytes`, `builderPatchBytes`, and `moduleSources` (canonical base64).
The adapter yields this framing without creating an executable file. Unknown
fields, missing/extra bytes, noncanonical base64 and all size mismatches fail.

Stdout is one bounded JSON object (version 1,
`aglit-public-windows-electron-byte-proof-v1`) with `sourceCommit`,
`candidateBytes`, `candidateSha256`, `asarHeaderBytes`, `asarHeaderSha256`,
`officialMemberSha256`, `officialArchiveSha256`, `sourcePacketSha256`,
`sourceLockSha256`, `builderPatchSha256`, and `moduleClosureSha256`. There is no
caller-selected pass flag or candidate-hash allowlist. Error output is static.
The CLI has a 180-second child deadline; the owner must bound the entire public
source download/stream/child operation too. Frames are at most about 508 MiB;
allow roughly 2 GiB of transient interpreter memory under the normal native
resource queues. No watches, servers, App launches or persistent processes exist.

## Source evidence and validation limit

The retained original Windows proof reproduced source
`029825d4f4d2378e28c54d31429b3228fb2c33cb` in memory with its actual sibling header:
235,533,824 generated bytes equaled all packaged bytes, SHA-256
`0f81e14525e8d929e994f9b73faddf6f7dd5babc6fd5d17d4aae0fc65b9ea8a1`.
That measured candidate digest is historical evidence, **not** an admitted row.
A later source cut must reproduce its actual own sibling/candidate. The fixed
builder/hash entry files in that proof match the official npm files exactly.

This source change is checked with CJS/Python syntax, exact official public
archive/SRI/module hashes and lock/patch/source inspection. No native payload is
reread by its author for this change. Actual invocation of this reusable engine
and end-to-end scanner integration remain native qualification work. No test
files/runners, production exceptions or public release actions are included.
