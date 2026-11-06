# Self-hosted account authentication sample

This sample runs the real Public API and its OIDC adapter locally, using one
explicit demo identity. Google and Stripe are absent. It does not use the shared
Aglit development app, hosted accounts or cloud storage.

Prerequisites: a Unix host (exercised on Agle/macOS), Node 24, locked repository dependencies and generated public API
contracts (`node scripts/sync/sync-public-api-types.js`). Windows private-state ACL support is not yet qualified. Existing prepared remote
UI assets are optional: without them this is an authentication/API sample.

From the repository root, use two terminals:

```sh
node scripts/self-host/sample-oidc-provider.mjs
```

```sh
node scripts/self-host/run.cjs \
  --config examples/self-host/aglit.sample.json \
  --state-dir "$HOME/.aglit-ai/self-host-sample"
```

Open **http://127.0.0.1:59090/auth/providers/work/start** and choose **Sign in as
demo user** on the local identity-provider page. The callback sets a host-only
HttpOnly Aglit session cookie and a separate CSRF cookie. Use
`http://127.0.0.1:59090/api/users/me` to verify the authenticated account. Provider
discovery is at `http://127.0.0.1:59090/auth/providers`.

The demo issuer binds only to loopback on port 59091. It uses an ephemeral signing
key, code + PKCE, nonce and single-use grants. The fixed `aglit-demo@example.test`
identity is deliberately not a real sign-in service. Never expose this issuer to
a network or use the demo configuration for deployment. Stop both commands with
Ctrl-C. Retain the private state directory to check persistence on a later start;
removing it resets this installation.

## Device browser check

For an owned simulator/emulator that reaches this same server through loopback,
use `aglit.devices.json` and start the demo issuer with matching origins:

```sh
AGLIT_SAMPLE_OIDC_ORIGIN=http://localhost:59091 AGLIT_SAMPLE_APP_ORIGIN=http://localhost:59090 node scripts/self-host/sample-oidc-provider.mjs

node scripts/self-host/run.cjs --config examples/self-host/aglit.devices.json --state-dir "$HOME/.aglit-ai/self-host-device-sample"
```

Both ports must reach the same host. For a task-owned Android emulator on that
host, select its exact serial from `adb devices` as `ANDROID_SERIAL`, then use:

```sh
adb -s "$ANDROID_SERIAL" reverse tcp:59090 tcp:59090
adb -s "$ANDROID_SERIAL" reverse tcp:59091 tcp:59091
```

If the API runs on another authorized development host, forward those two
loopback ports to the emulator host first. Do not expose the demo issuer to a
public interface. Open
`http://localhost:59090/auth/providers/work/start?return_to=%2Fapi%2Fusers%2Fme`
in the device browser, submit the demo consent, and reload the resulting account
response. Remove the task-owned reverse mappings and forwards when finished.

Verified November 5, 2026 on an Android 36.1 arm64 emulator: browser consent,
OIDC callback, authenticated account HTTP 200 and retained session after reload.
This exercises browser authentication only. Native app endpoint selection,
native account handoff, desktop enrollment and remote control remain separate
acceptance requirements; an installed mobile app or browser session does not
establish them.

## Your identity provider

Copy `aglit.enterprise.json` to your deployment configuration and replace the
example origin, issuer, client ID and allowed account domains. Register this
redirect at your identity provider:

```text
https://aglit.example.com/auth/providers/work/callback
```

Use a private copy of `enterprise.env.example` outside the checkout, with mode
0600 on Unix. The file should contain the real `ENTERPRISE_OIDC_CLIENT_SECRET`.
Start with `--env-file /absolute/private/enterprise.env` as well as your config and
state directory. The launcher generates stable session/RSA keys in that directory
and does not inherit your shell's Google, Stripe or Cloudflare credentials.

The OIDC provider must supply a stable subject and a verified email claim, and
support S256 PKCE and RS256 or ES256 ID tokens. A confidential client defaults to
`client_secret_basic`; set `tokenEndpointAuthMethod` to `client_secret_post` if
required by that client. Keep the real issuer HTTPS and omit the loopback flag.

Place a TLS ingress in front of the API's loopback listener. `Caddyfile` illustrates
the API host; it does not provision DNS or device routes. Every enrolled device
must also have a reachable, authenticated device ingress matching
`deviceApiOrigin`. Domain account provisioning does not grant team/device access.

Check an installation without printing credential values:

```sh
node --import tsx scripts/self-host/check-config.ts \
  --config /absolute/installation.json \
  --env-file /absolute/private/enterprise.env
```

Before the launcher has generated its keys this checker will also ask for
`SESSION_HMAC_SECRET`. Afterward, the launcher's private `worker.env` includes that
key. Back up installation keys and storage together; never commit either.

Hosted Aglit remains `hosted` with Google login and Stripe billing required.
Enterprise opt-outs require the explicit `self-hosted` mode and do not grant a
paid subscription or bypass authorization. Existing enrolled Aglit passkeys fail
closed if additional verification is required. Custom desktop/mobile native
handoff, a user-facing server selector, production container/HA qualification and
physical-device access are not demonstrated by this browser-auth sample.

See [the SPI and full environment contract](../../docs/development/enterprise-self-hosting.md).

For a longer local manual QA session, set `AGLIT_SAMPLE_TOKEN_TTL_SECONDS=3600` when starting the sample issuer (default 300 seconds; bounded to 300–3600). This affects only the loopback demonstration issuer, never an enterprise identity provider or production authentication policy.
