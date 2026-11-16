# Store screenshots

The approved upload assets live in [images/](images/). Update the PNGs or
[catalog](images/catalog.json) to change the store gallery. The catalog defines
each app, locale, device group, image order, and caption. The website and Chrome
extension also use this pack. Keep raw captures, prompts, credentials and upload
receipts in the owning task's private artifacts.

Mobile prepares the iPhone and iPad galleries after the production TestFlight
upload and the Android galleries after the internal testing upload. Host prepares
the Mac gallery after the Mac App Store upload and the Windows gallery in the
existing certification workflow. The existing release stages submit the prepared
listing with the app candidate. Artwork changes ship with the next corresponding
store release.

## Prepare a release listing

1. From the frozen source for this run, run
   `node packages/store-screenshots/scripts/prepare.cjs`. Use the returned
   target, ordered file paths, captions and digests for the assigned platform.
   Resolve the exact candidate and listing from the run's native result and actual
   store readback. Use Agle's existing authenticated store session.
2. Inspect the full gallery and each export before an upload. Check that the
   scenes are distinct, platform descriptions are accurate and private data is
   absent. Avoid repeated crops of the same dashboard. A multiple-chat scene
   should show separate chat windows with their own conversation and composer. Use the procedures in [Store delivery](../../skills/aglit-store-screenshots/references/store-delivery.md).
   Compare the target digest and actual saved image order to the retained receipt.
   Matching placements, including verified inherited placements, need no upload.
3. Save changed groups on the exact editable draft. On Apple, use the correct IOS
   or MAC_OS version of app 6754395814. Reuse the matching draft, or create the
   exact eligible version draft if the release slot is open. Keep its build
   attachment and release settings under the existing release command. Verify
   placements on the draft, including the media inherited by other display groups.
   On Google Play, save the ai.aglit.mobile en-US phone and tablet changes for
   review after the internal upload has finished. Use truthful asset-specific
   AI labeling and confirm the changes are waiting to be sent in Publishing
   overview. The existing production edit sends those changes for review. On
   Microsoft, use the Desktop gallery on the same draft for product 9NXF276M579P
   and preserve its manual publication setting.
4. Reopen the draft and verify the saved placements, processing, image order and
   captions against the approved pack. If a draft is locked, a different
   submission owns the slot, or a store response is uncertain, retain the current
   task and inspect the original store state before retrying. Existing reviews
   and unrelated listing changes stay protected. The workflow succeeds when
   the current draft already matches or its changes are durably saved and verified.

Retain non-secret per-target receipts on Agle under
`~/.aglit-ai/pipelines/store-screenshots/delivery/`. Keep the source commit, target
digest, file hashes/order, locale/group, version or submission ID, observed
placement state and original proof. Keep prior delivery receipts as evidence.
Record review and publication after the corresponding store release reports them.

## Website previews

The website imports optimized WebP companions directly from this canonical image
pack. Each catalogued companion records the SHA-256 of its source PNG. Refresh
both files and that hash together; the website build rejects stale companions.
Vite emits content-hashed URLs, so a replacement does not depend on an old public
filename being evicted from a cache. The Web Pipeline watches the image pack and
its validator. A WebP-only encoding change keeps the store's PNG group digest
unchanged, so it does not repeat an identical store placement.

The desktop pack covers mini chats, desktop controls, recent chats, computer
switching, file editing, terminal results, the task board, new-reply notifications
and a wide conversation beside the desktop stream. Phone and tablet packs also
include task and notification scenes using their own responsive layouts. Website previews are edited shared
UI artwork; they do not establish native acceptance or independent market research.

## Polished gallery

The catalog selects the reviewed polished exports in images/polished/. An optional
storeFile selects final store artwork while file/web preserve website source and
WebP checksum bindings. Preparation validates both PNGs and returns the actual
ordered store export path. Existing source images remain intact.

Headlines use one line of Georgia Bold; descriptions use one line of Segoe UI
Regular. Exact master sizes, copy rules, and reproducible outside-Git authoring
commands live in the aglit-store-screenshots skill's polished-galleries reference.
The budget example says Turn requests into results and illustrates dashboards,
spreadsheets, and useful files. The Windows gallery identifies cross-platform
workspace and remote Mac content. Neither framing nor size variants prove native
compatibility. Duo concepts are excluded from the store catalog.

The source/export provenance map is artwork/polished-scenes.json. Alternate-size
exports and the downloadable review pack remain outside Git. Store publication
follows the corresponding Mobile or Host store release.
