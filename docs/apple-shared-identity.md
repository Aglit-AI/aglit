# Shared Apple app identity

The App Store iOS and macOS apps use bundle ID `ai.aglit.mobile`, Apple team
`JXF6MR68Q8`, and App Store Connect record `6754395814`. Keep the source packages
separate: `packages/mobile-app` produces the iOS app; `packages/host-app` produces
the sandboxed Mac `.pkg`. Their versions and build numbers are independent.
The direct-download Mac app retains `ai.aglit.desktop` (with `.dev` and
`.staging` environment identifiers). Its Desktop app and native helpers now use
Allen Wang’s Developer ID Application identity under team `JXF6MR68Q8`.
The private Desktop signing context pins leaf certificate SHA-1
`736f7c4a5fd0613affbea1085d3efcd9cd62d005`; its wrapped signing material stays in
the existing private deployer store, outside source. Rebuild the complete signed
Desktop and CLI together so helper admission and installer publisher checks agree.
The separate Host installer retains its existing signing policy and artifacts.

A signing-team change can require fresh macOS authorization; it does not transfer
Screen Recording or Accessibility grants. It also does not suppress macOS’s
periodic private-window-picker consent. Persistent Content Capture requires
Apple’s approval and a matching profile before its entitlement may be enabled.

Apple documents this distribution model in [Add platforms](https://developer.apple.com/help/app-store-connect/create-an-app-record/add-platforms/).
Existing App Store records cannot be merged. Add macOS to the mobile record;
do not submit new builds to standalone Mac record `6826745396`. That record
is archived in Apple’s Removed Apps view, with its standalone subscription
products unavailable in all territories.
Preserve its review history, existing installed container and keychain data.
Changing the bundle ID creates a new Mac sandbox container; it does not migrate
an installed standalone app's local data or automatically sign the user in.
Do not copy accounts, credentials or mutable VM data into that container.

## Signing and validation

Use a macOS development/distribution provisioning profile for `ai.aglit.mobile`
and the existing Apple team. An iOS profile or the old standalone Mac profile
cannot sign the migrated Mac package. Retain sandbox, virtualization, inherited
helper entitlements, exact team checks and signature checks. The engine and OAuth
helper identifiers are `ai.aglit.mobile.vm-engine` and
`ai.aglit.mobile.oauth-library`. Rebuild signed artifacts through the authorized
Mac runner; old signed engine manifests and packages do not qualify.

Before release, exercise the migrated signed Mac app's launch, login, setup and
existing computer access with an isolated authorized development profile. Verify
the new sandbox/container paths and actual native helper custody. Keep existing
employees, VMs, installed standalone app data and the pending iOS review intact.
A source check or mocked store response does not qualify this native boundary.
Build, upload and submission require the repository's explicit release authority.

## Store routing and billing

Mac build discovery filters `preReleaseVersion.platform=MAC_OS`; review inventories
filter `platform=MAC_OS`. iOS continues to use `IOS`. One platform's pending review
must never be cancelled or replaced while preparing the other platform.
The Mac screenshot catalog and download link target record `6754395814`.
The Mac availability flag remains false until actual store distribution is verified.

Both new native apps use subscription product `ai.aglit.anywhere.monthly` under
the mobile subscription group. Existing standalone Mac purchases retain their
legacy verifier and `appleMac` storage slot. `APP_STORE_MAC_APP_ID` is retained
only for that historical verification path; new Mac purchases use the shared
mobile identity and the same `apple` account subscription slot as iOS.
The current free-release policy remains unchanged.

Complete the Mac-specific description, screenshots, privacy and reviewer metadata
on the new platform draft before an authorized upload/review. Do not reuse the
rejected package: its signed bundle ID belongs to the old record. Do not assume
identity consolidation alone resolves every App Review finding.

Mac Store builds use `cd-native-inputs-mac-store.schema.json`, which pins the approved signed vendor bootstrap, baseline, fleet exclusions and Store release descriptor. The Store-only input shape excludes the legacy restore helper, which the MAS package forbids. Physical Mike builds use the same native admission, signing and capacity checks; they do not require booting a build VM.
