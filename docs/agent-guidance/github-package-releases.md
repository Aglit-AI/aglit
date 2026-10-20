# Fast GitHub installer releases

Both packages use one `package-github-release.yml` workflow. The public
`Aglit-AI/host-app-release` repository contains host installers; the public
`Aglit-AI/desktop-app-release` repository contains desktop runtime installers.
Both repositories have empty source trees: release assets only, with no README,
source code, configuration, build log or generated release notes. Each app uses
a single `v<version>` release with Mac and Windows assets. The
installed host manages VM setup while desktop code runs inside the VM.

```sh
pnpm --filter @aglit-ai/host-app release:github --platform mac
pnpm --filter @aglit-ai/desktop-app release:github --platform mac
```

Use `--platform win` on the native Windows builder. These targets build from a clean
committed source on master, inspect native artifacts locally before their first
upload, and dispatch the shared promotion workflow. An already-built candidate can
supply `--release-dir <absolute-directory> --source <exact-commit>`. Source version
must match the selected package manifest. The original native signing and fresh
customer setup prerequisites still apply; the target does not invent a factory
catalog, signing identity, credential, or acceptance receipt.

The host has no bundled product renderer or direct public-api package dependency.
It loads the existing hosted Console UI and retains only a static offline retry
page. Its native main/preload still own VM setup, provisioning, consent, identity,
SDK routing, and VM lifecycle. Guest code and provider execution stay in the VM.
The host compiler rejects shared UI and React/CSS framework imports.

## Installer and update policy

The host keeps Developer ID signing and notarization on Mac. The dedicated desktop
GitHub target keeps Developer ID signing, including the DMG, and skips notarization.
Windows targets require valid Authenticode signatures unless the release explicitly
selects the user-accepted unsigned Windows policy. The host's Windows output
also includes a ZIP so the native installer can be compared to its update payload.
Unrelated managed rollout and signing policies retain their existing behavior.

The two app repositories have independent ordinary `v<version>` tags and latest
pointers, so desktop updates cannot select a host installer. Set the public
worker's `PUBLIC_API_CUSTOMER_RELEASE_STORAGE=github` only after native acceptance
and a verified host publication. Its existing customer download/update routes
read only `host-app-release`; desktop routes read `desktop-app-release`. Without
that setting the existing R2 customer channel remains selected. Both retain
`Aglit AI`, bundle identifier `ai.aglit.desktop`, their existing installer filenames
and updater manifest formats. VM runtime changes do not require a host rebuild.

Each platform has exactly five assets: installer, update payload, blockmap,
updater YAML and `github-release-mac.json` or `github-release-win.json`. The shared
workflow serializes promotion by app. The first OS publishes the version; the
second appends only its five distinct files without clobbering the first OS.
Its receipt is uploaded last. Readers select a complete platform independently
and retain its previous complete version while the other platform publishes.
Unknown/duplicate asset names are rejected. An interrupted append is preserved
for inspection; the publisher does not replace or automatically replay it.

The worker admits only published, non-prerelease host releases. The native Windows
inspector records the valid certificate's public publisher binding, or the explicitly
accepted unsigned Windows policy, in the selected platform receipt.
The shared pure contract generates the customer manifest and version-pinned updater
YAML from the inspected names/hashes. Public download metadata still exposes only
installer/manifest names, types and sizes. Binary streams verify SHA-256 and size;
GitHub credentials go only to the fixed GitHub API, never to CDN redirects or users.
Public host releases can also be read without a server token; a configured token
is optional and raises the GitHub API request allowance. No credential enters the
installer, public manifest, download URL or CDN request.
Malformed/missing receipts or releases return unavailable. The same GitHub release
holds both platforms; the API proxies the verified assets.

## Privacy and promotion

Only an exact installer, update ZIP, blockmap, regenerated updater YAML and closed
hash manifest may be uploaded. No glob selects source archives, logs, debug YAML,
profiles, workspace data or generated git-history release notes. The old direct
installer uploader is disabled. Build logs remain in ignored private local staging.

The local inspector checks ZIP paths, nested ASAR/archive contents and the mounted
Mac or extracted Windows installer without executing the app. Installer and ZIP
inventories must match. It rejects private state paths, company-asset directories,
email addresses, recognizable keys/tokens, credential URLs, private network names
and developer profile paths. Unknown containers, incomplete scans and signature
failures stop the target. Diagnostics expose only categories. This is intentionally
strict: a rejection requires inspecting the actual build privately, not suppressing
the scanner or claiming that all possible secrets are detectable by pattern matching.

Public Electron bytes are admitted through `public-vendor-provenance.json`, whose
source archive digest comes from the frozen Electron package checksums. An exact
known license file retains upstream credits. The Mac framework must match its
known public code prefix; only bounded signing-size fields may vary, and every
new signature byte is scanned. Nonzero unused signature padding must match the
original public allocation, fetched from the fixed upstream archive and verified
against both the frozen archive and framework SHA-256. This download is bounded,
uses no GitHub credentials and is retained only within the inspection process.
Changed code, changed licenses, unknown paths,
extra/trailing data and malformed native structures reject. Application ASARs,
native Aglit helpers, profiles and other resources receive the full privacy scan.
Both payload source and the local release tooling must be clean reviewed source
on master before even a draft upload; an older payload cannot select an
unreviewed local privacy policy.

The workflow checks the draft's exact asset inventory, downloads and independently
inspects the real bytes, verifies source ancestry/version and generated updater
hashes and rechecks that the remote draft is unchanged. An existing version accepts
only the missing platform when the other platform has exactly its five assets;
existing platform assets are never replaced. Publication uses fixed release notes.
Its token is never passed to the archive inspector or native subprocesses. Both
release repositories are public. Only inspected, allowlisted assets may be uploaded;
source, logs and configuration remain private.
A successful source check or draft upload alone is not a completed release.

## Timing evidence

Native builds save `timings.jsonl` and `timing-summary.json` in their ignored
`release/github-build-*` workspace. Records contain stage names, durations and
outcomes, with no identity, path, command or credential fields. Timers surround the
actual Mac app signer, native provenance signing, Windows KMS SignTool calls, host
app notarization, DMG creation/signing/notarization, ZIP creation, inspection and
uploads. Desktop notarization is recorded as explicitly skipped, not measured.
Apple submission/wait/stapling time is notarization time, not signing time.

Package totals include nested work and must not be added to signing subtotals.
A certificate-store signer without an instrumented callback remains unmeasured;
never infer its signing time from file mtimes. Report unavailable phases honestly.
