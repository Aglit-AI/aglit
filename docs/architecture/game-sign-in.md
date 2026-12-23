# Aglit World sign-in v1

World owns gameplay and its short local session. No provider client, Aglit
permission, email, account id, team, device information or Aglit token crosses
to the game.

## Browser journey

1. Same-origin POST /auth/start creates a ten-minute in-memory attempt indexed by
   a random 32-byte cookie id. Use __Host-world, Secure, HttpOnly, Path=/,
   SameSite=Lax, no Domain (plain cookie on HTTP loopback only). Keep the return
   path local and fixed, e.g. /play. Generate independent verifier and state.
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

## Errors

Example body `{"error":"invalid_grant"}`. Bad input or unregistered target
returns 400 invalid_request without redirect. Unknown, expired, consumed or
mismatched grants return 400 invalid_grant. Ineligible accounts return 403
access_denied. Limits return 429 rate_limited. Service failures return 503
temporarily_unavailable. On outage, timeout, malformed response or cancellation
stay signed out and offer a fresh attempt. Never retry a code or extend offline.
Log only random request ids, known target ids and fixed rejection reasons.
Never record query strings, bodies, cookies, credentials or personal data.
