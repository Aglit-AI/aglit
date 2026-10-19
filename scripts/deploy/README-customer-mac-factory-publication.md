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
uploads an image. A native publication producer and the actual qualified
catalog remain release prerequisites.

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
