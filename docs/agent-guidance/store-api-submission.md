# Store submission commands

Use the original release operator's authenticated machine. Build and upload
binaries through the existing package release workflow; these commands operate
on prepared store metadata and retain the current release setting.

## Apple review

`scripts/deploy/apple-reviewed-version.cjs` supports mobile iOS and the macOS app.
Give it a JSON plan with `appId`, `platform`, `versionId`, `version`, `buildId`,
`build`, `releaseType`, and `localizations`. Each localization has `id` and
`groups`; each group has `group` and ordered `imageIds`.

```sh
node scripts/deploy/apple-reviewed-version.cjs --inspect --plan /absolute/plan.json --journal /absolute/review-receipts
node scripts/deploy/apple-reviewed-version.cjs --submit --plan /absolute/plan.json --journal /absolute/review-receipts
```

The command verifies the exact processed build and saved screenshot placements,
then submits or resumes only the matching app-only review. It reads the original
operator's ASC Keychain entry, or complete `ASC_ISSUER_ID`, `ASC_KEY_ID`, and
`ASC_KEY_PATH` configuration. Credentials stay out of plans and receipts.
It preserves other review drafts, release settings and dormant subscriptions.
An uncertain write requires reading the actual store state before retrying.

For a one-time native Mac build, locate the existing Xcode installation before
installing tools; it may be in `~/Applications`. Use a scoped `DEVELOPER_DIR`,
verify the iPhone device SDK, and check the existing `~/.local/bin/pod` shim
before installing CocoaPods. The pinned native prerequisites are documented in
`scripts/mobile/release-native-inputs.md`.
The Mobile Pipeline's dependency scope uses an isolated pnpm graph, matching
the committed CocoaPods paths. Reuse its pinned importer/install arguments for
a one-time build; a generic root install uses the hoisted workspace default.
Preserve the reviewed Podfile.lock and run CocoaPods in deployment mode.

Run a user-requested native build in a task-owned GUI launch job with
`ProcessType: Interactive`, retaining the repository's heavy-deploy lease and
compiler limits. A Background job classification can severely throttle compiler
children. Select the iPhone `SDKROOT` explicitly for native C dependencies; a
host Mac SDK can otherwise leak into a Rust cross-compilation. Follow the root
no-simulator policy and the existing signed-resource provenance/input guards.

## Google Play screenshots

`packages/store-screenshots/scripts/google-play-media.cjs` uses the original
operator's scoped Google credential. Its JSON plan contains `version: 1`,
`appId: "ai.aglit.mobile"`, `locale: "en-US"`, `artworkDeclarationsComplete`,
and `groups`. A group has `type` and ordered `images`; each image specifies its
relative `google-play/phone/` or `google-play/tablet/` PNG `file` and `sha256`.

```sh
node packages/store-screenshots/scripts/google-play-media.cjs --inspect --plan /absolute/plan.json --image-root /absolute/images --receipt /absolute/play-receipt.json
node packages/store-screenshots/scripts/google-play-media.cjs --save --plan /absolute/plan.json --image-root /absolute/images --receipt /absolute/play-receipt.json
node packages/store-screenshots/scripts/google-play-media.cjs --submit --plan /absolute/plan.json --image-root /absolute/images --receipt /absolute/play-receipt.json
```

The helper verifies ordered image hashes and unchanged release tracks. Reuse the
same receipt to reconcile an interrupted edit. For this app, Google rejects a
save with `changesNotSentForReview`; the helper retains that edit as
`requires-console` and does not send it for review. Complete any required artwork
declarations in Play Console before recording `artworkDeclarationsComplete: true`
and using `--submit`. Do not discard the uploaded edit or repeat its uploads.

App Asset Library upload and placement remain the Apple screenshot delivery path
described in the store-screenshots package. This document does not add a second
publication pipeline or automatically release an approved app.
