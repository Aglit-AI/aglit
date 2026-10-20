# Mobile CD versions and review cadence

Package CD selects its marketing version from the exact admitted source: the
authored `mobile-app` version plus the complete Git commit count in its patch
component, using the existing native continuous-release policy. Shallow history,
component exhaustion, an admitted-source mismatch or a lower version than the
retained package holds the build. Native iOS build numbers and Android version
codes still use their existing provider-backed reservations. Manual invocations
without the package-CD source binding retain the authored marketing version.
The existing 65535 component ceiling belongs to the repository policy; it is not
an Apple build-number limit applied to the marketing version. Apple's marketing
format is three numeric components. Android's display version is a string; its
independent version code remains positive and at most 2100000000.

The existing six-field private build receipt stores the actual marketing version.
Upload, production continuation and candidate readers recompute the exact source
policy; retained manual/legacy observations accept only the authored version or
the exact continuous version. Public candidate fields remain source, version and
build. iOS uses its existing guarded metadata restoration to compile the selected
version into the app and extensions; Expo metadata is restored too. Android uses
the existing Gradle version property and restores its guarded Expo override.
Exported IPA and base AAB manifest identities must match the selected version and
reserved native number before receipt publication. No tracked version bump is
committed, and a foreign edit prevents restoration rather than being overwritten.

Before creating a mobile worker, the coordinator reads Apple's existing release
slot. Any different unfinished, rejected, submitted or approved-but-unreleased
version waits unchanged. Unavailable or unrecognized state also waits. The last
artifact and native state remain intact; the report projects the existing waiting
phase. Already-observed completed targets do not create polling workers. Android
remains eligible independently through the existing configured target selector.
The normal coordinator interval rechecks Apple and then admits only the latest
observed source, without requiring another merge or creating review-poll attempts.
An explicitly deferred observation remains durable but does not keep a finite
coordinator pass or its shared heavy reservation alive. Actual active, held and
interrupted workers still prevent drain. A naturally closed single-platform
worker records positive no-work evidence for the excluded opposite mobile
platform, preserving ordinary closed-build successor proof across sibling work.

The App Store allows a new version after the current version is ready for
distribution. The reader follows at most ten 200-item version pages, with bounded
GET responses and a 60-second total request window. Before production, an exact
uploaded candidate is joined to its App Store version/build relationship. The
same selected build already submitted, in review, approved or distributed can
complete this submission stage by read-only observation, recorded privately.
Other versions/builds are never treated as this release. Fresh package submission
never invokes the legacy superseded-review cancellation or editable-version
rename fallback. A provider version ahead of the selected version holds without
a write. Unknown publication/native custody retains the existing attention gates.

An unaffected source update may advance a clean checkout without rebuilding its
deployed mobile artifact. The candidate reader can read the old immutable source
only when idle state proves the exact observed descendant and deployed source;
artifact, receipt and upload checkpoint hashes/custody still match. This reporting
exception does not relax the publisher's exact current-source checks.

Apple references: [new version eligibility](https://developer.apple.com/help/app-store-connect/update-your-app/create-a-new-version),
[marketing version format](https://developer.apple.com/help/glossary/version-number/),
[version collection and fields](https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-appstoreversions),
and [selected build](https://developer.apple.com/help/app-store-connect/manage-builds/choose-a-build-to-submit/).
Android's separate [versionName and versionCode contracts](https://developer.android.com/studio/publish/versioning) remain unchanged.
The AAB identity reader follows the [AAPT2 protobuf manifest fields](https://android.googlesource.com/platform/frameworks/base/+/refs/heads/main/tools/aapt2/Resources.proto).
