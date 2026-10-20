# Mac customer package from an official vendor image

The explicit `AGLIT_CUSTOMER_SETUP_SOURCE=official-vendor-image` build mode emits
`aglit-customer-controller-entry-v2`. It packages the existing guest baseline,
public fleet exclusions, and signed restore helper used only for native disk
capacity. It requires no Aglit factory archive, catalog, or qualification receipt.
The installed controller owns the pinned official image selection and local
bootstrap. Existing v1 factory packages and managed existing-VM packages retain
their original contracts.

The vendor entry requires `hostUpdateProtocol: "warm-generation-v2"`, matching
the separate vendor generation protocol. Release inspection reads that marker
from the signed app before issuing the release receipt. The v2 protocol is
accepted only for Mac Host releases; factory and Windows releases keep v1.

Four genuine inputs are required:

- `AGLIT_CUSTOMER_GUEST_BASELINE_MANIFEST`
- `AGLIT_CUSTOMER_FLEET_PUBLIC_KEYS`
- `AGLIT_CUSTOMER_RESTORE_HELPER_MANIFEST`
- `AGLIT_CUSTOMER_VENDOR_BOOTSTRAP_MANIFEST`

The bootstrap manifest must be the fixed leaf
`AglitVendorBootstrap.bundle/Contents/Resources/customer-vendor-bootstrap.json`
inside the native producer's Developer ID signed resource bundle. Its seal binds
the helper, public manifest, and internal compilation receipt. Packaging checks
the exact source hashes, compiler receipt, signed helper hash, normalized code,
publisher, identifier, hardened runtime, and absent entitlements. It copies only
`customer-vendor-bootstrap` and `customer-vendor-bootstrap.json` into the Host and
preserves the helper's original signature through app signing. A bare manifest
does not confer authority.

The optional `AGLIT_CUSTOMER_MAC_GUEST_ARCHIVE` remains the exact native guest ZIP
bound to the baseline. A present invalid resource fails; it cannot fall back to
an unpinned archive. Factory resources, Windows resources, and managed build
flavors cannot select the new mode.

Package CD uses the separate `aglit-package-cd-mac-host-input-v2` selector with
`setupSource: "official-vendor-image"`, `notaryProfile`, and the four input pins
above under `inputs`. Every pin contains an absolute canonical `path` and full
`sha256`. The selector stays private mode 0600. Its full content identity changes
when either the mode or any pin changes, including at an unchanged Git revision.
Missing or invalid material leaves the Host waiting before source fetch or
dependency installation. No factory claim or ready receipt is fabricated.

The package still requires the existing Developer ID signing identity and usable
Keychain notary profile, App/DMG notarization and stapling, resource copy checks,
privacy inspection, and ordinary canary/production verification. Successful
packaging alone does not prove first setup, Codex sign-in, or native permissions.
