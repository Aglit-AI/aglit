# Full desktop release storage

R2 VM images are independent of app installers. After the October 4 cleanup,
`aglit-vm-images` contains the captured Windows image (145.6 GB) and Mac Tart
export (44.4 GB). `packages/pipeline-app/data/managed-vm-images.json` and each R2 chunk manifest are
the restore source of truth. App release storage flags never move or delete VM images.

For full installer releases using `packages/desktop-app/scripts/deploy.js`:

```sh
AGLIT_DESKTOP_RELEASE_STORAGE=github pnpm --filter @aglit-ai/desktop-app run deploy
AGLIT_DESKTOP_RELEASE_STORAGE=r2 pnpm --filter @aglit-ai/desktop-app run deploy
```

GitHub is the default. Unknown values fail before build/publish. Managed host
rollouts keep their existing transport. Runtime/model assets remain on their
existing GitHub release path, so R2 installer releases still require GitHub CLI
authentication. Signing, notarization, security scans and packaged smoke gates
apply to either installer backend.

R2 mode uses the existing deployment credential resolver and private
`aglit-package-artifacts` bucket. It uploads bounded 64 MiB chunks under a unique
upload directory. Assets must match the version and updater manifest. Chunk
manifests and latest download pointers publish only after smoke checks pass.
Failed staging can leave unreferenced chunks; they must be cleaned up by manifest
reference, never by a blanket expiration of active release uploads.

Set Worker configuration `PUBLIC_API_DESKTOP_RELEASE_STORAGE=github` to bypass
R2, `r2` to serve R2 only, or leave it unset for automatic R2-first selection.
Production currently pins this setting to `github` in `packages/public-api/wrangler.toml`.
For an R2 release, publish the R2 installers first, then deploy the Worker setting
`PUBLIC_API_DESKTOP_RELEASE_STORAGE=r2` to serve them.
When changing an existing release from R2 back to GitHub, set the Worker to
`github` after the GitHub release is published.

The authenticated desktop release API otherwise reads R2 first, then GitHub when no R2
release/object exists. `PUBLIC_API_DESKTOP_RELEASE_ALLOW_GITHUB_FALLBACK=0`
explicitly disables GitHub; unset or `1` enables it. Private GitHub releases use
`PUBLIC_API_DESKTOP_RELEASE_GITHUB_TOKEN` and API asset URLs. User authentication
or a verified managed-device signature is still required for release metadata,
updater manifests and installers. Re-enabling GitHub does not make these routes
public or change repository visibility.

```mermaid
sequenceDiagram
  participant D as Full app deploy
  participant S as Selected installer storage
  participant A as Authenticated download API
  D->>D: Resolve github/r2 flag; build and validate package
  D->>S: Stage installers
  D->>D: Packaged smoke checks and publish readiness
  D->>S: Publish release/latest pointers
  A->>A: Authenticate user or device signature
  A->>S: Read R2 release, or GitHub fallback
  S-->>A: Metadata, updater manifest or asset bytes
```

Choosing GitHub for future uploads does not remove previously published R2
releases. R2-first reads remain backward compatible; retire old R2 latest pointers
only after verifying the replacement GitHub release and updater assets.


## Customer unmanaged host channel

The authenticated `/api/users/me/desktop/customer-releases/{platform}` metadata,
`assets/{assetName}`, and updater manifest routes use only
`desktop/customer-releases/{platform}` in the existing private artifact bucket.
They do not inherit fleet prefix overrides or GitHub fallback. Metadata URLs and
updater asset URLs stay in the customer channel. Existing `/desktop/releases/`
routes and release destinations retain their fleet behavior.

Publish reviewed, signed customer installers to this separate namespace, with
`latest.json` metadata and assets including `customer-installer.json`. Multipart
customer assets must keep every part under
`desktop/customer-releases/{platform}/assets/{assetName}.parts/`; a manifest that
references fleet keys or another asset is rejected before part reads. Stage and
validate first, then promote the customer pointer through the existing sole
publisher. This API change alone does not publish an installer or prove installation.

Customer web downloads pin manifest and installer reads to
`customer-releases/{platform}/versions/{version}/assets/{assetName}` (version format
`vMAJOR.MINOR.PATCH`). Store that immutable version under
`desktop/customer-releases/{platform}/versions/{version}/assets/`; a missing version
never falls back to the latest pointer. Metadata/latest updater routes remain the
channel discovery surface, while pinned asset URLs prevent a later promotion
from changing the manifest or installer selected by the customer.

The qualified publisher commits a closed `publication.json` under
`desktop/customer-releases/{platform}/versions/{version}/` after every staged
object passes byte readback and the existing native acceptance gate, before
moving `latest.json`. This immutable record binds source, platform, version,
release metadata and the exact installer manifest SHA-256. Pinned public reads
admit that version's record and manifest, independently of the current latest
pointer. Missing or invalid records, source/digest mismatches and unpublished
staged assets return 404. Public exposure remains limited to the manifest and
installer; authenticated updater routes keep their existing channel behavior.

The entire selected immutable destination allowlist includes the publication
record before staging starts. An existing record or partial stage fails closed;
the publisher never overwrites it or reconstructs a historical publication from
retained assets. Releases produced before this record exists need their original
owner's reviewed qualification/publication procedure; do not backfill a record
merely because old installer bytes or a latest pointer are present. An interrupted
record/latest write retains the original pending intent and verified operations;
it does not authorize a new upload or replay. Native/privacy acceptance remains
required before the first pipeline R2 write and is re-admitted before publishing.

```mermaid
sequenceDiagram
  participant P as Qualified customer publisher
  participant R as Existing private R2 bucket
  participant C as Public pinned download
  P->>R: Preflight all immutable assets and version record
  P->>R: Stage assets and verify exact readback
  P->>P: Re-admit original native acceptance
  P->>R: Commit version publication.json and verify readback
  P->>R: Promote latest.json and verify readback
  C->>R: Read requested version publication.json
  C->>R: Verify bound manifest and stream exact installer
  Note over C,R: A later latest promotion does not change version admission
```
