# Aglit AI Chrome Extension

This is the single MV3 extension used by both the dev and production desktop apps.
It provides:
- A popup with debugger attach/detach
- JavaScript execution via `chrome.scripting` or DevTools `Runtime.evaluate`
- Basic network log capture via DevTools Protocol

## Local Install (Unpacked)

1. Open Chrome and go to `chrome://extensions`.
2. Enable **Developer mode**.
3. Click **Load unpacked**.
4. Select this folder: `packages/chrome-extension`.

## Packaging (Chrome Web Store)

The manifest version is the extension version. Increase it before releasing changed browser code.

```sh
# Build and validate a ZIP without authentication or remote changes.
pnpm --filter @aglit-ai/chrome-extension run package
# Check the published and submitted versions.
pnpm --filter @aglit-ai/chrome-extension run release:status
# Run focused recovery checks, package, upload, and submit for automatic publishing on approval.
pnpm --filter @aglit-ai/chrome-extension run deploy
# Upload without submitting for review.
pnpm --filter @aglit-ai/chrome-extension run release -- --upload-only
```

Releases target the existing Store item `bbobmchijgohbkajmidhccpdgmdfinno` under publisher
`7767c08c-ee13-44ac-b013-7a20d8f9511b`. The API uses the existing listing visibility and rollout
settings. A successful submission can still be **pending review**; the command reports the
actual state rather than claiming the update is live. Repeating an already submitted/published
version is a no-op. A different pending revision blocks release without cancelling it.

Configure the Store owner's OAuth client ID, client secret, and refresh token using
`scripts/deploy/setup-chrome-webstore-api.sh`. The ignored, owner-readable
`.chrome-webstore-credentials` lives at the repository root. Alternatively set
`CHROME_CLIENT_ID`, `CHROME_CLIENT_SECRET`, and `CHROME_REFRESH_TOKEN` in the release
runner's secret environment; `CHROME_ACCESS_TOKEN` supports an existing short-lived scoped
token. `CHROME_PUBLISHER_ID` can override the publisher, while the extension identity remains
pinned to the Aglit listing. Never commit or print credentials. The Google account needs the
`https://www.googleapis.com/auth/chromewebstore` scope and access to this publisher.

The release ZIP and JSON receipt are saved under `.deploy-state/chrome-extension/`.
`--output-dir DIR` selects another artifact directory. Packaging uses an explicit browser-file
allowlist, checks manifest references, identity, version, and ZIP integrity, and excludes tests,
documentation, and the desktop Node native host. The ZIP omits the local unpacked public key
and any self-hosted update URL; Google signs it for the pinned existing Store listing.
Add new browser resources to that allowlist.
Receipts include the exact version, ZIP SHA-256, and verified Store status.

The legacy `scripts/deploy/deploy-chrome-extension.sh` forwards to this release tool and
requires an explicit mode such as `--publish`. `deploy:prepare` retains the old Downloads
staging helper. Store publication is separate from the managed guest's existing unpacked
extension rollout and does not install or reload extensions on managed devices.

Official API setup and review behavior: [Chrome Web Store API](https://developer.chrome.com/docs/webstore/using-api).

## Notes

- `chrome.debugger` requires explicit user approval the first time it attaches.
- Network logs are in-memory only (last 500 events).
