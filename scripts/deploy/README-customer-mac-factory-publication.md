# Public customer Mac factory archives

The signed customer installer catalog pins one immutable HTTPS `.tvm` URL, byte
length and SHA-256. The public API serves that archive at
`/api/downloads/customer/mac/factories/<sha256>.tvm`. It never redirects to a
caller-selected URL or exposes general artifact storage access.

GitHub Releases is the only public archive source. The fixed repository is
`Aglit-AI/host-app-release`. Each archive uses the separate prerelease tag
`factory-mac-<sha256>` so VM parts never enter an installer version's closed asset
inventory or its updater feed. Its only assets are `factory-manifest.json` and
`factory-000000.part`, `factory-000001.part`, and so on. Each part is 128 MiB;
only the final part can be smaller. The unchanged 64 GiB archive bound fits at
most 512 parts plus the manifest, within [GitHub’s 1,000-asset release limit](https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases). The closed
`customer-mac-factory-publication.schema.json` defines the manifest. There is no
latest pointer or public upload route. Missing/unpublished manifests are unavailable.

The manifest is the publisher's commit record. The release producer must admit
the actual signed native qualification observation and its bound first/cold
desktop checkpoint, verify the clean original factory archive against the
catalog, upload every part, and verify readback before publishing this record.
The catalog and checkpoint digests in the record refer to those real artifacts;
they are not caller-provided readiness flags. Do not write a manifest to bypass
missing qualification. Adding this download handler neither qualifies nor
uploads an image. The native producer below still requires the actual qualified
catalog inputs.

Run `publish-customer-mac-factory.cjs --input /absolute/private/input.json --plan`
on the original physical Mac after the qualification app and clone have stopped.
The input is the closed `customer-mac-factory-publication-input.schema.json`
object: its kind and the exact fresh qualification candidate directory are the
only selectors. It accepts no URL, credential, digest or readiness override.
The producer reads the real observation and its checkpoint, binds the current
native host/owner and enrollment, checks both distinct first/cold boots with GUI,
SecureToken, volume ownership and security policies, and admits the actual signed,
notarized app and helpers. The archive remains under held-file/hash custody.
The producer must come from the same clean frozen source as that qualification's
build input. The canonical builder also writes `qualification-build-receipt.json`
beside the candidate: transfer that exact native receipt with the signed app.
Publication binds its source/material/ASAR/archive/helper pins to the actual files;
it never substitutes a receipt from a reconstructed source claim.
It also requires `qualification-completion.json`, bound to the exact observation
bytes and written by the native app only after VM, consumer and custody cleanup
all succeed. Publication independently rejects native holders of both imported
and clone disk/config/NVRAM files, including orphaned Virtualization providers
whose arguments contain no VM identifier. A first-desktop observation left by a
failed cleanup remains evidence and cannot become publication readiness.
Failed or missing native observations/completion reject before credentials or
output creation. Plan performs native admission and hashing without cloud writes.

`node scripts/deploy/publish-customer-mac-factory.cjs --input /absolute/private/input.json --local-stage`
repeats that same genuine qualification admission and creates a
new private `customer-factory-local-stage-<uuid>` directory with the catalog,
bundle manifest, four signed helpers, part manifest and an independently hashed
APFS clone named `factory.tvm`. It never opens GitHub storage or creates a draft,
and its receipt says `local-qualified-bundle-prepared` and `published:false`.
The archive and existing qualification profile remain unchanged. Unsupported
clone filesystems fail without a full-copy fallback; partial new output is kept.
Use this mode from the qualification's actual clean tooling source. It does not
admit an old observation without completion or replace a failed qualification.

The ordinary signed Mac app can consume that exact archive through **Use
downloaded mini computer** before setup starts. Its native file picker accepts
one `.tvm` file owned by the current user. The app admits its signed qualified
catalog first, holds the original file and parent directory, verifies the entire
catalog-pinned size and SHA-256 before accepting selection, and verifies them
again while copying to the fresh owned setup directory. No path, alternate URL,
digest or readiness claim is accepted from the renderer. Selection lasts only
for the current app/OS session. Native import, account enrollment, first/cold
desktop checks and runtime admission are unchanged; local staging alone proves
none of those ordinary installed-app outcomes. The catalog's immutable HTTPS
URL stays unchanged, and the normal network download remains available when no
file was selected. This permits private local acceptance without publication.

`--stage` uploads parts to a private GitHub draft using the existing machine's
GitHub login and reads every part back. `--publish` repeats the native admission,
uploads and reads back the final manifest, then publishes that exact draft as a
prerelease. It verifies the fixed repository identity and empty-source main tree;
release tags point only to that public empty-tree commit. No source files, private
history, identity material or helper binaries are uploaded. No credential or IAM
grant is created. GitHub authentication is confined to its API/upload hosts and
never sent to its public asset CDN.

Existing assets are accepted only when their complete bytes are identical; they
are never overwritten or deleted. A timeout preserves the original inputs and
any draft/public release for exact resumption. The final manifest is never written
ahead of verified parts. After publication the producer streams and hashes the
real public HTTPS archive before recording `published-https-bytes-verified`.
A missing API deployment or interrupted final readback cannot become a verified
publication receipt. Plan remains read-only and requires no GitHub authentication.

Stage/publish retain a new private `customer-factory-publication-<uuid>` directory
with the catalog, exact admitted native helpers, build-only bundle manifest and
receipt. All four catalog proof references use the actual complete checkpoint's
SHA-256: that checkpoint contains the enrollment, first/cold GUI, SecureToken and
volume-owner evidence. No independent proof or runtime-readiness claim is invented.
The CLI uses the existing work wrapper and low-resource runner. It neither
starts a VM nor modifies or deletes any original input.

The handler reads at most 256 KiB of manifest data and streams one GitHub asset body at a
time under consumer backpressure. It checks each part's byte length and SHA-256
and the complete archive's length and SHA-256. A missing, truncated or corrupt
part errors the stream. Disconnect cancels the active body, including a part
whose fetch was pending. The native customer consumer independently verifies
the entire catalog-pinned archive before importing it. Installer multipart
limits remain separate from the factory's 64 GiB bound.

The OpenAPI contract declares this exact GET as a metadata-free exception. The
consolidated parent authentication boundary admits only lowercase digest names
and the `.tvm` suffix; other methods and arbitrary paths retain default-deny
authentication. Unknown queries reject before GitHub reads. No R2 binding, fallback or arbitrary
asset URL is used by this route.

Validate with canonical public API generation, a focused TypeScript compilation
of `customer-factory-download.ts`, CJS syntax checking, and actual public
download/hash checks after the owning release workflow deploys it. Follow
`AGENTS.md`: do not add or run automated test or formatting tooling.
