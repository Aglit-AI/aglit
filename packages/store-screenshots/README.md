# Store screenshots

The canonical upload assets are in **`images/`**. Replace an image or update
`images/catalog.json` (order/captions) and merge the change to master. Keep only
approved final PNGs here. Raw captures, prompts, credentials and upload receipts
stay outside Git. The catalog identifies each exact app, locale and device group.

The **Store screenshots** package Pipeline routes its preparation command and
agent workflow to **Agle** (`employee-6274c588cc041450`). Initial discovery admits
the current pack once. Subsequent automatic runs watch only `images/`: unrelated
app code, dependencies, scripts, documentation and pipeline-definition edits do
not start screenshot delivery. Definitions still update for the next image change.
This pipeline does not build or replace an app binary.

`node scripts/prepare.cjs` checks the actual PNGs, dimensions, alpha and bounded
catalog, then prints file hashes and per-group digests. The agent compares those
digests with its durable store receipts and reconciles actual store state before
writing. Thus an unchanged group is skipped, and an interrupted upload is read
back instead of blindly repeated. The same tablet images intentionally serve both
Google tablet groups. The retained Windows gallery reused edited Mac/shared UI
artwork. Microsoft's October 29, 2026 report for package 5.0.100 rejected the
English (US) screenshots under 10.1.1.3, Inaccurate Representation: non-Windows
UI/devices were shown without explaining cross-platform functionality. That
catalog now selects only the platform-neutral task-board image for Windows;
the eight other original files remain preserved but unselected. This reduced
gallery removes the unexplained Mac/device/terminal scenes and the notification
image's extra marketing headline. It retains the original edited shared-UI
provenance and makes no native Windows capture claim. Microsoft requires only
one screenshot, and the selected 2560 × 1600 PNG exceeds its desktop minimum.
Portal placement and certification acceptance remain separate. Future desktop
control scenes need actual Windows captures or accurately explained supported
cross-platform functionality. See the
[report and asset audit](../../skills/aglit-microsoft-store-submission/references/screenshot-representation.md).
These marketing assets do not establish native feature acceptance. Confirm the
existing release owner has finished any manual gallery correction before an
automatic workflow writes the same submission; reconcile its saved order and
source hashes first.

Distinct hashes do not prove distinct feature coverage. The agent visually audits
each complete gallery and reads back its actual placements. The multiple-chat
image shows three separate mini chat windows with previews, conversations, files
and composers. Repeated budget crops and dashboard mosaics are rejected; exact
duplicate image bytes inside one group also fail preparation. Store-sized exports
use proportional sizing and white framing rather than stretching the interface.

The workflow uploads, waits for processing, orders/captions, saves, reopens the
listing and submits screenshot-only metadata changes. Existing store sessions,
packages, release holds and reviews are preserved. A locked Apple placement or
Microsoft certification is deferred in the same durable task until editable;
independent Apple library staging is recorded separately from actual placement.
Human sign-in and any action beyond that scope remain explicit blockers.

Delivery receipts live on Agle at
`~/.aglit-ai/pipelines/store-screenshots/delivery/`, outside this source directory.
They include source and target digests, store/version/submission identities,
uploaded/processed/placed/submitted/live states and inspected proof references.
The agentic step is complete only after all requested groups are placed and
submitted or verified already delivered; store approval and publication follow
the existing release settings.

The committed definition must be discovered by the registered repository's
installed Pipeline controller before automation is live. A merge or a validated
catalog alone does not prove Agle has run the workflow.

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

## API delivery and titled artwork

The Apple Mac gallery selects nine approved titled exports through optional `storeFile`, while `file` and `web` preserve original website PNG/WebP admission. iPhone selects six portrait images, iPad three titled images. Android selects six matching phone stories and four tablet images including the titled budget. Original PNGs remain preserved. `artwork/apple-media-scenes.json` records source, title and crop provenance.

API delivery is the default. Apple images use App Asset Library upload,
processing, placement and ordering APIs. Keep upload URLs and credentials only
in memory; persist IDs, hashes and intent/result receipts. Google image updates
use a single Publisher edit, compare returned ordered hashes, preserve tracks,
and set `changesInReviewBehavior=ERROR_IF_IN_REVIEW` at commit. Stop for a required
console-only artwork declaration or review step; reuse completed API work.

`node scripts/google-play-media.cjs --save|--submit --plan <absolute JSON>`
also takes `--image-root <absolute images directory>` and
`--receipt <absolute JSON>`. Its closed plan specifies version=1,
appId=ai.aglit.mobile, locale=en-US, artworkDeclarationsComplete, and groups
(`type`, ordered `images` with `file` and `sha256`). It uses the original
operator's scoped Keychain credential, validates PNG bytes, preserves tracks,
records unknown outcomes, and reads back committed hashes. `--save` requests a hold for a required console declaration. This app currently
rejects API holds with `changesNotSentForReview must not be set`. That known
rejection retains the exact edit as `requires-console`; it does not silently
send review. `--submit` requires that declaration to be
complete. Use `--inspect` with an existing receipt to read an unfinished edit.

For an already prepared Apple version, the repository command
`scripts/deploy/apple-reviewed-version.cjs` accepts `--inspect` or `--submit`,
`--plan <absolute JSON path>` and `--journal <absolute receipt directory>`.
The closed plan contains appId, platform, versionId, version, buildId, build,
releaseType, and localizations (`id`, `groups`, each with `group`, `imageIds` in
audited order). Use the original operator's ASC credentials. The command checks
the exact valid build, app, version, release setting and saved gallery, resumes
only an app-only matching draft, and reads the actual review state afterward.
It never cancels a review, attaches another binary, changes release settings,
or releases an approved app. Unknown write outcomes require reconciliation.
Binary compilation/upload remains in its registered package Pipeline. A console
fallback must identify a specific unsupported API operation; it must not repeat
an upload or replace a review simply because browser automation is available.

