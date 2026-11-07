# Account passkey verification

Account login MFA is separate from Anywhere Access device approval and encryption pairing. Local computer setup and use remain account-free.

Users enable passkey verification in Account Management after a recent account sign-in. Enrollment requires WebAuthn user verification. Browser hints prefer built-in or synced passkeys, then another device, with hardware security keys still available. Browsers that do not support hints use their normal authenticator picker. Up to eight passkeys can be registered; add a second passkey before signing out. Disabling verification requires a recent authenticated session. There is no email-only recovery bypass.

```mermaid
sequenceDiagram
  participant App
  participant API
  participant Browser
  participant Authenticator
  App->>API: OAuth exchange or email-code login
  API-->>App: 428, browser ticket and separate completion ticket
  App->>Browser: Inline web dialog or native browser handoff
  Browser->>API: Request one-time challenge
  Browser->>Authenticator: WebAuthn with user verification required
  Authenticator-->>Browser: Signed assertion
  Browser->>API: Verify assertion
  App->>API: Consume completion ticket
  API-->>App: Normal signed session, CSRF token and original login payload
```

The account's `PasskeyState` Durable Object owns policy, public credentials, signature counters and bounded five-minute login and ten-minute enrollment tickets. Verification and consumption are serialized. Enrollment grants require recent authentication when issued, and recheck the issuing session for logout and expiry before saving a credential. Browser tickets cannot retrieve login payloads; completion tickets cannot authorize WebAuthn ceremonies. Challenges expire two minutes after the user starts the ceremony. Failed verification consumes the challenge, and a new challenge is required before retrying. Development ceremonies retain their exact origin and RP ID. Production uses RP ID `aglit.ai` and verifies the signed browser origin against only `aglit.ai`, `app.aglit.ai` and `console.aglit.ai`; tenant sites and arbitrary subdomains are excluded. Existing credentials without a stored RP ID keep their original console-scoped RP and browser handoff.

Session cookies carry HMAC-protected passkey policy/version and verification-time fields. Session validation consults the authoritative account policy, including on isolate cache hits. The session that enrolled the first passkey is admitted by its exact session ID; other pre-enrollment sessions must sign in again. Refreshing a valid verified session preserves its assurance and original verification time. Direct Google-token authentication cannot bypass MFA. Existing machine capabilities and device pairing retain their own authorization boundaries.

Production API and native browser handoffs use `https://console.aglit.ai`; the three first-party web apps can perform the ceremony inline using the shared `aglit.ai` RP ID. Local development uses its actual HTTPS origin, or localhost's secure-context exception, with separate credentials and isolated state. `dev.aglit.ai` acceptance must verify the active source binding, including its API, shared renderer and generated client. A localhost enrollment does not establish Dev, staging, native-app or production acceptance.

The shared public API client handles the pending response. First-party production web login invokes WebAuthn inside the shared auth dialog and continues automatically on success. Enrollment starts from an explicit Continue button. Other web origins retain an explicit browser link. Desktop opens its system browser; React Native uses its existing external-link path. Existing app callbacks consume the completed login response. Older clients without this handler cannot complete MFA-enabled login and must be updated before enabling it.

The production and local Wrangler configurations include `PASSKEY_STATE` and the additive `account-passkeys-v1` migration. Publish through the existing package Pipelines, retaining normal release gates. Do not enable MFA on a production account until the intended clients have passed actual login acceptance.
