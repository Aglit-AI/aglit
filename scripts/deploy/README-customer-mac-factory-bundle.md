# Mac factory resources in shared installers

Normal Mac customer packaging requires a real qualified factory catalog and its
three signed native helpers. Missing material stops packaging before the restore
helper is compiled; no placeholder catalog or readiness assertion is generated.
The ordinary installed consumer remains the authority for runtime admission.

After actual native factory qualification, prepare a new protected source-bound
resource directory containing these fixed leaves:

- `customer-mac-factory-bundle.json`
- `customer-mac-factory.json`
- `customer-tart-channel`
- `customer-mac-vnc-client`
- `customer-guest-desktop-observer`

The first file follows `customer-mac-factory-bundle.schema.json`. Its
`sourceCommit` is the actual clean application release revision; every size and
SHA-256 comes from the catalog or signed helper bytes. The catalog must pass the
same closed qualified-catalog parser used by normal installed setup. Its
transport and desktop-payload pins must match those bytes. None of these files may
contain passwords, private keys, OAuth accounts, user profiles or a factory-build
qualification input. Helpers must be arm64 and carry the exact Aglit Developer ID
and hardened runtime. Source files and their parent must be canonical, owned,
single-link regular files without group/world write access.

Canonical application compilation produces the pure
`customer-mac-factory-package-admission.js` entry. It exports only the existing
JSON/catalog parsers, with no native or runtime actions. Set the build-only
`AGLIT_CUSTOMER_MAC_FACTORY_BUNDLE_MANIFEST` to the absolute bundle-manifest path
when using `electron-builder.customer.config.cjs` or `package-customer-mac.cjs`.
The former retains its private in-memory byte pins across resource copying and
verifies all four actual copied resources after the common `afterPack` hook,
before application signing. The latter verifies those resources in the already
signed/notarized app before creating or accepting distribution artifacts.
The normal shared application preserves its application identity and common
Chrome resources. Build-only qualification source stays outside its entry graph
and is excluded by the common application-file filter.

This is source wiring, not a qualified catalog, signed bundle, installer build or
native acceptance result. The prepared signing packet predates these additional
desktop helpers; it cannot be relabeled as their signing evidence. Actual signed
resources, qualification outcomes and final package observations remain required.
