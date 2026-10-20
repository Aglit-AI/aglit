# Desktop and Host release distribution

Full Desktop installer publication uses the reviewed GitHub release path only.
The Desktop deploy command has no R2 installer-storage selector. Preserve its
existing source, signing, notarization, security and publication gates.

The authenticated Desktop and customer release metadata, updater YAML and asset
proxy routes have been retired, including their root aliases. They are not an
update source or a fallback for GitHub. Installed updaters consume the qualified
public GitHub package contract directly.

The metadata-free public customer download interfaces remain:

- `/api/downloads/customer/mac` and `/api/downloads/customer/windows`
- Their exact version-pinned installer and installer-manifest download routes
- `/api/downloads/customer/mac/factories/{archiveName}`

These routes retain the existing qualified GitHub receipt and fixed asset-name
checks. They expose admitted public installer information, not user, device or
fleet metadata. Installer redirects remain bound to the admitted version and
filename; factory downloads retain their existing signed publication contract.

## Independent artifact storage

Existing R2 VM images, factory inputs and private customer artifact publication
are independent of updater distribution. Preserve their original ownership,
publication records, immutable asset readbacks and native acceptance gates.
The customer-only helpers in `scripts/deploy/desktop-release-storage.cjs` remain
available to those existing producers. They cannot stage a fleet Desktop feed.
This retirement does not delete retained objects, move employee devices or grant
new publication authority. Keep current and rollback data and unknown outcomes
until their existing owner-aware retention procedure admits a change.
