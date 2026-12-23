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
