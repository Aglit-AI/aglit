# Safari Extension

This package is a narrow Safari Web Extension package for four questions:

1. Can Safari create a background tab?
2. Can an extension drive clicks and typing in that unfocused tab?
3. How much network activity can the extension observe from the page?
4. Can the extension talk to the native macOS wrapper over Safari native messaging IPC?

What this package does:

- Opens an extension-owned test tab with `active: false`
- Runs synthetic click/input events in that tab through `scripting.executeScript`
- Records whether those events are trusted and whether the page is focused
- Fetches an extension-owned `probe.json` resource to measure page-visible network activity without `127.0.0.1`
- Exposes an extension-owned driver page so `safaridriver` can exercise the extension without webpage site-access gating
- Sends a native message to the generated macOS wrapper so the Safari side can verify IPC instead of relying on localhost

Important caveat:

- The interaction test is intentionally measuring synthetic DOM events, not OS-level trusted input.
- If Safari allows the extension to touch a background tab, the result is still expected to show `isTrusted: false`.
- The network log is page-level instrumentation, not DevTools-grade passive interception.

## Convert To Safari

From this directory:

```bash
pnpm run convert:safari
```

That generates an Xcode project at `.generated/safari-extension` at the repo root.
The generated project must live outside this extension source directory, otherwise Safari/Xcode recursively copies the generated project back into the extension bundle and the build breaks on path length.

## Run

1. Open the generated Xcode project.
2. Build/run the macOS app target.
3. In Safari, enable the extension in Settings > Extensions.
4. Open the popup and run:
   - `Create Background Tab`
   - `Run Interaction Test`
   - `Run Network Test`

## Run With safaridriver

Once the extension is enabled in Safari, run:

```bash
pnpm run test:webdriver
```

This launches `safaridriver` and drives Safari through an extension-owned page instead of a localhost page. It reports:

- whether the extension-owned driver page became ready
- whether Safari native messaging IPC responded
- background-tab creation result and tab handle count change
- interaction-test result from the background tab
- network-test result from the background tab

If the command says the driver page never became ready, Safari still has not enabled the extension instance you are targeting.

## Files

- `manifest.json`: minimal cross-browser manifest
- `background.js`: tab orchestration, native messaging, and injected capability tests
- `content-script.js`: page coordination and DOM interaction test
- `page-bridge.js`: page-world network instrumentation
- `driver-extension-page.*`: extension-owned WebDriver harness
- `controlled-extension-page.html`: extension-owned background test tab
- `probe.json`: extension-owned fetch/XHR target
- `popup.*`: manual test UI
