# Dev and staging account-provider registration

Keep all existing `aglit.app` and production registrations. Adding an origin does
not migrate cookies or authentication sessions between domains.

| Environment | Browser origin | Google / Facebook / Microsoft / X web callback | Apple web return URL |
| --- | --- | --- | --- |
| Dev | `https://dev.aglit.ai` | `https://dev.aglit.ai/oauth/callback` | `https://dev.aglit.ai/auth/apple/callback` |
| Staging | `https://staging.aglit.ai` | `https://staging.aglit.ai/oauth/callback` | `https://staging.aglit.ai/auth/apple/callback` |

Only register callback paths actually used by the corresponding provider adapter.
Microsoft native loopback callbacks and Google native reversed-client schemes are
separate from this browser table. Never replace the current callback lists.

## Google

Use the existing Aglit-owned Google project with separate environment OAuth
clients. Verify the existing Dev native iOS client's registered bundle is
`ai.aglit.mobile.dev`; a callback scheme in source does not prove this binding.
Register a distinct iOS client for
`ai.aglit.mobile.staging`. Android requires its own staging package and the actual
signing certificate fingerprint; a package name alone is insufficient. Preserve
production and Dev Firebase applications/configurations. Staging must use its own
Google Services configuration, not a renamed production file.

Add the exact browser origin and callback to the appropriate Web client and
verify ownership of `aglit.ai` in the consent/branding configuration. Configure
the matching Web client ID and private secret on the API, and its public client
ID in the compiled renderer/native configuration. Do not print client secrets or
commit downloaded credential files. Test account-login scopes separately from
Gmail or other Google integration permissions.

## Apple

Retain existing Dev and production identifiers. Staging requires:

- Main bundle ID `ai.aglit.mobile.staging`, with Sign in with Apple and push
  capabilities as used by the native app.
- Extension bundle IDs `ai.aglit.mobile.staging.NotificationServiceV2` and
  `ai.aglit.mobile.staging.VoiceLiveActivityV2` with matching app-group access.
- App group `group.ai.aglit.mobile.staging.shared` as declared by the prepared app.
- A separate App Store Connect application named **Aglit (Staging)** and internal
  TestFlight distribution; preserve production store submission settings.
- A reviewed web Services ID (proposed `ai.aglit.signin.staging`), associated with
  the staging primary App ID, domain `staging.aglit.ai` and the exact Apple return
  URL above. Preserve existing grouped-app identity semantics.
- Matching provisioning profiles for the main app and both extensions using the
  existing signing identities on their original build device.

Add `dev.aglit.ai` and its Apple return URL to the current Dev web Services ID.
Native Apple authentication validates the environment bundle ID; changing only
web return URLs does not configure a new native app.

## Other enabled providers

Inspect the configured account-provider registry and actual environment settings.
Register the new web callback/origin in the environment's Facebook app, Microsoft
Entra app and X application when enabled. Facebook also requires applicable app
domains and platform entries. Microsoft platform registrations must match the
real browser/native flow. X callback matching must be exact. Existing providers
must not silently fall back to production client credentials in staging.

Passkeys use an RP ID and origin policy independently of OAuth. Keep environment
RP IDs and cookies scoped to their own environment rather than `.aglit.ai`.
Existing `aglit.app` passkeys do not automatically migrate to `dev.aglit.ai`.
Email authentication requires a real configured delivery transport; never replace
verification with logged/fixed codes.

## Acceptance and current provisioning status

Source preparation is not provider registration. At the start of this setup,
Google Cloud required owner re-verification and Apple Developer / Cloudflare
required sign-in in the controller browser. The existing machine Cloudflare token
returned HTTP 403 for zone discovery; no permissions were expanded. Certificate
DNS validation, provider registrations and native distribution remain pending
until their live readback and native/browser sign-in checks succeed.

For each environment retain a private nonsecret receipt of the provider/client
identifier, exact allowed origins/callbacks, bundle/package binding, source/build
revision and real sign-in result. Never record passwords, authorization codes,
provider secrets, signing keys or session material. An unavailable provider or
unissued certificate is a blocked activation, not a successful migration.


## Retiring legacy development origins

Use `https://dev.aglit.ai` for new development instructions and normal Console
sign-in. Keep historical evidence URLs unchanged. This operator entry point does
not change the origins compiled into installed native clients or the defaults of
existing background services.

Retain `aglit.app` routes, TLS material and provider callbacks while any installed
client or background service still depends on them. Before retirement, migrate
and verify installed mobile API, renderer and Metro URLs through the normal signed
native build path; verify real native reload and HMR adoption. Inspect the actual
background publisher and device API configuration after an owned restart.

Verify fresh sign-in, device approval, reload and reconnect on the new Console
origin, and read back each enabled provider's exact callback/origin registration.
Browser sessions and WebAuthn credentials do not transfer between these domains;
use normal sign-in and enrollment without copying account material. Preserve old
callbacks until their remaining consumers are migrated. A trusted HTTPS page or
DNS alias alone does not establish retirement readiness.

Retiring a domain also requires checking its website and other non-development
consumers. Changing development instructions does not authorize deleting DNS,
certificates, routes, accounts or provider registrations.
