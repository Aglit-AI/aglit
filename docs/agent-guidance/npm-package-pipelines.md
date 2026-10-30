# npm package pipelines

Computer Use CLI and SDK each own a discoverable `.aglit/pipelines.yaml`. Their
ordinary sequence packs/builds, publishes, and reads the exact public version back
from npm. Package source versions are immutable: change the committed version
before publishing changed bytes. An existing version with different integrity is
a release failure, never permission to overwrite or move another release's tag.

The CLI uses its existing closed artifact/privacy publisher. `--check` packs and
inspects without publishing; `--verify` reads public integrity without credentials
or a registry mutation. The wrapper and platform runtime selectors are separate:
publishing a wrapper does not establish that either signed platform runtime is
available. The default wrapper publisher requires both platform `runtime-*-latest`
selectors to have qualified descriptors and all public parts before uploading.
The npm client is pinned to 11.21.1 so pack and directory publication agree.

The SDK production build bundles both supported entrypoints, `@aglit-ai/sdk` and
`@aglit-ai/sdk/browser`, including workspace implementations and public declaration
closure. The installed package depends on public `undici`; it does not require
the private `types`, `crypto`, or `public-api-client` workspaces. Source workspace
dependencies remain in the development manifest. The staged public manifest
excludes them, build scripts, developer dependencies, and private build receipts.

`node packages/sdk/scripts/deploy.js --check` retains a package and checked receipt
under `~/.aglit-ai/pipelines/staging/sdk/<version>/` without publishing. Retries
reuse the same checked artifact and refuse changed bytes for that version. Every
tar member, header and payload passes the SDK privacy scanner. Normal publication
requires the current clean, obfuscated build and unchanged output inventory. It
reads the existing company publishing credential through the protected deployer
helper and publishes a directory, avoiding private npm `_from` paths.

SDK publication writes a retained intent before upload. An accepted upload waits
for npm availability; a retry observes that same integrity without uploading
again. An uncertain native upload result keeps the intent and requires provider
reconciliation before another upload. Public verification requires the expected
version, integrity, dependencies, company publisher identity, and default tag.

Discovery/configuration validation and local consumer import are source proof.
They do not establish installed Pipeline adoption, an unattended native command,
or successful public publication. Record those outcomes separately.

## Recovered CLI source

The ten-file wrapper 0.1.4 was recovered byte-for-byte from the retained checked
publication package for source `9815836ea2f46a078fb857dceb55ad2d85f7ab5f`. Its checked
tarball SHA-256 is
`1bf08f28bfab7c42a1ca0bf8be7820189cceaa9630e89873baa67b5e6f7f6d82`.
Only the development manifest's Pipeline scripts are added to those public files;
the publisher removes scripts before packing. This recovery retains the original
runtime selectors, updater quarantine/acceptance protocol, and native identity
checks.

## Signed runtime producer

`scripts/deploy/npm-desktop-runtime-release.cjs` reconstructs the v3 producer from
the retained public descriptor/parts contract. It admits the original native
Pipeline selected build, its exact clean source and current source-admission
receipt. `--preflight` checks that context without publication; `--prepare` runs
the existing native GitHub inspection and splits the admitted ZIP while its
allocation reader is held. Native signature, privacy and signing policy remain
required. No local development receipt grants Pipeline publication authority.

Each 64 MiB part and the descriptor is packed, fully framed/privacy inspected,
uploaded under a staging tag, and read back by exact public integrity. A separate
qualification package binds the native inspection receipt, archive hashes and
all public package integrities. Promotion requires that qualification, refuses
version downgrades and reads the selected tag back. Retained upload intents stop
uncertain uploads from being replayed. Redundant generated part copies are
removed after successful publication; original signed artifacts and receipts stay.

Desktop's existing canary/stable deployment command runs npm before GitHub upload
to avoid holding npm delivery behind the large GitHub transfer. Existing gate
identities and canary-before-stable progression remain unchanged. Stable npm still
depends on the existing GitHub canary verification through that progression;
independent named-stage gates have not been introduced or approved. Local byte
compatibility and privacy proof do not establish unattended installed-Pipeline
execution. Record native source admission and the actual live outcome separately.
