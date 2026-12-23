# Aglit World sign-in v1

World owns gameplay and its short local session. No provider client, Aglit
permission, email, account id, team, device information or Aglit token crosses
to the game.

## Browser journey

1. Same-origin POST /auth/start creates a ten-minute in-memory attempt indexed by
   a random 32-byte cookie id. Use __Host-world, Secure, HttpOnly, Path=/,
   SameSite=None, Partitioned, no Domain. Dev uses world_dev with the same
   flags on localhost. The return path is fixed at /. Generate independent verifier and state.
   Example with Node 22 and node:crypto

   ```js
   const verifier = randomBytes(32).toString('base64url')
   const state = randomBytes(32).toString('base64url')
   const challenge = createHash('sha256').update(verifier).digest('hex')
   const login = new URL('/auth/game/start', 'https://staging.aglit.ai')
   login.search = new URLSearchParams({target:'world', state, challenge})
   ```

2. Redirect 303 to GET /auth/game/start?target=world&state=STATE&challenge=HASH.
   Aglit reuses a live human session or offers existing login and registration
   without pairing a computer. Each deployment maps world to one exact reviewed
   origin. Dev alone allows http://localhost:8781. Staging allows only
   the Brian HTTPS host on port 8443 in the configured Staging tailnet. Dev login uses https://dev.aglit.ai. Production stays off pending approval for https://world.aglit.ai.
   Never accept a callback parameter or trust forwarded hosts.
3. Aglit redirects 303 only to that origin's /auth/callback?state=STATE&code=CODE
   or /auth/callback?state=STATE&error=access_denied on cancel. A closed tab or
   abandoned provider may give no callback. Expire attempts and allow a new one.
   Require the matching live cookie and single state, reject duplicate parameters
   and consume the attempt before exchange. Suppress query strings in access logs.
4. Game server sends POST https://staging.aglit.ai/auth/game/exchange with
   Content-Type application/json, no cookies, redirects disabled, five second
   timeout. Uppercase placeholders stand for generated values.

   ```json
   {"target":"world","code":"CODE","verifier":"VERIFIER"}
   ```

   CODE is 32 random bytes in unpadded base64url. Only its digest is stored,
   bound to the target, origin and challenge and consumed atomically within
   60 seconds. HTTP 200 JSON has exactly two strings, for example

   ```json
   {"playerId":"p_5d8f4c74c981351368b3291e67bba8714e9b4fc70c21ebf8f0af6b707ca84293","displayName":"Player 5D8F4C"}
   ```

   The id is opaque and game-specific. An alias avoids disclosing profile data.
   Rotate the cookie id and redirect to a clean local path. Use no-store and
   no-referrer throughout. Never trust identity from the browser.
5. Require the game session and exact Origin on /ws. Close active sockets on
   expiry or same-origin POST /auth/logout. Destroy game state and clear the
   cookie on logout. Aglit stays signed in. Require fresh sign-in after five
   minutes at most. Revoked, disabled or deleted accounts cannot exchange or
   renew. Existing game sessions may last until that bound.

## Console and game host

Run Node 22 on the host with the reviewed Staging AGLIT_TAILSCALE_DOMAIN
and `node scripts/dev/world-login.mjs`. Point private HTTPS Serve to
127.0.0.1:58183 only after the API is live. Dev uses --dev on localhost:8781.
Keep 58182 private. The proxy sends only GET and /ws upgrades there, with the
exact validated Host and server-assigned X-World-Player-Id and
X-World-Display-Name. Use these headers for both HTTP and WebSocket identity.
Ignore client identity in messages. No forwarded credentials or cookies.
GET /auth/status returns 200 no-store JSON with available=true and signedIn.
Only signed-in responses add name (the alias). Never return playerId to JS.
GET /auth/login?provider=google or provider=apple starts that existing
provider in a normal tab with a fixed same-origin /auth/game/resume path.
Use the proxy sign-in page in a frame. Render a same-origin
POST /auth/logout form and offer sign-in again after socket expiry.

In the Staging Console allow forms, scripts, same-origin, popups and escape
from iframe sandboxing. Keep the game on its own origin. On a click the frame
opens a blank popup and POSTs /auth/prepare. The response sets a partitioned
attempt cookie and returns a one-use ticket. Submit it by form POST to
/auth/popup in that window. The popup uses a separate __Host-world_popup
cookie with the same flags. Its callback exchanges on the host and redirects
to /auth/done. Only the string world-finished goes to the exact game origin.
The frame checks origin and window, then POSTs /auth/finish with its original
cookie. Polling also works if the provider severs the opener. A 202 means
pending, a 204 rotates or clears the frame cookie. An abandoned attempt
expires in ten minutes. If popups or embedded cookies are blocked, use
Open World in a new tab for a separate first-party login.

## Errors

Example body `{"error":"invalid_grant"}`. Bad input or unregistered target
returns 400 invalid_request without redirect. Unknown, expired, consumed or
mismatched grants return 400 invalid_grant. Ineligible accounts return 403
access_denied. Limits return 429 rate_limited. Service failures return 503
temporarily_unavailable. On outage, timeout, malformed response or cancellation
stay signed out and offer a fresh attempt. Never retry a code or extend offline.
Log only random request ids, known target ids and fixed rejection reasons.
Never record query strings, bodies, cookies, credentials or personal data.

## Production (v2), off until approved

The Public API side is ready and leaves the v1 contract above unchanged, so it
can ship on its own. Nothing is live in Production until the owner approves the
settings, secrets and gateway routes listed at the end of this section.

### API settings, per environment

- `AGLIT_WORLD_ORIGIN` in `PUBLIC_API_HTTP_CONFIG`: the one reviewed game
  address, exactly `https://host` with no path. Outside Dev, sign-in stays off
  (400) until it is set, and a malformed value answers 503. Dev keeps its
  private tailnet address and ignores this setting.
- `GAME_PLAYER_ID_SECRET`: a Worker secret of at least 32 random bytes, used
  only for player ids. Create it with `wrangler secret put
  GAME_PLAYER_ID_SECRET --env <environment>`. Never put it in wrangler.toml, a
  var, the repo, a log or chat. Outside Dev the routes answer 503 without it.
  Dev falls back to the v1 derivation, so private Dev ids do not change.
  Changing this key changes every player id, so treat it as permanent.
- The API must be served on the same origin as the Aglit login page, because
  it reads the Aglit session cookie and sends players to `/?login=1`.

### Sign-in providers

The start page sends a signed-out player to the Aglit login, which offers
Google, Apple and email sign-in and registration. All three therefore work
with no game-side provider code. The title screen may show three buttons that
all start the same flow; a later web change can add a provider hint that opens
the chosen option directly.

### Sealed codes and longer sessions

1. The game starts with a fourth parameter `v=2`:
   `GET /auth/game/start?target=world&state=STATE&challenge=HASH&v=2`.
   Outside Dev, `v=2` is required. Without it, Dev still issues v1 codes.
2. CODE is then a sealed grant of about 300 to 600 base64url characters (accept
   `^[A-Za-z0-9_-]{60,1400}$`). It is encrypted and signed with a key derived
   from the session secret, so any Worker instance can redeem it without
   shared storage and no new Cloudflare resource is needed. It still expires
   after 60 seconds and needs the PKCE verifier, which only the game server
   holds. Each instance also remembers redeemed codes until they expire, so a
   code is accepted once per instance. A Durable Object would give strict
   once-only redemption across instances, but it is a new paid resource, and
   KV is eventually consistent, so it cannot stop a fast replay.
3. Exchange may add `"check": true`:

   ```json
   {"target":"world","code":"CODE","verifier":"VERIFIER","check":true}
   ```

   The reply then adds a third string, `check`. Keep it on the game server
   only, never in the browser. Without `check`, the reply is the v1 two-key
   reply.
4. Recheck with `POST /auth/game/check`, using the same headers as exchange:

   ```json
   {"target":"world","check":"CHECK"}
   ```

   204 means the Aglit session, any parent session and the account are still
   good. 403 means revoked or disabled: end the game session and close its
   sockets. 400 means expired or malformed: ask for a fresh sign-in. 503 means
   unavailable: keep the session until the next recheck, but never past the
   last good answer plus one interval. A check token lasts at most 12 hours,
   and never longer than the Aglit session.

### Limits

- Every request needs `CF-Connecting-IP` outside Dev; there is no shared
  fallback bucket.
- Start, resume and cancel allow 120 requests per visitor per minute. A full
  table drops the oldest visitor instead of refusing everyone.
- Exchange and check count only failures, 30 per address per minute, so one
  game server address does not throttle players who sign in successfully.
- These limits live in each Worker instance. A Cloudflare rate-limit rule on
  `/auth/game/*` would add an edge limit, but it is a new rule and needs
  approval.

### Changes needed in the game's own sign-in files

These files belong to the game's sign-in owner. They are listed here instead
of being edited from the API side.

1. Send `v=2` on start and accept the longer code pattern above.
2. Send `"check": true`, keep the check token on the server, recheck every
   five minutes, and let a game session last up to 12 hours instead of
   ending after five minutes and cutting the connection.
3. Limit unfinished sign-in attempts per visitor (for example 5), with a
   separate total cap for unfinished attempts. When that cap is full, drop the
   oldest attempt instead of refusing everyone for ten minutes.
4. Remove signing out through `GET /auth/login`. Sign out only with
   `POST /auth/logout` that carries the exact game Origin.
5. Never serve `/health/inside` or any other internal health path through the
   public address. Bind it to loopback, or block `/health/*` at the proxy.
6. Use `https://<game address>/auth/callback` from the same reviewed setting
   as `AGLIT_WORLD_ORIGIN`; never build it from request headers.

### Sandbox for the sign-in service on the game host

Hosting owns this setup.

- Run the sign-in proxy as its own system user with no login shell, no
  password and no sudo rights. It must not be the owner's account or the
  account that runs the agents.
- Use a systemd unit on Linux, or a launchd daemon with a sandbox profile on
  macOS:
  - `NoNewPrivileges`
  - `ProtectSystem=strict` and `ProtectHome=true`
  - `PrivateTmp`
  - `ReadWritePaths` limited to its own state folder
  - `CapabilityBoundingSet=` empty
  - `RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX`
  - `Restart=on-failure`
- Listen on 127.0.0.1 only. The public HTTPS front end forwards to it, and the
  game server port stays loopback-only.
- Keep its configuration readable only by that user. It needs no Aglit
  secret: the PKCE verifier and check tokens live in its memory.
- Allow outbound HTTPS only to the Aglit API origin.

### Owner approvals before Production

- The value of `AGLIT_WORLD_ORIGIN` for each environment.
- Creating `GAME_PLAYER_ID_SECRET` in each environment.
- Gateway routes for `/auth/game/*` on the Production API origin.
- Any Cloudflare rate-limit rule for `/auth/game/*`.
- The Production deploy and the merge to the release branch.
- The sandboxed service user on the game host.
