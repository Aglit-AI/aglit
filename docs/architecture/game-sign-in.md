# Aglitica private Dev sign-in (v1)

Only the game server exchanges the one-use code. The game receives a stable
opaque player id and a generated alias. It stores the player id with game
data. No Aglit token, email, team, device information or API access is granted.

## Deployment and browser

The API accepts the exact origin https://dev.aglit.ai in development. The
callback is https://<AGLIT_GAME_DEV_HOST>.<AGLIT_TAILSCALE_DOMAIN>:8448/auth/callback
with a default host label of agle. The deployment supplies both names. Never
derive either from the request. No Staging callback or localhost exception.
A future loopback move needs a reviewed setting change on both sides.
Missing domain or signing key makes the API fail closed with 503.

Run the private Dev game with its matching --origin and --data. The hosted
entry point additionally requires devLogin and forwarded true, public false,
and AGLIT_DATA_DIR. Only a trusted loopback proxy may supply visitor addresses.
Keep Funnel off. In the Console frame open / in a new tab with noopener and
noreferrer. Allow popups to escape the sandbox. Continue in that tab, including
play, when third-party cookies are blocked. Do not transfer credentials across
windows. The cookie __Host-aglitica-dev-login has Path=/, Secure, HttpOnly,
SameSite=Lax and no Domain. All ports of one hostname share cookies, so
only trusted services may use that host. A cookie prefix cannot isolate ports.

## HTTP flow

1. GET /auth/status returns 200 with no-store and
   `{"available":true,"signedIn":false}`. Same-origin POST
   /auth/login?provider=google (or apple or email) creates a ten-minute
   in-memory attempt with independent 32-byte random state and verifier.
   Accept: application/json returns `{"location":"https://dev.aglit.ai/..."}`
   for top-level navigation under the game's form policy. Otherwise expect 303.
   No caller chooses a URL. The challenge is SHA-256 hex of the base64url verifier.
2. Use https://dev.aglit.ai/?login=1 with provider=google or provider=apple,
   or gameEmail=1 for email. Set redirectTo to the encoded absolute URL
   https://dev.aglit.ai/auth/game/resume?target=world&state=STATE&challenge=HASH.
   Aglit reuses the existing session or opens its own login and registration.
   The game never receives an email code or asks for a computer. The generic
   /auth/game/start entry also accepts the three resume parameters.
3. Aglit returns 303 to the configured callback with state and code, or state
   and error=access_denied from /auth/game/cancel or a signed-out resume.
   The callback checks the state against the cookie, consumes the attempt
   and redirects to / after cancellation or success. Closing halfway leaves
   an attempt that expires. Begin again to replace it.
4. Server-only POST https://dev.aglit.ai/auth/game/exchange with application/json
   and `{"target":"world","code":"CODE","verifier":"VERIFIER"}` sends no
   Cookie, Authorization or Origin. Dev v1 hashes codes and consumes them once
   within 60 seconds in one process. Restart drops pending grants. Only session
   references are retained. Check revocation and active account at exchange.
   The reply has exactly playerId (p_ plus 64 lowercase hex digits) and
   displayName (for example Player 82C4FA). A local session lasts five minutes.
   Account changes after exchange take effect on the next login at latest.
5. Signed-in status adds main, tag, name, journey and canLink, never playerId.
   POST /auth/name with `{"main":"Sorrel"}` returns updated status including
   a server-assigned tag, for example Sorrel#004217. The pair is unique.
   For canLink ask before POST /auth/link with `{"confirm":true}`. This retires
   guest keys and recovery. For a separate journey use POST /auth/journey
   with `{"fresh":true}`. Never silently replace an existing save. Read
   GET /save/status and GET /save first. Echo the status scope in X-Journey-Scope
   on account PUT /save. On 412 reopen the journey. POST /auth/logout ends
   only this game session. All writes require the exact game Origin.
   The callback instead requires a matching one-time state. Per visitor the
   game allows 120 status checks and 24 other auth requests per minute.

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
