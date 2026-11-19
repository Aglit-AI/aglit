# Store delivery

Prepare the concrete, audited image/copy pack first. Use [aglit-deploy-device-identity](../../aglit-deploy-device-identity/SKILL.md) for managed credentials and original Pipeline custody. Normal production builds follow registered Pipelines after an authorized merge; image creation does not itself authorize manual builds, a new submission, cancellation of a queued review, gate changes or publication. Preserve the current review while preparing assets. Honor an existing explicit upload/publication request within its actual scope.

## Apple

Read the actual version, locale, review state, existing media and editable fields. Do not claim a merge, successful upload or screenshot dimensions confer native support or an App Store badge.

Apple's App Store Connect API 4.5.1 introduces App Asset Library images, videos and placements and deprecates the older screenshot/preview resources. Discover accepted placements and dimensions from the live library reference data. Duo uses `IPHONE_DUO` with its placement groups; do not invent a legacy screenshot enum. See [release notes](https://developer.apple.com/documentation/appstoreconnectapi/app-store-connect-api-4-5-1-release-notes) and the linked migration guidance. Use the currently supported flow for the selected listing rather than assuming the legacy route still handles new device classes.

For an existing legacy screenshot set, the verified flow is: reserve an `appScreenshot` in the exact set; upload bytes with returned operation method, offsets, lengths and headers; PATCH `uploaded=true` with its MD5 checksum; poll processing to COMPLETE; verify file, dimensions, checksum and set; then set the intended order. Remove obsolete assets only after replacements finish. Apply the equivalent identity, completion and ordering checks with App Asset Library placements. Keep only non-secret receipts, identifiers and hashes; never store tokens or signed upload URLs in the deliverable.

App Asset Library processing can briefly report `COMPLETE` before moving to `PREPARE_FOR_SUBMISSION`; in the November 3 delivery this took several minutes. Preserve the reservation and commit receipts, upload the remaining audited files, then reconcile the same image IDs. Require the accepted spec, exact dimensions and file size before placement; do not reserve duplicates when processing is delayed. A placement-create response may omit relationships even when the placement was saved. Read the localization’s placements with `include=image` before retrying, and use that readback to reconcile the saved image and order.

Media Manager can show an inherited gallery with zero direct placements. Inspect the actual device group and the source of inheritance. Place the completed replacements in their matching group before removing superseded legacy placements, retaining the original library assets. Read back the smaller-device inheritance afterward. In the October delivery, eight Dynamic Island large-display placements supplied the medium display automatically; three iPad 13-inch placements replaced the setup-only scene.

App versions automatically include their assigned assets in review; a standalone asset-library upload does not submit them. For an authorized same-build resubmission, preserve the version ID, exact linked build ID and release setting, verify every active placement, then verify the returned review state. See [Apple’s asset submission guidance](https://developer.apple.com/help/app-store-connect/manage-submissions-to-app-review/submit-assets-from-asset-library).

For Duo recognition, follow [Duo readiness and recognition](duo.md). An uploaded asset is not proof that the product page has gained the badge. Read the live/preview product-page state and report the actual stage. A featuring nomination is a separate external action; do not create one merely to speed review.

## Google Play and Microsoft

Inspect Google Play phone/tablet groups separately, the actual locale and listing, saved order and pending publishing state. Replace login-only material with useful app-in-use scenes. Do not treat saved metadata as published.

Complete Google Play's asset-specific [AI-content declaration](https://support.google.com/googleplay/android-developer/answer/17262077) truthfully for generated or edited artwork. Select only the new affected assets; preserve unrelated icon and feature-graphic declarations. The asset-label dialog's Submit action can finish a metadata save without sending the listing for review. Read the actual dialog and final saved state; distinguish it from Send for review in Publishing overview. Confirm every requested phone/tablet group's saved count, order and processing state after the save, then re-open the listing overview for durable readback.

Google’s [API concurrency rules](https://developers.google.com/android-publisher/concurrency-considerations) state that committing an API edit also submits pending Console changes. If an authorized API fallback is necessary, first verify the original release command is closed and stop Console mutations. Use the original account, preserve tracks and AI labels, and set `changesInReviewBehavior=ERROR_IF_IN_REVIEW` so a concurrent review is preserved. Keep the edit ID and commit receipt; compare each group’s returned hashes with the reviewed files. Do not create another edit or replay a commit after an unknown outcome.

For Microsoft, select the original product and matching package/listing type before changing assets. Follow its screenshot constraints and separate caption fields; native desktop screenshots need real Windows product proof. Preserve existing submission/release gates and distinguish saved assets, certification submission, approval and publication. Do not reuse a Mac window as evidence of Windows support.

Microsoft's October 29, 2026 report rejected the English (US) package-5.0.100 gallery under 10.1.1.3 for non-Windows UI/devices without cross-platform context. Inspect embedded thumbnails, Apple menu bars/Docks, device labels and terminal output too. An explicitly accurate supported cross-platform scene is different from an unexplained Mac screenshot; prior human artwork approval alone is not Store acceptance. Use the [report and asset audit](../../aglit-microsoft-store-submission/references/screenshot-representation.md) for that specific correction, and compare the actual submitted placements before naming individual rejected files.

Partner Center updates uploads and captions asynchronously. Wait for the actual image count to increase before adding another file. Finish and close each caption dialog before opening the next; a still-open dialog changes button positions and can overwrite an earlier caption. Saving the listing can redirect to the overview. Reopen it and read back the complete image and caption order before submitting certification. The observed Desktop editor stopped offering its upload control at ten images despite its generic thirty-file help text; use the actual control and current count.

Certification can make Microsoft's image fields read-only, even when the existing screenshot is only a setup form. Preserve that submission, prepare eligible functional replacements, and report the edit gate. Do not cancel certification to refresh images without an explicit instruction. Likewise, uploading an independent Apple Asset Library image does not replace a submitted version's locked placement; verify both asset processing and placement separately.

## Canonical images and automatic delivery

Audit the complete selected gallery visually, not only image counts, dimensions
or distinct file hashes. Repeated crops of one budget dashboard failed the Mac
listing brief: a workspace hero and a multiple-chat image are duplicates when
they tell the same story. Multiple chats must look like separate mini chat
windows, each with a preview, conversation and composer, without a giant
background dashboard or duplicated finance panes. Read back the saved listing
and compare the actual images and order with the reviewed pack. Asset Library
upload without product-page placement is incomplete.

Final approved upload assets belong in `packages/store-screenshots/images/`, with
their exact destinations, order and captions in `images/catalog.json`. This is a
functional store-asset directory, not a QA capture archive. Keep raw captures,
prompts, credentials and receipts in the owning task/artifact space outside Git.
The Mobile and Host Pipeline `store-screenshots` workflows are disabled as of
2026-11-19; prepare these images on the matching store release draft through
Agle by running the workflow's steps directly. Follow `packages/store-screenshots/README.md` for exact
candidate binding, per-group receipts and continuation of locked placements.
Use the catalog's approved artwork faithfully, including explicitly authorized
reuse across platform listings; retain edited-artwork provenance and never treat
it as native platform acceptance. A newly merged definition is not proof that the
installed controller has discovered or executed it.

## Handoff

Report prepared, uploaded, processed, submitted and live states independently, including the exact version/locale/placement when changed. Link the safe export pack, descriptions, manifest and an audited preview. Record native validation gaps and blocked requested scenes without presenting substitutes as equivalent proof.

For an all-store request, give a separate outcome for iOS/iPadOS, Android, Mac and Windows. Verify the listing actually uses the rich assets; a common artwork pack or a merge alone is insufficient. Keep prepared but blocked targets explicit so a later binary upload does not get mistaken for an image refresh.
