# Account authentication SPI and enterprise self-hosting

Account login and model-provider access are different boundaries. An enterprise
OIDC identity authenticates a human; it does not connect a model account, enroll
a computer or grant a team role. Existing consolidated authorization, device
signing/enrollment, approval and local passkey policy remain authoritative.

## Provider SPI

`packages/public-api/src/auth/provider-spi.ts` defines `AccountAuthProvider` and
its closed registry. Google, Apple, Facebook, Microsoft, X and email-code login
enter through native-flow adapters that retain the existing verifier and protected
native callback behavior. The OIDC adapter implements the same `authenticate`
contract plus `authorizationUrl` for a browser authorization-code flow.

```text
configured installation -> enabled provider registry -> authenticate
                                                       |
                                         verified account identity
                                                       |
                                    admission + existing session service
                                                       |
                                  existing team/device authorization
```

To add a provider, implement a compiled adapter under `src/auth/providers/` and
register it in `accountAuthProviders`. Extend the validated operator configuration
and OpenAPI contract when needed, then regenerate typed clients. Never load code
from an environment-variable URL, add an authentication bypass header, accept a
caller-selected issuer, or implement a second account store in the UI. Browser
first-factor bootstrap is an authentication transport; credentials do not enter
agent tool inputs.

The generic OIDC adapter uses discovery with an exact issuer match, explicit
endpoint origins, authorization code + S256 PKCE, encrypted HttpOnly browser
transactions, state and nonce. It verifies JWKS signatures (RS256/ES256), audience,
authorized party, issuance/expiration and verified email. Redirects from discovery,
JWKS or token endpoints are rejected. The optional access-token hash is checked;
identity-provider tokens are not exposed as Aglit API/model/device credentials.
Only issuer + subject determines a custom account. An email collision requires
explicit linkage, including attempts through native, email-code or Google-bearer login. A changed email on the same custom subject requires an explicit migration so prior local second-factor and membership scope cannot be silently bypassed.

OIDC metadata can use `none`, `client_secret_basic` or `client_secret_post` token
endpoint authentication. A secret binding defaults to Basic; a public PKCE client
defaults to none. Provider metadata must support the chosen method. Set
`trustedEndpointOrigins` only when the issuer deliberately uses another HTTPS
origin for its authorization, token or JWKS endpoint.

Existing Aglit passkeys are not bypassed. A custom callback that needs an enrolled
Aglit second factor fails closed with `additional_verification_required`; the
browser completion UI for that case is not implemented by this sample. Custom
native desktop/mobile OAuth handoff is also a separate integration, not proof
provided by a successful browser callback.

## Environment contract

Missing credentials never select enterprise behavior. `NODE_ENV`, `ENVIRONMENT`
and a custom hostname do not select it either.

| Setting | Hosted Aglit | Explicit self-hosted installation |
| --- | --- | --- |
| `AGLIT_DEPLOYMENT_MODE` | Default `hosted` | Must be `self-hosted` |
| `AGLIT_BILLING_PROVIDER` | `stripe`; `disabled` is rejected | Defaults to `disabled`; may opt into Stripe |
| `AGLIT_AUTH_BUILTIN_PROVIDERS` | Defaults to Google, Apple, Facebook, Microsoft, X, email; Google cannot be removed | Defaults empty; explicitly list any native providers to enable |
| `AGLIT_AUTH_PROVIDERS` | Custom provider configuration rejected | JSON array of reviewed OIDC configurations |
| `AGLIT_APP_ORIGIN` | Existing hosted origin rules | Required canonical HTTPS origin, e.g. `https://aglit.example.com` |
| `SESSION_HMAC_SECRET` | Existing worker identity-key fallback retained | Required, at least 32 characters; launcher generates and retains it privately |
| `GOOGLE_LOGIN_CLIENT_ID`, `GOOGLE_LOGIN_CLIENT_SECRET` | Required in production | Only required when Google login is explicitly enabled |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_WEB_PRO_PRICE_ID` (or existing `STRIPE_PRO_PRICE_ID`) | Required in production | Only required when Stripe billing is enabled |
| `AGLIT_SELF_HOSTED_LOGIN_DOMAINS` | Rejected | Optional exact comma-separated domains for operator-authorized initial account provisioning |
| `AGLIT_AUTH_ALLOW_LOOPBACK_HTTP` | Cannot be enabled | `1` only for an isolated loopback demonstration; omit for real hosting |
| `AGLIT_DEVICE_API_ORIGIN` | Existing deployment template | Your reachable device ingress template; `{deviceId}` is the substitution |
| `CLOUDFLARE_*` | Existing proxy deployment configuration | Not required by the local self-hosting launcher |

Other explicitly enabled native providers require their existing credentials.
Local Dev (`ENVIRONMENT=development`) omits Microsoft and X from login discovery
when their registrations are absent, so those optional logins do not block startup.
Staging and production retain their explicit provider configuration checks.
Email-code login requires its existing real delivery transport; an OIDC-only
installation needs no Google/Gmail sender configuration. Google workspace/model
integration credentials are separate from Google account-login credentials.

Custom provider JSON contains `id`, `type: "oidc"`, `displayName`, `issuer`,
`clientId`, optional `clientSecretEnv`, `tokenEndpointAuthMethod` and
`trustedEndpointOrigins`. `clientSecretEnv` names a private runtime binding, not a
secret value. See the examples. Secrets must not be checked in or returned by
provider discovery. The config checker prints required key names only.

Domain provisioning authorizes creation of a human account only. With no domain
list, an invitation is required for a new custom identity. Team/device membership
still follows the existing authorization flow. Disabling billing returns
`billing_disabled` from billing routes and suppresses the billing capability in
provider discovery. It never creates a subscription, grants an Enterprise plan or
turns off access checks.

## Hosting and API contract

`GET /auth/providers` returns enabled login descriptors and the installation's
billing capability, without user/device metadata. A browser opens
`/auth/providers/<id>/start?return_to=/` and returns through the configured
`/auth/providers/<id>/callback`. Redirect destinations stay inside the installation.
Both routes are exact metadata-free exceptions to consolidated authentication;
they issue no session until identity and account admission succeed. Native-flow
providers continue through their existing API contracts and now the shared SPI.

The local launcher in `scripts/self-host/run.cjs` runs the existing Public API in
local workerd/Wrangler, with isolated local KV, R2 and Durable Object bindings. It
copies no production namespace IDs, cloud service bindings, signing keys, provider
credentials or environment files. It has no deployment/provisioning path. Stable
installation keys and local records live under the explicit private `--state-dir`;
back them up together. A reset creates a different installation and invalidates
old sessions. Existing prepared UI assets are optional for the auth/API sample.

The same API can sit on the reachable device or behind a customer TLS ingress.
Device routes need enrollment. The experimental npm server includes an outbound WSS connector (`aglit-server connect`) using an enrolled desktop identity and a fixed local API port. The existing proxy authorizes users and devices before dispatch through that relay. Customer-managed ingress or Tailscale remains an alternative. The standalone connector does not yet provide native Desktop supervision or custom-endpoint/login UI. No Cloudflare resources or cloud Pipeline persistence are created. See [server setup](../../packages/server/README.md).

This is a single-node authentication/hosting sample, exercised on macOS with Unix private-state permissions. Windows ACL support is not yet qualified. It does not qualify Wrangler
as a production HA platform, provide arbitrary database/storage adapters, implement
an enterprise license service, or establish native login/device-control acceptance.
Use an approved production Worker-compatible host or implement and qualify storage
adapters before treating it as a supported production server distribution. The
account server selector and custom native handoff still need product integration.

## OpenOrange enterprise runtime

The enterprise CLI uses one OpenOrange runtime path for local and external
Rivet Engine evaluation. On a fresh owner-only state directory, set
`AGLIT_TARGET=open-orange` and configure direct private device routing. Use
`aglit server start <environment>`; it starts the packaged API and notification
Workers through OpenOrange. The old provider-specific Kubernetes generator and
local kind path are retired. OpenOrange can run on a customer-operated Kubernetes
or cloud cluster through its own deployment instructions.

Milly's managed Staging release continues through its existing Pipeline and
installed server path. Local OpenOrange results cover packaged Worker startup,
OIDC and persisted account state. Native desktop streams and an external cloud
deployment remain separate acceptance checks.

## Enterprise npm gateway

The experimental `@aglit-ai/server` implementation is in [packages/server](../../packages/server/README.md). It packages the minified API and a standalone Node CLI with a pinned local workerd/Miniflare dependency. The installed package runs outside this checkout; no Wrangler account, deploy command, hosted configuration or credentials are needed. Native app endpoint selection/handoff and production/HA qualification remain separate work.

A publisher-signed enterprise license is optional. Unlicensed installations record successful OIDC login emails locally (90-day latest-login retention) and can report them to an explicitly configured HTTPS collector. A valid license disables both local and remote login reporting. A supplied invalid/expired license is rejected; a licensed process stops at expiry instead of enabling tracking. The verification key is embedded at build time; no runtime key override or bypass flag is supported. Release builds must use the reviewed publisher PUBLIC key. Qualification builds use a private, throwaway test authority and must never be published as production. Licensing issuance and revocation infrastructure are not shipped.

`aglit-server check --probe-auth` checks configured discovery endpoints without sending provider secrets; `start` runs the configured gateway. Multiple OIDC providers share the account-auth SPI and publish only IDs, display names, protocol and optional icon URLs. Google uses the same OIDC adapter with a company-owned Web OAuth client, callback registration and consent-screen branding. Provider secret bindings must start with `AUTH_` and come from an explicit owner-only file outside source/package directories. Do not reuse Aglit's Google credentials. A Google discovery probe does not prove a completed Google sign-in.

The archive's exact member allowlist and credential/privacy scan must pass before distribution. Do not include environment files, state, account material, private keys, source maps, source manifests or publisher signing tools. Keep runtime console payloads suppressed and exercise normal shutdown/lock release, restart persistence and license expiry with the actual packed artifact. The current package remains private/unpublished pending release approval and production qualification.

## References

- [Runnable local and enterprise samples](../../examples/self-host/README.md)
- [OIDC Core](https://openid.net/specs/openid-connect-core-1_0.html)
- [jose JWT verification](https://github.com/panva/jose/blob/main/docs/jwt/verify/functions/jwtVerify.md)
- [Path-scoped backend HMR](backend-hot-reload.md)


### Native setup and stream qualification

Account-server bootstrap must be usable before a chat exists. Desktop exposes the shared account-server controller through an IPC handler restricted to its original local product main frame; agent calls retain the normal `p1_system` approval boundary. Mobile uses its app-owned bootstrap bridge. A public company endpoint is an account origin, not a trusted native device-control renderer.

The host readiness endpoint now reflects the native renderer boot receipt instead of hard-coded API availability. Media qualification still requires an actual host answer, connected peer, advancing decoded video and a harmless scoped input action.

The updated Desktop builds the public API client from source, pins the company worker's public signing key to the selected HTTPS origin, and keeps OIDC application sessions out of Google's token validation/refresh paths. The server advertises only the public worker key. Switching servers stops the prior relay, clears the local Remote Control grant and invalidates prior enrollment receipts; company logout also stops its relay. A changed worker key requires explicit server reselection.

The standalone CLI connector and native Desktop use the same bounded relay channel and signer interface. Desktop signs on its original device without exporting its private key. It starts the company relay only after normal enrollment and the existing local OS-authenticated Remote Control approval. `aglit account-server --server HTTPS_ORIGIN` and `aglit account-server --auth-provider PROVIDER_ID` share the same account controller as Account Management; provider IDs are independent of AI model providers.

Source qualification on November 5–6: native company discovery/key pinning, real sample OIDC/PKCE session adoption and normal local device registration passed. A native WebRTC SDK probe connected and received 126 RTP packets / 11 frames over 7.9 seconds; the browser viewer decoded 1920x1080 video with an advancing playback timeline. Fresh pixels and native Account/Remote Control panel clicks were subsequently observed in the isolated native app through the local SDK viewer. A later matching API/viewer build decoded 1920×1080 video with playback advancing from 25.855 to 103.488 seconds. These are local native transport checks, not the complete company relay journey. The task's isolated source profile still needs its local OS-authenticated Remote Control approval before company relay E2E. Mobile renderer delivery and actual native Mobile acceptance remain unqualified. No Cloudflare resource was provisioned and no real company credentials were used.

The retained older screen helper lacked `--authenticate-owner`. Native settings now reject that incompatible signed helper promptly with an update instruction instead of waiting for its unsupported command. An existing command-capable helper with the required Aglit team signature was independently verified and reused for QA. OS owner verification has not completed; Remote Control remained off and no native company relay E2E pass is claimed. Shared-display input stopped when another active hardware-control session occupied the display. No OS-authentication or frame-ownership gate was bypassed.

The source Desktop was also restarted without the company API environment override; the persisted selected company origin still authenticated the demo account and returned billing-disabled status. Loopback HTTP remained an explicit development-only test allowance. Existing released binaries still need an update containing the new account-server functionality.

Mobile keeps the configured trusted renderer origin when an account server is selected. Both ordinary and production remote-access API traffic use the selected company origin before hosted defaults or legacy API overrides. Configuration checks covered iOS/Android in development/production, including explicit UI overrides; native Mobile E2E remains unverified. The server package contains no renderer assets, so a fully disconnected Mobile UI deployment still requires separate qualification.

### Builtin Google and Apple native account handoff

The shared account-server controller admits explicitly enabled Google and Apple builtin descriptors alongside OIDC. The native transaction still uses the existing origin-pinned S256 PKCE start/exchange and one-use claim. A server-owned encrypted HttpOnly browser transaction binds the provider, exact registered callback, state, nonce, private verifier and pending native request for five minutes. Google authorization codes use S256 PKCE and signed Google JWKS validation of the transaction nonce. Apple uses a native-flow-only SameSite=None;Secure cookie for its cross-site form POST and verifies the expected nonce with its existing signed-token verifier.

Native callbacks enter the ordinary builtin provider SPI, account admission and existing session/passkey middleware. An internal capture records only a candidate session; native approval occurs after the complete canonical response remains successful and its exact session/CSRF values match. A passkey-required or otherwise incomplete response fails closed without native approval. This change does not implement native passkey completion UI. Account login does not enroll a computer, enable Remote Control, assign a team role or bypass normal OS approval.

No provider token, app bearer or private verifier is placed in native completion HTML, a deep link or a new auth store. Matching invalid native transactions never fall back to the legacy browser callback. Existing hosted flows retain their prior behavior when no native transaction is present. The source path requires actual native Stage qualification before it can be described as validated or delivered in a released binary.

### Store review login secrets

Store-review login is disabled by default, including production. To enable it for
a review window, supply private runtime secrets `AGLIT_APP_REVIEW_LOGIN_EMAILS`
(comma-separated exact accounts) and `AGLIT_APP_REVIEW_LOGIN_CODE` (six digits).
`AGLIT_APP_REVIEW_LOGIN_EXPIRES_AT` in `wrangler.toml` is a required ISO date-time;
the code stops working then. Extend it by changing the date and releasing the Public
API. Thirty wrong codes for one review account in a day also turn it off until the
day's window ends.
Reviewers do not inherit company access by email domain. Before rollout, set the private
`AGLIT_APP_REVIEW_DEVICE_IDS` binding to comma-separated UUIDs of isolated demo computers.
An empty list or any malformed entry denies all devices. A current team grant and a signed-in
human session are required. Viewer and delegator restrictions still apply. Operator access
allows desktop control and chat on the listed computers. Review access is capped at operator. Keep the demo guest free of other
accounts, personal data, shared mounts and credentials. Set `AGLIT_APP_REVIEW_NO_DEVICE_LOGIN_EMAIL` for a reviewer with no devices.
Keep reviewer emails configured during code rotation and until existing sessions are revoked.
Remove team grants and revoke sessions before retiring an identity. Never put values in
source, tracked configuration, package artifacts or logs. Use a newly rotated
code when enabling review access; the retired hardcoded code must not be reused.
Removing the bindings disables fixed review login. Invite QA remains separately
time-bounded. The public self-hosted package disables hosted review shortcuts.
