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
