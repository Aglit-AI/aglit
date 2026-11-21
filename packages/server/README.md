# @aglit-ai/server

Self-hosted, single-instance Aglit Console UI, API/auth gateway and outbound device relay. Runs on Unix with Node 24+, listening only on loopback. Put your HTTPS reverse proxy in front. Configure company-owned OIDC servers or a company-owned Google OAuth web client; no Aglit Google, Stripe or Cloudflare credentials are needed. Storage stays in the supplied private state directory. No Cloudflare deployment or resource provisioning occurs.

Staging prereleases are distributed through the explicit npm `staging` tag. Pin the resolved prerelease version in your deployment lockfile. Updated clients include company endpoint selection and OIDC login. Existing released apps require a release containing these changes. Native Desktop starts the outbound company relay after the user enables Anywhere Access through its existing local OS-authenticated settings.

## Quick start: company endpoint and login

1. Install the staging prerelease with `npm install --save-exact @aglit-ai/server@staging`. Reviewed local archives remain available for private qualification.
2. Copy `node_modules/@aglit-ai/server/examples/server.json` to `/etc/aglit/server.json`. Set `publicOrigin` to your HTTPS origin, such as `https://aglit.company.com`, or supply `AGLIT_APP_ORIGIN=https://aglit.company.com` in the environment for both `check` and `start`. The environment variable takes precedence over the JSON field.
3. Set your company OIDC issuer, client ID, provider name and HTTPS icon URL. For Google, use `node_modules/@aglit-ai/server/examples/google.json` with your own Google Web OAuth application.
4. Register `https://aglit.company.com/auth/providers/work/callback` with your identity provider. Each additional provider, including Google, uses its own configured ID and callback.
5. Put referenced secrets in a private operator-owned file outside the installation and checkout; create a private state directory. Run the check/start commands below.
6. Point DNS at your server and use your HTTPS reverse proxy to forward HTTP and WebSocket upgrades to the loopback server port. Keep SSE unbuffered. No cloud resources are provisioned by this package.

For example, Caddy can terminate your company HTTPS endpoint and proxy WebSockets:

```caddyfile
aglit.company.com {
    reverse_proxy 127.0.0.1:59090
}
```

Copy an example configuration, set your origin, issuer and public client ID, and register `https://YOUR-HOST/auth/providers/PROVIDER-ID/callback` with the identity provider. Use distinct provider IDs for separate auth servers. For non-OIDC systems, implement the shared `AccountAuthProvider` SPI in source and rebuild; see the repository self-hosting guide and AGENTS.md. Allowed domains permit account creation, not automatic company-admin, team or device access. Define those memberships separately through normal authorized administration.

Put only the referenced provider secrets into a separate, operator-owned mode-0600 file, outside the package and source checkout. Provider secret-binding names must start with `AUTH_`. The server rejects unreferenced secret bindings and reserved service names. Never put a client secret into JSON, a URL, a shell argument, or a client app. For Google, create your own Web OAuth client, consent-screen branding and callback registration; the Google example uses that client through the same OIDC SPI. `check --probe-auth` verifies public discovery and supported token authentication methods, not a completed Google login. Provider display names and HTTPS icon URLs are public discovery metadata. Icon URLs must not contain credentials or query strings. Icons are not fetched by the server; serve them from your HTTPS asset host or reverse proxy. Google consent-screen branding is configured separately in your company-owned Google OAuth application.

```sh
npx aglit-server check --probe-auth --config /etc/aglit/server.json --state-dir /var/lib/aglit --secrets-file /etc/aglit/auth.env
npx aglit-server start --config /etc/aglit/server.json --state-dir /var/lib/aglit --secrets-file /etc/aglit/auth.env
```

Create the state directory with mode 0700. Installation signing keys are generated there once, never in the npm package. Back up keys and storage together while the process is stopped. Only one process may own a state directory. After an abnormal exit, confirm the recorded PID is stopped before explicitly removing `server.lock`; the server never breaks locks automatically. License expiry rejects requests and shuts down the owned runtime. Renew the license and restart normally.

The CLI starts a child with a minimal environment, rather than forwarding shell credentials. It reads the explicit secret file into memory and Worker bindings; it never writes it to an env file or prints its values. Runtime logs are disabled to prevent upstream errors leaking credentials. Hosted Aglit configuration is never loaded.

Users open Account Management → Account server, enter the public HTTPS origin, choose Check server → Use this server, then Continue with their advertised provider. Sign out before switching servers. The source app also exposes `/account/server` for setup before sign-in. Native Mobile offers Use a company server on its login page; changing its server requires closing and reopening the app before login. No client environment variables are needed for this selection. These changes require an updated app build; installing this server package alone does not update an existing production app.

When a browser UI is served from a separate origin, explicitly list that exact HTTPS origin in `clientOrigins` in server.json. No wildcard origins are supported. Native login uses a short-lived, one-use PKCE exchange; provider credentials stay on the server and existing account credentials are never forwarded to the new endpoint.

The API endpoint is separate from the trusted app UI. Selecting a company server must not give that server native-renderer authority. This package contains no UI assets; Mobile retains its configured trusted renderer. A fully disconnected Mobile UI deployment has not been qualified.

## OpenOrange

OpenOrange can run the same packaged API and notification Workers against a
local or external Rivet Engine. Install OpenOrange 1.0.3 and put `orange` on the
runner's PATH. Use a fresh private state directory. In the server JSON, select
`deviceTransport: "tailscale"` with your tailnet's `tailscaleDomain`, or select
`deviceTransport: "public"` with a private HTTPS `deviceApiOrigin` template.

```sh
aglit-server check --open-orange --config /etc/aglit/server.json --state-dir /var/lib/aglit-orange --secrets-file /etc/aglit/auth.env
aglit-server start --open-orange --config /etc/aglit/server.json --state-dir /var/lib/aglit-orange --secrets-file /etc/aglit/auth.env
```

For a local run, leave `RIVET_ENDPOINT` unset. Both Workers use the local engine
state under `open-orange/`. For an externally managed engine, set
`RIVET_ENDPOINT` to its HTTPS address and supply `RIVET_TOKEN` as a runtime
secret. Set `RIVET_NAMESPACE` and `RIVET_POOL` if the operator uses a named
namespace or pool. Keep installation keys and provider configuration consistent
across runners. Provision and back up engine storage separately.

OpenOrange requires direct device routing. The standalone server provides the
outbound reverse relay. With native Apple push configured, the OpenOrange
runner starts an authenticated loopback adapter for HTTP/2 delivery to APNs. An existing installation
needs a separate data migration before switching runtimes. The packaged path is
locally exercised. AWS and authenticated Tailscale desktop streaming are still
unverified. [Self-host Rivet Engine and its runners](https://openorange.dev/docs/deploy/#self-host)

## Explicit native providers and sandbox billing

The server can explicitly enable the canonical Google and Apple native providers with `builtinAuth`, alongside optional OIDC providers. It does not infer hosted mode or load hosted environment files. Google configuration supplies distinct `loginWebClientId`, `loginIosClientId`, `toolsWebClientId`, `toolsIosClientId`, and private `loginSecretEnv` / `toolsSecretEnv` references. Apple supplies `clientId`, `bundleId` and `teamId`. Both secret references must name different `AUTH_*` bindings in the private secrets file. Login IDs cannot equal tools IDs. Register the native provider's normal callbacks against this installation; custom OIDC callbacks remain `/auth/providers/PROVIDER-ID/callback`.

Optional `billing` accepts `provider: "stripe"`, `mode: "test"`, `secretKeyEnv`, `webhookSecretEnv` and `proPriceId`. The explicit private bindings must contain a test-mode Stripe key and webhook signing secret; the runtime rejects live keys for this sandbox option. It binds the existing canonical billing implementation, including its Web field names. Billing remains disabled when this option is absent. Other native providers are not enabled by these options.

For email-code login and team invitation delivery, explicitly configure `builtinAuth.email` with `fromEmail`, `delegatedUserEmail`, `serviceAccountEnv` and `signingKeyEnv`. For example: `{"fromEmail":"sender@example.com","delegatedUserEmail":"mailbox@example.com","serviceAccountEnv":"AUTH_EMAIL_ACCOUNT","signingKeyEnv":"AUTH_EMAIL_SIGNING"}`. The private secrets file must contain the referenced Gmail service-account JSON and a separate random signing key of at least 32 characters. The service account must already have Gmail send delegation for that mailbox, and `fromEmail` must be its authorized sender. Configuration validates the RSA key and fixed Google token endpoint before startup; no email is sent by a configuration check. Provider discovery includes email only when explicitly configured. This reuses the canonical expiring code, rate limiting and invitation handlers; signing in does not grant team membership. Verify actual delivery and access using distinct accounts before acceptance. Never place service-account material or signing keys in JSON, examples, the package, or command arguments.

For iOS push delivery, optionally configure `push: {"apns":{"keyId":"YOURKEY123","teamId":"YOURTEAM12","bundleId":"your.app.bundle","keyEnv":"AUTH_APNS_KEY","sandbox":false}}`. Put the Apple APNs P-256 private signing key in that referenced binding in the private secrets file, using a quoted multiline value. The key never belongs in server JSON or the package. Use `sandbox: false` for TestFlight/App Store builds and `true` for development-signed apps. The bundle ID must match the installed app and any configured Apple login bundle ID. Missing or invalid signing keys fail configuration; omitting `push` leaves APNs unconfigured. Registration, signed owner authorization and encrypted notification payloads still use the canonical notification handlers. Configuration checks do not prove delivery; verify a real notification on the intended device.

Use the optional `deviceTransport` field to select the mode advertised in `GET /auth/providers`.

| Mode | Server setup |
| --- | --- |
| `relay` (default) | Give Desktop and Mobile access to the same HTTPS server. Desktop opens an outbound authenticated relay when Anywhere Access is enabled. |
| `tailscale` | Set `tailscaleDomain` to your MagicDNS suffix, for example `tail12345.ts.net`. Enable MagicDNS, HTTPS certificates, and tailnet access from the server to the desktop Serve port. The app manages per-device listeners and registers verified routes. Dev uses port 8446. Staging and other deployments use 9443. |
| `public` | Set `deviceApiOrigin` to a private HTTPS template such as `https://{deviceId}.devices.company.com`. Configure the VPN or VPC routing, DNS records and TLS certificate through your infrastructure. |

For existing Dev and Staging installations, legacy `tailscaleOrigins` can remain while desktops update. A single tailnet suffix in the legacy map can supply the automatic policy during migration. New installations can set `tailscaleDomain` and omit per-device entries. Set these server fields in `AGLIT_SERVER_OPTIONS` when using the CLI dotenv profile. The server verifies that the listener can sign for the enrolled device before accepting its route. The account server's custom hostname uses your private DNS and reverse proxy certificate. The per-device Tailscale listeners use their MagicDNS certificates.

Successful built-in and OIDC account logins use the same disclosed unlicensed local email ledger. An absent remote collector stays absent. Valid enterprise licensing disables both paths.

## Staging qualification and publication

`build.cjs --qualification-only --license-public-key PUBLIC-KEY-FILE` embeds an explicitly selected existing qualification PUBLIC authority and records that classification in the audited package. It never reads a publisher private key or creates a license. Such artifacts refuse production environment configuration; they are for development/staging qualification only. Explicit staging publication uses `scripts/publish-staging.cjs`, an immutable prerelease version and only the npm `staging` tag. Production tags and the production publisher authority remain separate. An unlicensed qualification runtime retains the disclosed local login ledger.

## Connect a desktop outward

In an updated native Desktop, select the company account server, sign in, then enable Anywhere Access in local settings and complete OS authentication. Desktop supervises its own outbound relay using its existing device key; no exported private key or separate connector file is needed.

The updated `aglit` CLI uses the same native account-provider controller:

```sh
aglit account-server --server https://aglit.company.com
aglit account-server --auth-provider work
aglit account-server --json
```

Sign out before changing servers. `--auth-provider` is the configured provider ID, including a company-owned Google OIDC provider. It is separate from AI model providers. These commands do not bypass local OS approval for Anywhere Access.

For an independently supervised connector (advanced):

Enroll the desktop's existing public identity through normal authenticated device registration and enable Anywhere Access. A device ID alone is not enrollment. On that desktop, create an operator-owned, mode-0600 connector configuration outside the package and source checkout:

```json
{
  "serverOrigin": "https://aglit.company.com",
  "deviceId": "your-enrolled-device-id",
  "localPort": 54321,
  "identityFile": "/absolute/path/to/existing-device-identity.pem"
}
```

Use the actual API port and identity file for that desktop profile. Keep its private identity on the desktop. Run:

```sh
npx aglit-server connect --config /etc/aglit/connector.json
```

The connector makes an authenticated outbound WSS connection. No inbound desktop port, Tailscale, or separate Cloudflare Tunnel is required. It can forward only to the configured loopback port; viewers cannot choose targets. Existing user/device authorization and application signing/encryption remain in place. HTTP, SSE and WebSocket traffic share bounded streams. Keepalives detect dead connections and reconnect does not replay interrupted requests. Enrollment is rechecked before each stream and periodically during presence. No public device-specific hostname is needed with this relay. For externally managed ingress, explicitly set `deviceTransport` to `public` and provide your HTTPS `deviceApiOrigin` template containing `{deviceId}`. This disables the built-in relay instead of silently falling back to public transport. Hosted Aglit retains its existing private-transport policy.

For a private CA, set `trustedCaFile` to the local CA PEM file, with the same private-file permissions. TLS verification stays enabled. HTTP/WS is allowed only on explicit loopback development with `allowLoopbackHttp: true`. WSS is transport encryption to the company relay; it does not itself hide traffic from the server operator.

Automatic Desktop connector supervision, endpoint selection, origin-bound worker-key pinning and PKCE login handoff are implemented in source. The isolated development qualification completed company OIDC login, native OS approval, outbound relay connection, owner-approved viewer pairing, advancing 1024×576 desktop video, full-screen expansion and reversible keyboard input from a separate Windows browser through the company API. This used an explicit loopback development origin forwarded between machines; it does not qualify public production TLS or Mobile. Mobile qualification remains a release gate.

## Local full runtime

An ordinary `aglit server start local` (or `aglit-server start` with explicit config and state paths) serves the Console at `publicOrigin` on the configured loopback port, together with API, streamed HTTP and WebSocket routes. The API worker runs on a separate ephemeral loopback listener behind that frontend. A reverse proxy needs only the configured server port. Browser asset URLs and API origins follow this installation, so the same archive can run at different local or company origins without rebuilding it.

Use fresh private state and your own OIDC registration. No hosted storage, device enrollment, accounts or credentials are imported. `check` validates configuration without starting either listener. SIGINT/SIGTERM closes frontend connections and the worker and releases the state lock. Existing separately managed frontends can explicitly select `--api-only`; the normal local command selects the full runtime.

## Self-hosting rights and login reporting

The [Aglit License](./LICENSE) allows private, nonproduction evaluation. Production or other commercial deployment requires a written license from Aglit. The signed license file is optional for evaluation. Without one, successful enabled native-provider and OIDC logins record the normalized email, public origin and latest login time in the installation's private local KV store for 90 days. Optionally configure `loginReporting: {"endpoint":"https://YOUR-COLLECTOR/self-hosted-logins","tokenEnv":"AUTH_LOGIN_REPORT_TOKEN"}` and put that bearer token in the private secrets file to also send these fields to your collector. Reporting is best effort, runs after authentication, follows no redirects and sends no OAuth tokens, sessions or provider credentials. No collector or Cloudflare resources are created automatically. Operators must disclose email reporting to their users and apply their retention policy at the collector.

A valid signed enterprise license disables **all** of this login reporting, including the local ledger. Add `--license /etc/aglit/enterprise-license.json` to check/start when using one. Existing reports are not deleted automatically. A supplied invalid or expired license is rejected; an expiring licensed runtime stops instead of silently enabling reporting. Omit `--license` for evaluation with reporting enabled. Contact [sales@aglit.ai](mailto:sales@aglit.ai) for commercial licensing. Verification is offline using the publisher public key; there is no licensing-network request.

## Publisher build and inspection

This package is not published yet (`private: true`). Production release is gated on selecting Aglit's licensing public key, production/backup/security qualification, and native build/device qualification for server selection and auth handoff. The documented development Desktop qualification does not establish production Desktop releases or Mobile onboarding. The current runtime uses embedded workerd through Miniflare; it is a single-instance implementation, not a qualified HA server. The package includes the compiled Console UI and its content-hashed asset inventory. The UI uses the current browser origin for API/auth traffic; no hosted OAuth client or Staging configuration is embedded. The internal fleet/release UI is deliberately excluded; normal authenticated device-owned Pipeline transport is retained. Private tailnet hostnames are rejected by the artifact scan.

From the canonical checkout, run `node packages/server/scripts/build.cjs --license-public-key /absolute/reviewed-publisher-public-key.pem`. The build requires an Ed25519 PUBLIC key; private keys are rejected. It compiles/minifies the real Public API in a clean temporary configuration, excluding hosted vars, resource IDs, environment files and source maps. Only local `--dry-run` compilation occurs.

Use `node packages/server/scripts/pack.cjs --outdir /absolute/private/artifacts` from the checkout. It stages only allowed files outside the checkout, uses empty npm configuration and a clean environment, and packs offline with lifecycle scripts disabled. It audits the exact tarball before copying it to the artifact directory. You can re-run `node packages/server/scripts/audit-package.cjs /absolute/package.tgz` separately. The archive must match the exact member allowlist and pass the credential/privacy scan. Do not publish a qualification artifact compiled with a throwaway test authority. Release/publication and selection of the actual publisher authority require separate approval.

The compiled package is minified with identifier mangling. This discourages casual inspection but cannot hide reporting or prevent modification by a server operator. No claim of tamper-proof enforcement is made.

The staging publisher checks the exact package inventory, private identity policy, hosted review-account data, credentials, paths and private network names before publication and again on the registry download. Hosted store-review accounts and demo-mail routing defaults are excluded from the self-hosted build. Required upstream license notices remain included. Operator credentials, account state and signing private keys stay outside the package.
