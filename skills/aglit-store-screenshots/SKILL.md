---
name: aglit-store-screenshots
description: Create high-quality Aglit store screenshots, website preview assets, and descriptions for iPhone, iPad, Android, Mac, and Windows, using real desktop streams, multiple chats, and completed workflows. Use for product artwork and listings, not general native feature QA.
---

# Aglit store screenshots

**Real captures only.** Every picture of the app is a capture of the running app. Never generate, redraw, retouch or "repair" app UI with an image model or editor. If a capture is not good enough, fix the content in the app and capture again, or leave the scene out. Read [Art direction](references/art-direction.md) first.

Build each picture around functional app UI: live desktops, stream controls, chats, and switching computers. Use a white canvas, bold black type and a large, readable capture.

## Choose the scene and platform

- Write headlines about Aglit's capabilities, with the visible task as supporting evidence. Do not position Aglit as a finance app because a scene contains a budget.
- Use one headline line and one description line. `packages/store-screenshots/scripts/frame.cjs` renders them and refuses text that does not fit; shorten the copy instead of shrinking it.
- Inspect every export and its smallest delivery size before selecting it for the catalog.
- Lead with the core experience: a working desktop stream and multiple chats. Include both when requested; do not silently replace them with a text-only result. [Scene recipes](references/scene-recipes.md) covers these and useful file, coding, chess, and research examples.
- Plan the functional scenes before capturing, with the real work, navigation and resulting files in context.
- Mobile embeds the shared UI, so an existing authenticated Chrome tab at the appropriate responsive width is useful for ordinary mobile artwork. Use one owned tab through CUA and preserve unrelated chats and browser sessions.
- Mac and Windows native-app previews need the corresponding actual app on its original host. Identify the store product first; do not confuse the Host setup app, employee runtime, and remote client. Shared web captures may illustrate shared content but do not establish a native desktop experience.
- iPhone Duo requires actual app/device or Duo simulator captures and fold/unfold validation. Read [Duo readiness and recognition](references/duo.md) for that request; a resized ordinary iPhone screenshot is not Duo evidence.
- Read [Capture and artwork](references/capture-and-artwork.md) for image sizes, sharp captures, the reusable artwork helper, captions, and deliverables. Desktop and phone layouts are captured separately.
- For the website, reuse a catalogued capture in the site's existing image slot.

## Real workflows and clean source content

Prefer the authorized reviewer account and Demo team. Otherwise use owned synthetic chats without switching a global browser account that other work relies on. Use fictional business figures and names; preserve unrelated tabs, windows, files, accounts, employee identities, and active work. Do not derive scenes from private production conversations.

Show natural, finished app use. Keep “Demo data,” “Sample data,” “Test,” “QA,” placeholder text, and similar staging labels out of visible chats, filenames, results, artwork, and public descriptions. Ask for realistic fictional scenarios with ordinary names from the start, and keep synthetic-data provenance in the private capture manifest. Revise owned content through normal app controls and capture again.

Run the real feature before capturing it, then inspect the saved result. Search saved chats before retrying a launch that looks stuck: a completed result can exist while its launch view is blank. Verify drawing release/text editing for sketch scenes, click/type/collapse for stream scenes, and state continuity for multiple chats. Check the returned error before retrying a broken action. Use a supported recovery within the authorized scope; do not fabricate a scene or bypass a permission failure. Record blocked requested features and the missing proof.

An honest substitute can show a different supported feature: a local engine game is a terminal workflow; summarizing supplied article listings is a reading-list workflow; saved website source is coding evidence. None proves browser automation, independent research, or a rendered website. Keep the distinction in captions and the manifest.

Do not edit the application DOM or inject native flags. Keep app controls, OS framing, and supported behavior faithful to the real product. Separate artwork may frame a capture; the app pixels inside the frame stay as captured. Never describe a failed action as successful.

## Audit and delivery

Inspect source and final-sized pixels: every name, email, chat, thumbnail, backdrop, file path, notification, and attachment. Exclude credentials, codes, customer content, real financial/medical/tax identifiers, private contacts, and unrelated desktop content. Create clean source content rather than relying on blurring. Tiny thumbnails and modal backdrops count. An attractive image is not automatically safe to publish.

Deliver audited exports, a contact sheet, descriptions/alt text, and a manifest with original source, capture kind, viewport/crop, actual pixels, hashes, workflow proof, limitations, and upload state. Commit only the approved captures and exports listed in the catalog; keep everything else outside Git. A ZIP includes only audited files, not the entire scratch directory. Include an audited image inline and link the pack. Restore viewport overrides, close owned intermediate tabs, and stop owned capture/preview processes.

Read [Store delivery](references/store-delivery.md) only for upload/listing work. Report prepared, uploaded, submitted, tester-available, and published states separately. Screenshot creation does not authorize a new binary, cancellation of an existing review, or bypassing registered Pipeline gates.

## Aglit docs

Before starting, skim [AGENTS.md](../../AGENTS.md) (map + hard rules) and the
[docs topic map](../../docs/README.md). Find this skill's topic in
[docs/INDEX.md](../../docs/INDEX.md) and check [memories](../../docs/agent-guidance/memories.md)
for known pitfalls. Add new durable findings to memories, not to AGENTS.md.
