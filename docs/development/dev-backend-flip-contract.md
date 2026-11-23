# Dev backend flip contract

Many agents share Agle's dev servers. Both are blue-green, so a backend can be replaced
while pages stay open:

- Private dev web: `scripts/dev/private-dev-web-supervisor.cjs`, on ports 58884, 58888 and 58889.
- Dev Public API: `scripts/dev/start-private-dev-api.cjs`, on port 58887.

This page says what each side promises so that a flip causes no visible error, no full
reload and no lost state. Everything here is dev-only (Vite `serve`, `import.meta.env.DEV`).
Production behavior, auth, request signing, device keys, revocation and E2E encryption
are unchanged.

## Supervisors (server side)

| Promise | Web | API |
| --- | --- | --- |
| Public port never closes during a flip | yes | yes |
| Replacement is ready before traffic flips | `warm()`: a non-503 on each used surface | `/health` healthy |
| Retiring backend is told first | IPC `{type: 'shutdown'}` before any kill | (TCP only, no signal) |
| Grace for requests already admitted | until the backend exits (up to 20 s) | 2 s, then SIGTERM |
| Answer when no backend exists | `503`, `Retry-After: 3` | `503`, `Retry-After: 3` |

Proposed to the supervisor owner, not yet in place:

- Both `unavailable()` 503s add `X-Aglit-Dev-Unavailable: starting`. That header means the
  request reached no backend.
- The web backend waits about 300 ms between receiving `shutdown` and its self-SIGTERM, so
  the drain frame below always flushes.

## Drain signal and readiness (`scripts/dev/vite-dev-flip-resilience.cjs`)

This plugin is added to the web-app (website and app) and desktop Vite configs. It applies
only while serving.

- **Drain:** when a web backend gets IPC `shutdown`, every Vite server in it broadcasts the
  HMR custom event `aglit:dev-backend-draining`.
- **State endpoint:** `GET <base>__aglit_dev_flip` returns
  `{backend, browserHash, wsToken}`. It is same-origin only: any cross-site
  `Sec-Fetch-Site` gets 403, and it sends no CORS headers. Each Vite server checks its own
  HMR WebSocket token, so a page needs the new token to reconnect. Pages can already read
  the same token in `/@vite/client`.

## Pages (client side)

- **HMR after a drain:** the page waits for a backend with a new `backend` id. If its
  `browserHash` matches, the page adopts the new `wsToken` and reconnects Vite's transport
  in place. It then re-requests every module it loaded, so the new graph knows its
  importers and HMR boundaries. The page does not reload. If the hash differs, the socket
  never opens within 10 s, or there was no drain (a crash or a config-generation reload),
  Vite's normal reload runs.
- **State across a forced reload:** before any Vite-triggered reload, the page saves its
  drafts to `sessionStorage` (`aglit-dev-flip-state`). Drafts here are text inputs,
  textareas and contenteditable fields. Password, one-time-code, card, hidden and
  `[data-aglit-sensitive]` fields are never saved. The page also saves scroll positions,
  including stick-to-bottom, and focus. After the reload, a value is restored only into an
  empty field and only within 90 s on the same URL. The saved entry is deleted when read.
  Open dialogs that are not reflected in the URL are logged but not reopened.
- **Requests during the flip window** (`packages/runtime-ui/src/api/dev-flip-retry.ts`):
  - Reads (GET/HEAD) that fail with a transport error, or with a 503 carrying
    `X-Aglit-Dev-Unavailable`, are re-run up to three times with jittered delays of about
    150 ms, 600 ms and 1.5 s.
  - Writes are re-run only when the marker is `starting` or `refused`, because then the
    request provably never reached a backend.
  - Every retry re-runs the whole request path: a fresh nonce, timestamp and signature, and
    fresh encryption. Nothing caches credentials or signed bytes.
- **Vite `/api` proxy:**
  - A bodyless GET/HEAD/OPTIONS that failed before any response byte (ECONNREFUSED,
    ECONNRESET and similar) is re-sent byte for byte for up to 10 s.
  - Other proxy failures answer `503`, `Retry-After: 1` and
    `X-Aglit-Dev-Unavailable: refused|upstream` instead of Vite's bare 502.
  - WebSocket upgrades are not retried. The page reconnects them itself.
- **Streams:** the active-sessions SSE stream reconnects the first time after
  0.15–0.45 s in dev, and every later attempt is jittered. Device and task change streams
  already resume from their cursor with a 250 ms first retry. When the dev API retires a
  backend, the device channel WebSocket closes with 1006. Reads in flight on it fail with
  a TypeError and are re-run by the scoped transport, re-signed.

## Verify

1. Open pages on each surface.
2. Run `kill -USR2 $(pgrep -f 'start-private-dev-web.cjs$')` for a web flip, or
   `kill -USR2 $(pgrep -f start-private-dev-api.cjs)` for an API flip.
3. A page that did not reload logs
   `[aglit-dev] HMR reconnected to the new dev backend without reloading`.
4. A page that reloaded logs `[aglit-dev] Restored drafts and scroll positions…`.
