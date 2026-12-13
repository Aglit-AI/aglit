# Nested browser evaluation

Private engineering evaluation of Dillo on the WebVM Alpine desktop.
The Mac serves static files on loopback. CheerpX runs the Linux guest on the
viewer's machine. Guest networking is loopback only. No host directories are mounted.
The outer browser needs internet access for the CheerpX CDN and WebVM disk.

From this directory on the synced development Mac, prepare the Alpine 3.17 x86
packages and start the server:

```sh
dir="$HOME/.aglit-ai/development/browser-lab"
mkdir -p "$dir"
for package in fltk-1.3.8-r0.apk dillo-3.0.5-r13.apk; do
  curl -fsSL "https://dl-cdn.alpinelinux.org/alpine/v3.17/community/x86/$package" -o "$dir/$package"
done
node server.mjs
```

For a remote Mac, use an SSH local forward for 127.0.0.1:43769 to the same
loopback address and port on the development Mac. Open http://127.0.0.1:43769/
in one tab. The first boot streams disk blocks. The overlay is kept in IndexedDB.
Use a fresh browser profile for a clean disk.

The example pages are synthetic. Do not enter credentials or point this old
browser at untrusted sites. Dillo is for basic HTML and CSS, without JavaScript.
Review [CheerpX licensing](https://cheerpx.io/docs/licensing) before wider use.
See the [WebVM Alpine configuration](https://github.com/leaningtech/webvm/blob/main/config_public_alpine.js)
and [Alpine image](https://github.com/leaningtech/alpine-image).

The display can stay black for a minute during cold startup. Boot log shows
whether Python, i3 and Dillo have started. The inner address bar should show
http://127.0.0.1:8787/home.html. Click Discover Yukon Gold and look for gold.html
in Dillo and a successful GET in the guest log. The outer URL stays unchanged.
The two loopback ports belong to different machines. The guest runs Python's
HTTP server in /home/user/site and serves only the example pages.

For the temporary launchctl setup, stop the SSH forward on the viewing Mac
with `launchctl remove ai.aglit.development.browser-lab-forward` and the file
server on the development Mac with `launchctl remove ai.aglit.development.browser-lab`.

## Browser-only Wikipedia reader

Open http://127.0.0.1:43769/wiki. The host serves startup assets only. Dillo
uses the article address (for example http://en.wikipedia.org/wiki/Potato).
Its HTTP proxy is a guest loopback socket implemented in the tab by network.js.
There is no host listener for that socket. The tab fetches the corresponding
HTTPS REST endpoint from English Wikipedia, subject to browser CORS checks.
wiki.mjs extracts text and article links from an inert template. There is no
end-to-end TLS session from Dillo and this is a reader view. Avoid credentials.
Check a new article link after stopping the static server to verify independence
from the host. The outer browser still needs Wikipedia and the WebVM disk CDN.

## Optional WebKit experiment

After preparing the two base packages, run `node server.mjs --prepare` to
fetch the pinned Alpine dependencies for Midori and WebKit MiniBrowser.
The /js route uses a separate disk overlay and stays on guest loopback.
This is an incomplete experiment. Midori and MiniBrowser both started their
network processes but printed memory usage errors without rendering counter.html.
A working JavaScript engine would update the title and button counter.
