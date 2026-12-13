# Local mini computer

Run these commands from the synced repository root on the Dev host. Build the
Console once, then prepare the guest assets. Desktop preparation installs
Debian packages into a disposable Unkernel guest and exports its filesystem.
Reserve a few GiB of memory and disk space during preparation.

```sh
bash research/browser-computer/try-room/build.sh
bash research/browser-computer/try-room/prepare-unkernel.sh
node research/browser-computer/try-room/prepare-desktop.mjs
AGLIT_UNKERNEL=1 node research/browser-computer/try-room/server.mjs
```

Open http://127.0.0.1:43770/ on that host or through a private loopback
forward. The server accepts Wisp upgrades only for this local origin.
Do not expose this unauthenticated experiment publicly. Staging and
Production have no route to it.

## How to try it

- Terminal and Files share the Alpine guest's /project directory. Each
  command starts in /project. Scratch files in /tmp survive until reload.
  Room peers share project files only. The room expires ten minutes after
  everyone leaves or when the server restarts.
- Open Browser and enter a public URL. The first launch starts a second
  Linux worker with a 2 GiB memory budget and a Debian image fetched in
  ranges. Chromium renders inside that guest and wland shows its windows.
  Use Chromium's inner address bar and navigation buttons for normal browsing.
  The outer bar launches URLs or returns to index.html for the local preview.
  Clipboard bridging and file drops are off. Use public, unsigned-in pages.
- Wisp carries TCP web requests to public IPv4 addresses on ports 80 and
  443 through the Dev host. The guest sees virtual IP addresses. Expect
  slower rendering and timeouts on busy sites. The relay limits each stream
  to 8 MiB sent and 64 MiB received. No UDP or host loopback forwarding.
- Chrome with Gemini Nano available can choose project tools and generate
  pages locally. Try “What kernel am I running?” or “Build a potato website”.
  For Yahoo and Wikipedia summaries the app separately reads public HTML
  with Alpine wget. It does not read the graphical Chromium profile or see
  the page pixels. Direct commands such as “Open Terminal” work without AI.

The SDK and compositor are pinned by prepare-unkernel.sh. Rebuild the
Debian image to refresh Chromium and security updates. No guest images
belong in Git.
