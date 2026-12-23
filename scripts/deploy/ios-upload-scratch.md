# Native iOS upload scratch custody

`ios-upload-scratch.cjs` instruments only new altool child invocations. It never
adopts or removes earlier `AglitAI.ipa-*` directories in the native user temp root.

```js
const scratch = await prepareUploadScratch({ sourceRoot: envRoot });
const result = spawnSync('bash', ['-lc', originalCommand], {
  ...originalOptions,
  env: { ...originalEnvironment, ...scratch.env },
});
const cleanup = await scratch.complete(result, semanticUploadSuccess);
```

Keep the original spawn mode and arguments. Pass the original complete spawn
result, including its native child PID. Semantic success requires exit zero,
no signal/start error and no altool error or agreement failure. The helper also
rejects altool error markers itself. Its returned environment contains only
`TMPDIR`, `TMP` and `TEMP`; never assign it to the parent process environment.

`complete` returns `{ disposition, reason, evidence }`, with `disposition` equal to
`removed`, `deferred` or `preserved`. Cleanup deferral must not change an otherwise
verified successful upload into an unresolved upload checkpoint or cause another
upload. A failed or unverified upload initially retains its scratch. Admission can fail
before altool starts when identity, source provenance, bounded inventory or
pending capacity cannot be established.

Each private unpredictable scope is under
`~/.aglit-ai/pipelines/release-artifacts/.ios-upload-scratch/<uuid>/work`. Its private audit
capsule is created before child scratch allocation. The record binds the original
source checkout root and revision, UID, native process occurrence, hardware UUID,
stable APFS Data volume UUID, helper digest and created directory identity. It
contains no upload arguments, credentials, stdout or stderr.

Bounds are 4,096 capsules, eight pending scopes, 2 GiB of pending logical payload,
256 MiB of audit files, 100,000 total journal entries and 4,096 entries/1 GiB in
an individually removable payload. File hashing and native commands share a
45-second deadline. Unknown, linked, special, foreign-owned or changed entries
are preserved. A bound stops further allocation; no evidence is silently pruned.
The audit count and byte limits are deliberate admission stops, not unlimited
retention or authority to discard previous records.

Before each upload, both the Staging capacity check and allocation close every
finished scope under the admission lock, then count what is left:

- successful uploads whose cleanup was interrupted;
- failed uploads: altool ran, then exited nonzero or was stopped. A retry starts
  over, so the temporary files have no further use;
- uploads that logged an error but exited zero, when the receipt and log of the
  `ios/staging` or `ios/testflight` step show that Apple processed the build.

The audit record keeps the original result. An exit of zero without that proof,
and an upload with no recorded result, stay put and still count. Closing uses at
most half of the time budget; the next upload continues with the rest.

To check one receipt by hand, inspect the original closed TestFlight command on
its Mac with
`node scripts/deploy/ios-upload-scratch.cjs --inspect-testflight RECEIPT_UUID`.
Use `--collect-testflight` with that same receipt only after verification.
The helper requires a single successful delivery and exact scratch reference
in the complete log, a processed build (Production must also print the same
finished build number), the
original source and time range, and an intact zero-exit terminal record.
It keeps that terminal record and the receipt and log digests alongside the
delivery ID. Existing native closure and journal checks still apply. No
upload, publication, or change to the capacity limits occurs.

Cleanup requires the child PID to be absent, complete bounded
native process and `lsof` cwd/open/mapped-file inventories, no remaining relevant
altool/Transporter process and unchanged device/work ownership. It freezes a full
content-hashed per-file intent before unlinking. Each file is rehashed through a
held nofollow FD and identity checked before unlink. Directories are removed only
by exact identity and empty-directory removal. Every removal has an fsynced
journal entry. No recursive removal command is used. The record sets
`nativeScratchReferenceClosureVerified: true` for that exact scope and retains
`nativeDescendantClosureVerified: false`: these current inventories do not prove
historic descendant genealogy.

The next preparation reconciles finished scopes.
It requires the old owner to be absent, unchanged hardware/UID/volume, the
original work identity, the original terminal-result binding and the exact
private deletion intent. Missing entries from that intent can represent completed
unlink operations; every remaining entry must still match, with no new entries.
The same intent is retained rather than regenerated. Original journal segments
are preserved. Unknown state, changed files, missing custody, eight interrupted
journal segments or unavailable native evidence defer reconciliation.

Filesystem device numbers are not persistent identity across reboots. The record
uses the native APFS volume UUID plus inode/birth/metadata identity instead.
Successful source qualification does not establish installed adoption, prove
that altool honors its environment, or reclaim old uninstrumented scratch.
