# Public customer Mac factory archives

The signed customer installer catalog pins one immutable HTTPS `.tvm` URL, byte
length and SHA-256. The public API serves that archive at
`/api/downloads/customer/mac/factories/<sha256>.tvm`. It never redirects to a
caller-selected URL or exposes general artifact storage access.

The existing private `AGLIT_ARTIFACTS` bucket stores this archive in the fixed
`desktop/customer-factories/mac/<sha256>/` namespace. The closed
`customer-mac-factory-publication.schema.json` describes its `manifest.json`.
Each fixed 64 MiB part lives under `parts/000000`, `parts/000001`, and so on; only
the final part can be smaller. There is no latest pointer and no public upload
route. A namespace without an admitted manifest is unavailable.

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

`--stage` uploads fixed parts privately through existing machine Cloudflare
authority and reads every part back. `--publish` performs the same work, repeats
native admission, then commits the manifest with S3 `If-None-Match: *`. Existing
objects are accepted only when their complete bytes are identical; a timeout is
uncertain and preserves all inputs. This creates no IAM grants or credentials.
The final record is never written ahead of verified parts. After commitment,
the producer streams and hashes the real public HTTPS archive before recording
`published-https-bytes-verified`. A missing deployment or interrupted readback
leaves the committed record and original candidate available for exact resumption.

Stage/publish retain a new private `customer-factory-publication-<uuid>` directory
with the catalog, exact admitted native helpers, build-only bundle manifest and
receipt. All four catalog proof references use the actual complete checkpoint's
SHA-256: that checkpoint contains the enrollment, first/cold GUI, SecureToken and
volume-owner evidence. No independent proof or runtime-readiness claim is invented.
The CLI uses the existing heavy-work lease and low-resource runner. It neither
starts a VM nor modifies or deletes any original input.

The handler reads at most 256 KiB of manifest data and streams one R2 body at a
time under consumer backpressure. It checks each part's byte length and SHA-256
and the complete archive's length and SHA-256. A missing, truncated or corrupt
part errors the stream. Disconnect cancels the active body, including a part
whose fetch was pending. The native customer consumer independently verifies
the entire catalog-pinned archive before importing it. Installer multipart
limits remain separate from the factory's 64 GiB bound.

The OpenAPI contract declares this exact GET as a metadata-free exception. The
consolidated parent authentication boundary admits only lowercase digest names
and the `.tvm` suffix; other methods and arbitrary paths retain default-deny
authentication. Unknown queries reject before storage reads.

Validate with canonical public API generation, a focused TypeScript compilation
of `customer-factory-download.ts`, CJS syntax checking, and actual public
download/hash checks after the owning release workflow deploys it. Follow
`AGENTS.md`: do not add or run automated test or formatting tooling.
