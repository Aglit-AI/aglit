# Mac factory resources in shared installers

Normal Mac customer packaging requires a real qualified factory catalog and its
four signed native helpers. Missing material stops packaging before the restore
helper is compiled; no placeholder catalog or readiness assertion is generated.
The ordinary installed consumer remains the authority for runtime admission.

After actual native factory qualification, prepare a new protected source-bound
resource directory containing these fixed leaves:

- `customer-mac-factory-bundle.json`
- `customer-mac-factory.json`
- `customer-tart-channel`
- `customer-mac-vnc-client`
- `customer-guest-desktop-observer`
- `customer-tart-lifetime`

The first file follows `customer-mac-factory-bundle.schema.json`. Its
`sourceCommit` remains the original native factory qualification tooling revision;
it must never be rewritten as a later host release revision. Every size and
SHA-256 comes from the catalog or signed helper bytes. The catalog must pass the
same closed qualified-catalog parser used by normal installed setup. Its
transport and desktop-payload pins must match those bytes. None of these files may
contain passwords, private keys, OAuth accounts, user profiles or a factory-build
qualification input. Helpers must be arm64 and carry the exact Aglit Developer ID
and hardened runtime. Source files and their parent must be canonical, owned,
single-link regular files without group/world write access.

A later frozen host revision may reuse this exact manifest, catalog and helper
bytes when the original qualification revision is its Git ancestor and all eight
authored factory worker/desktop checkpoint, bootstrap transport, guardian,
recovery and runtime-handoff schema files in `admitFactoryHostCompatibility`
remain byte-identical. Their actual checkout bytes are pinned to those committed
contracts and rechecked during packaging. Missing history, changed contracts or
changed source bytes fail closed. No compatibility assertion is accepted from a
caller and no qualification, catalog, helper source or checkpoint is relabelled.
The current compiled catalog parser and all existing signed-helper, copied-byte
and publisher checks still run. This source compatibility is not native runtime
acceptance: the genuine original first/cold/cleanup evidence remains independently
re-admitted by the existing final installer acceptance producer on the original
physical host. Packaging does not require that private physical-host profile in
the build guest. Reusing the original catalog preserves installed VM catalog
bindings; do not republish it merely because the host app source changes.

Canonical application compilation produces the pure
`customer-mac-factory-package-admission.js` entry. It exports only the existing
JSON/catalog parsers, with no native or runtime actions. Set the build-only
`AGLIT_CUSTOMER_MAC_FACTORY_BUNDLE_MANIFEST` to the absolute bundle-manifest path
when using `electron-builder.customer.config.cjs` or `package-customer-mac.cjs`.
The former retains its private in-memory byte pins across resource copying and
verifies all five actual copied resources after the common `afterPack` hook,
before application signing. The latter verifies those resources in the already
signed/notarized app before creating or accepting distribution artifacts.
The normal shared application preserves its application identity and common
Chrome resources. Build-only qualification source stays outside its entry graph
and is excluded by the common application-file filter.

This is source wiring, not a qualified catalog, signed bundle, installer build or
native acceptance result. The prepared signing packet predates these additional
desktop helpers; it cannot be relabeled as their signing evidence. Actual signed
resources, qualification outcomes and final package observations remain required.
