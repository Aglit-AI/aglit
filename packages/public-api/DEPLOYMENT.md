# Deployment Guide

## Public HTTP configuration

The main Worker groups non-secret HTTP settings in the JSON binding
`vars.PUBLIC_API_HTTP_CONFIG` in `wrangler.toml`. Its first middleware expands the
allowlisted string settings before the existing auth and service middleware run.
Individual bindings retain precedence, so local stacks and older configuration remain
compatible. Secrets, state bindings and settings used by Durable Objects retain their
individual bindings; credentials must never be placed in this public configuration.

Apply code and configuration together through an authorized package release. Keep the
allowlist in `src/worker/public-api-http-config.ts` synchronized when adding a grouped
setting. The JSON value must fit Cloudflare's 5 KB variable limit, and the deployment's
plain-text, JSON and secret variable count must fit the Free plan's 64-variable limit.
Verify the actual deployed count after publication; grouping does not establish the
remaining request, CPU, KV or Durable Object usage limits.

Customer Host download lookups return fixed Mac App Store and Microsoft Store
metadata. Public downloads remain disabled until the exact listings are live.
Legacy versioned installer and factory archive paths validate their original
strict names, then return 410 without GitHub or storage requests. The old Host
release repositories have been deleted. `PUBLIC_API_CUSTOMER_RELEASE_STORAGE`
is accepted only for configuration compatibility and selects no download source.
Authenticated Desktop release metadata, updater YAML and asset-proxy aliases
remain retired; Desktop's own GitHub updater is independent of these Host routes.
See [Host store distribution](../../docs/agent-guidance/host-store-distribution.md).

```text
request -> expand public HTTP settings -> KV/CORS/auth middleware -> existing route
```

## Public build asset aliases

Workers Assets serves `/assets/*`, `/remote-access/assets/*` and
`/devices/assets/*` directly. `static-asset-redirects` maps the two legacy
prefixes to `/assets/*` with internal 200 rewrites; `copy-chat-dist.cjs` publishes
it as `_redirects` alongside `static-asset-headers` as `_headers`.

Keep these exceptions limited to public build bytes. API and scoped document
routes still execute the application Worker. Its existing HTML navigation
fallback owns SPA behavior; the asset binding uses `not_found_handling = "none"`
so an absent chunk returns 404 instead of immutable HTML. Bundled asset names
are content-versioned and retain the one-year immutable cache policy; public
company assets retain a five-minute policy. Keep the `! Cache-Control` removal
before the company override so Cloudflare does not join both cache policies.

```text
public asset alias -> Assets internal rewrite -> /assets/file -> static bytes
API or scoped page -> application Worker -> existing auth and routing
```

## Local Development

### Default Mode (Local KV)

To run all Cloudflare workers locally with isolated KV:

```bash
pnpm run dev
```

This starts:
- **public-api** on http://localhost:8787
- **subdomain-proxy** on http://localhost:8788

Features:
- Worker executes locally so device auth can reach `127.0.0.1:49118`
- Uses local KV (persisted to `.wrangler/state/dev`)
- Canonical development UI uses `dev.aglit.ai` (`ENVIRONMENT=development`)
- Environment loaded from `.env.development`
- Sign in on `dev.aglit.ai` creates the local account through the normal auth flow

The existing private gateway serves the canonical Dev origin. Legacy launcher
defaults and background service bindings may still use `aglit.app`; verify actual
configuration before treating a consumer as migrated. See
[private development access](../../docs/development/private-tailscale-dev-client.md).

### Production Data Mode

To load production env files and connect to **production KV namespaces**:

```bash
pnpm run dev:prod
```

**Warning:** `--prod` connects to real production data. Changes will affect live users.

## Production Deployment

From the PublicAPI package, build once and deploy the resulting artifacts:

```bash
pnpm run build
pnpm run deploy
```

Build prepares the hosted UIs and Worker bundles. Deploy scans those artifacts,
requires all four Worker bundles, uploads them with Wrangler `--no-bundle`, and
checks that hosted UI entry assets match the built bytes. Deployment does not
rebuild. The default deployment includes Public API (`wrangler.toml`), notification
capability (`wrangler-notification.toml`), subdomain proxy
(`wrangler-subdomain-proxy.toml`), and third-party API
(`wrangler-third-party-api.toml`, `3p-api.aglit.ai`). `deploy:wrangler` is an alias
for this complete deployment. Routes, state bindings, provider secrets and security
settings retain their existing ownership and configuration.

Both commands require a clean source checkout. Manual releases use exact current
`origin/master`. Package CD supplies `AGLIT_PACKAGE_CD_SOURCE_COMMIT`, which must
equal checkout HEAD and belong to fetched master history; newer merged commits do
not change that queued revision. The deploy command checks source again before
any upload. The retired Pipeline job, recovery, lease and publication-proof
contracts are no longer part of this package path.

Environment variables are loaded from `.env.production`. Cloudflare uploads use
the existing machine deployment credential resolver; deployment never falls back
to a personal interactive account. Configured APNs and notification identity
secrets retain their existing upload behavior.

## Verify hosted Console desktop changes

For changes to remote desktop signaling in the Console, verify the published
renderer with a team member account and an enrolled guest. Open Live Desktop
and confirm that the video track decodes a full-size frame and keeps advancing.
When changing compatibility with guests that send JSON event batches, check that
the browser continues receiving events and that the desktop stays connected
between batches.

## Deployment Strategy

### Wrangler Deployment (Default)

The default `pnpm run deploy` deploys using Wrangler:

1. **Workers**: Deployed using Wrangler CLI
2. **Routes**: Managed by Wrangler configuration files (the `wrangler*.toml` files)

This gives you:
- ✅ Reliable deployments every time
- ✅ Fast deployment (no Terraform overhead)
- ✅ Full control via Wrangler configuration
- ✅ Routes are automatically updated with worker deployments

### Note On Terraform/CDKTF

Terraform/CDKTF support has been sunset (for now). Historically we avoided Terraform-based deploys due to Cloudflare provider inconsistencies.

**⚠️ Historical context**: The Cloudflare Terraform provider has had issues where computed values (`startup_time_ms`, `modified_on`, etc.) change between plan and apply, causing deployment failures:

```
Error: Provider produced inconsistent result after apply
│ .startup_time_ms: was cty.NumberIntVal(24), but now cty.NumberIntVal(32)
```

Wrangler-based deployments avoid this class of issue entirely.

## Environment Files

- `.env.development` - Used for local development (`pnpm run dev`)
- `.env.production` - Used for production deployment (`pnpm run deploy`)

Both files are git-ignored. Copy from `.env.example` to get started.

## Environment Variables

Make sure these environment variables are set in your env file:

- `CLOUDFLARE_ACCOUNT_ID` - Your Cloudflare account ID
- `CLOUDFLARE_ZONE_ID` - Your Cloudflare zone ID
- `GOOGLE_CLIENT_ID` - Google OAuth client ID
- `GOOGLE_CLIENT_SECRET` - Google OAuth client secret
- `MICROSOFT_LOGIN_CLIENT_ID` - Microsoft Sign In client ID for desktop/public-api login
- `MICROSOFT_LOGIN_CLIENT_SECRET` - Microsoft Sign In client secret for token exchange
- `MICROSOFT_TENANT_ID` - Microsoft tenant ID, or `common` for multi-tenant sign-in
- `STRIPE_SECRET_KEY` - Stripe secret key
- `STRIPE_WEBHOOK_SECRET` - Stripe webhook secret
- `STRIPE_PRO_PRICE_ID` - Stripe Pro price ID
- `STRIPE_BUSINESS_PRICE_ID` - Stripe Business price ID
- `STRIPE_ENTERPRISE_PRICE_ID` - Stripe Enterprise price ID

## Troubleshooting

### Terraform deployment fails with "inconsistent result"

If you hit Terraform/CDKTF errors, you're likely following older instructions. Use `pnpm run deploy` (Wrangler) instead.

### Workers not updating after deployment

Check that you're using the correct configuration file:
- Public API: `wrangler.toml`
- Subdomain Proxy: `wrangler-subdomain-proxy.toml`

### Missing environment variables

Wrangler will use the values from `wrangler.toml` files. Make sure all required secrets are set in Cloudflare:

```bash
# Set secrets
wrangler secret put GOOGLE_CLIENT_SECRET
wrangler secret put MICROSOFT_LOGIN_CLIENT_SECRET
wrangler secret put STRIPE_SECRET_KEY
wrangler secret put STRIPE_WEBHOOK_SECRET
```

For Microsoft Sign In, set `MICROSOFT_LOGIN_CLIENT_ID` and
`MICROSOFT_TENANT_ID` in the worker environment and store
`MICROSOFT_LOGIN_CLIENT_SECRET` as a Wrangler secret. Legacy aliases
(`MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`, `AZURE_CLIENT_ID`,
`AZURE_CLIENT_SECRET`, `AZURE_TENANT_ID`) are still accepted by the
current worker code, but new setup should use the `MICROSOFT_LOGIN_*`
names above.
