---
name: aglit-store-screenshots
description: Capture and refresh Aglit iPhone, iPad, and Android store screenshots using its signed-in responsive webview UI in Chrome, safe demo content, and verified store asset sets. Use for Aglit store previews, not native device behavior tests.
---

# Aglit store screenshots

Use the current Aglit product UI, signed in, with a small fictional workflow. Login-only screenshots previously caused review feedback. Show the useful result: a chat response, an attachment or sketch, a task or approval. Avoid publishing empty canvases, loading indicators, permission prompts, or unavailable desktop streams.

The user prefers resizing an existing authenticated Chrome window because the mobile app embeds the shared web UI. Use CUA's Chrome viewport capability and capture the tab viewport without browser chrome. Maintain one owned tab and reuse its returned ID. Do not use another task's tab, start an independent Playwright browser, alter application DOM to fabricate a scene, or add a fake status bar/native shell. Browser captures demonstrate responsive web content; keyboard, camera, audio, notification, and native safe-area behavior still need actual-device validation.

## Capture sizes

Read the target store's current screenshot classes before upload. These were used for Aglit's App Store sets; confirm they remain accepted:

| Class | Chrome CSS viewport | Export pixels |
| --- | --- | --- |
| iPhone 6.5-inch portrait | 414 × 896 | 1242 × 2688 |
| iPad 12.9-inch portrait | 1024 × 1366 | 2048 × 2732 |
| iPad 12.9-inch landscape | 1366 × 1024 | 2732 × 2048 |

Capture and inspect each layout independently; stretching an iPhone capture into an iPad screenshot produces the wrong layout. A compact iPad viewport of 768 × 1024 can also exercise tablet layouts; record the actual source size and verify export aspect ratio and accepted dimensions. Save the browser's returned screenshot bytes to a local artifact (Chrome returns JPEG). Reapply the viewport immediately before capturing when switching tabs. Both default screenshot methods have sometimes returned stale dimensions or blank margins. In that case use the documented tab `screenshot({clip:{x:0,y:0,width,height}})` for the actual viewport dimensions, and inspect the pixels. Verify the file dimensions against the visible capture before sizing. Use ordinary image format conversion and proportional sizing for the store export, preserve the original, and verify actual output dimensions. Reset the temporary viewport when finished. Do not confuse scaling with a physical-device capture.

Chrome resizing does not inject the native WebView flag. At tablet widths a dialog may remain a desktop modal even though the native app uses a full page. Inspect the real responsive layout and any exposed backdrop; do not inject flags or alter the DOM to stage a shot. Use the actual app or an existing product fullscreen control when Chrome's layout does not represent the intended screen.

## Safe demo and audit

Prefer the authorized reviewer account and Demo team when available. Avoid switching the global browser account if other work relies on its auth. If using an existing account, create an owned synthetic chat and inspect every visible name, email, task, desktop thumbnail, notification, file path, and attachment. Use fictional identifiers such as Summer Launch and ordinary demo text; do not pull examples from production chats. Dialog backdrops and tiny stream thumbnails can still reveal private information. An attractive image is not automatically safe to publish.

Exercise the feature through real controls before capture. In the sketch dialog, verify drawing release and text editing actually work. Dialog event isolation must allow document-level pointerup/touchend listeners to finish canvas gestures while preventing closing clicks from reaching the page below. If a core feature is broken, fix and verify it rather than staging a screenshot that disguises the failure.

Audit original and final-sized pixels at full resolution. Exclude credentials, verification codes, customer content, tax/financial/medical identifiers, private contacts, and unrelated chats. Create clean source content instead of merely blurring sensitive areas. Use a useful set in a deliberate order, led by the core workflow; do not make sign-in the sole preview.

## Store replacement

Use the Aglit mobile release skill for managed store credentials and release state. Screenshot work alone does not authorize publishing a new app build.

For App Store Connect, select the exact editable version and locale, enumerate screenshot sets and existing assets, then reserve each new appScreenshot in the intended set. Upload its bytes with the returned uploadOperations (method, offset, length, and headers); PATCH uploaded=true with its MD5 sourceFileChecksum. Poll for COMPLETE and verify dimensions, filename, checksum, and asset set. Set the intended ordered screenshot relationship and remove obsolete assets only after replacements are complete. Keep a manifest with source path, dimensions, hash, set ID, asset ID, and capture provenance, without credentials or signed upload URLs.

For Play Console, inspect the phone/tablet groups separately and ensure the listing has no obsolete login-only image. Verify the saved asset order and pending publishing state after upload. Do not claim that edited metadata is live until the store confirms it.

Report capture, upload, review submission, tester availability, and publication separately. Include at least one audited screenshot inline for the user and link the remaining local artifacts. Preserve working live tabs only when user input is needed; close owned intermediate viewers.
