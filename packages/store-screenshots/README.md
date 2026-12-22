# Store screenshots

Every picture here is a **real capture of the running Aglit app**. No AI-generated or
AI-edited images, redrawn UI, mockups or retouched app pixels, for any store, the website,
the README or the docs. If there is no good real capture of a scene, leave the scene out.

- `images/captures/` holds the captures. Cropping, proportional resizing and stitching the
  tiles of one screen are the only changes allowed.
- `images/apple/` and `images/google-play/` hold the store exports: a capture on a white
  canvas with one headline and one sentence.
- [catalog.json](images/catalog.json) lists each store group in order. Every image names its
  `capture` and that file's SHA-256; `prepare.cjs` refuses an image without one.

The website and the Chrome extension listing use this pack too. Keep credentials, prompts and
upload receipts in the owning task's private artifacts.

## Add or replace a picture

1. Capture the running app: the Console in a browser, or the app on a phone or tablet. Use
   the Demo Team and fictional work. Look at the full-size capture: no email addresses, other
   people's data, network addresses, tokens, device or session IDs, and no third-party photos
   or logos we have no right to use. Recapture if something is wrong; don't paint over it.
2. Save it as a PNG under `images/captures/<mac|iphone|android>/` with a new name.
3. Add it to the catalog with a headline and caption that describe what is visible, then run
   `node packages/store-screenshots/scripts/frame.cjs` (needs ImageMagick on a Mac). It writes
   the store exports.
4. Run `node packages/store-screenshots/scripts/prepare.cjs` and look at every export.
5. Show the new pictures to Allen before any store upload.

There are no iPad, Android tablet or Windows groups now because there are no real captures
of those layouts. Add a group back once there are; don't scale a phone or desktop capture
into one.

## Prepare a release listing

1. From the frozen source for this run, run
   `node packages/store-screenshots/scripts/prepare.cjs`. Use the returned
   target, ordered file paths, captions and digests for the assigned platform.
   Resolve the exact candidate and listing from the run's native result and actual
   store readback. Use Agle's existing authenticated store session.
2. Inspect the full gallery and each export before an upload. Use the procedures in
   [Store delivery](../../skills/aglit-store-screenshots/references/store-delivery.md).
   Compare the target digest and actual saved image order to the retained receipt.
   Matching placements, including verified inherited placements, need no upload.
3. Save changed groups on the exact editable draft. On Apple, use the correct IOS
   or MAC_OS version of app 6754395814. Reuse the matching draft, or create the
   exact eligible version draft if the release slot is open. Keep its build
   attachment and release settings under the existing release command. Verify
   placements on the draft, including the media inherited by other display groups.
   On Google Play, save the ai.aglit.mobile en-US phone changes for review after the
   internal upload has finished, and confirm they are waiting to be sent in Publishing
   overview. The existing production edit sends those changes for review.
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

## Website preview

The website and the app welcome page import the WebP beside a capture. The catalog records
the SHA-256 of the capture it came from, and the website build rejects a stale one. The
offline welcome page embeds the same WebP: after changing it, update
`packages/host-setup-shared/src/ui/product-intro-assets.ts` and run
`node scripts/mobile/build-product-welcome.cjs --write`.
