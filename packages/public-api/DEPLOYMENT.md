# Deployment Guide

## Quick Start

To deploy the public API workers to Cloudflare:

```bash
pnpm run deploy
```

This will:
1. Build the TypeScript code
2. Bundle the workers
3. Deploy both workers using the **hybrid deployment** approach

## Deployment Strategy

### Hybrid Deployment (Default)

The default `pnpm run deploy` uses a hybrid approach that works around Cloudflare Terraform provider bugs:

1. **Workers**: Deployed using Wrangler CLI (reliable, no provider bugs)
2. **Routes**: Managed by Wrangler configuration files (in `wrangler.toml` files)

This gives you:
- ✅ Reliable deployments every time
- ✅ Fast deployment (no Terraform overhead for workers)
- ✅ Full control via Wrangler configuration
- ✅ Routes are automatically updated with worker deployments

### Alternative: Wrangler Only

You can also deploy directly with Wrangler:

```bash
# Deploy both workers
pnpm run deploy:wrangler

# Or deploy individually
wrangler deploy
wrangler deploy --config wrangler-subdomain-proxy.toml
```

### Why Not Terraform/CDKTF?

**⚠️ Known Issue**: There is a bug in the Cloudflare Terraform provider where computed values (`startup_time_ms`, `modified_on`, etc.) change between plan and apply, causing deployment failures:

```
Error: Provider produced inconsistent result after apply
│ .startup_time_ms: was cty.NumberIntVal(24), but now cty.NumberIntVal(32)
```

This is a known bug in the Cloudflare Terraform provider. The hybrid deployment approach using Wrangler works around this issue entirely.

## Environment Variables

Make sure these environment variables are set (via `.env.local` or environment):

- `CLOUDFLARE_API_TOKEN` - Your Cloudflare API token
- `CLOUDFLARE_ACCOUNT_ID` - Your Cloudflare account ID
- `CLOUDFLARE_ZONE_ID` - Your Cloudflare zone ID
- `GOOGLE_CLIENT_ID` - Google OAuth client ID
- `GOOGLE_CLIENT_SECRET` - Google OAuth client secret
- `STRIPE_SECRET_KEY` - Stripe secret key
- `STRIPE_WEBHOOK_SECRET` - Stripe webhook secret
- `STRIPE_PRO_PRICE_ID` - Stripe Pro price ID
- `STRIPE_BUSINESS_PRICE_ID` - Stripe Business price ID
- `STRIPE_ENTERPRISE_PRICE_ID` - Stripe Enterprise price ID

## Troubleshooting

### Terraform deployment fails with "inconsistent result"

This is a known Cloudflare provider bug. Use Wrangler instead:

```bash
pnpm run deploy:wrangler
```

### Workers not updating after deployment

Check that you're using the correct configuration file:
- Public API: `wrangler.toml`
- Subdomain Proxy: `wrangler-subdomain-proxy.toml`

### Missing environment variables

Wrangler will use the values from `wrangler.toml` files. Make sure all required secrets are set in Cloudflare:

```bash
# Set secrets
wrangler secret put GOOGLE_CLIENT_SECRET
wrangler secret put STRIPE_SECRET_KEY
wrangler secret put STRIPE_WEBHOOK_SECRET
```
