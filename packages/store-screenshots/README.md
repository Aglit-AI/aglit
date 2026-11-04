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
follows the registered screenshot Pipeline; a merge is not delivery evidence.
