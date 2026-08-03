# Public API - Unified Cloudflare Worker ![Coverage](https://img.shields.io/badge/coverage-45.61%25-red.svg)

This directory contains the unified public API router deployed as a Cloudflare Worker that handles all external API routes for the Enterprise Desktop application.

## Overview

The public API router is a unified Cloudflare Worker that:
- **User Management**: OAuth-secured user authentication and profile operations
- **Subdomain Management**: RSA cryptographic verification for remote MCP access
- **Unified Architecture**: Single router handling all `/api/*` endpoints
- **Secure Storage**: KV-based data persistence with encrypted secrets

## Architecture

```
Enterprise Desktop App
        ↓ (OAuth + API requests)
Public API Router (aglit.ai/api/*)
        ↓ (services)
┌─────────────────────────────────┬─────────────────────────────────┐
│     User Management Service     │   Subdomain Management Service │
│     (Google OAuth secured)      │      (RSA cryptographic)       │
│                                 │                                 │
│  - User authentication          │  - Subdomain verification       │
│  - Profile management           │  - Tunnel management            │
│  - OAuth token verification     │  - RSA signature validation    │
└─────────────────────────────────┴─────────────────────────────────┘
        ↓ (storage)                       ↓ (API calls)
   USER_REGISTRY (KV)              Cloudflare Tunnel API
                                           ↓ (tunnel creation)
                                  Generated Subdomain (hash.aglit.ai)
```

## Deployment

Deployment is managed with the **Wrangler CLI** (Workers + routes via the `wrangler*.toml` configs). CDKTF/Terraform has been sunset (for now).

### Prerequisites

1. Cloudflare account with access to Workers, KV namespaces, and routes for the target zone.
2. `pnpm install` completed in the monorepo.
3. Latest TypeScript bundles produced with `pnpm run build`.

### Required environment variables

Set the following variables before running `pnpm run deploy` (these are Worker runtime configuration values, not Wrangler auth).

| Variable | Purpose |
| --- | --- |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare account ID |
| `DOMAIN` | Base domain (e.g. `aglit.ai`) |
| `APP_HOST` | App hostname (`app.${DOMAIN}` by default) |
| `GOOGLE_CLIENT_ID` | OAuth client ID consumed by the Workers |
| `STRIPE_PRO_PRICE_ID`, `STRIPE_BUSINESS_PRICE_ID`, `STRIPE_ENTERPRISE_PRICE_ID` | Stripe price identifiers |
| `CF_USER_REGISTRY_NAMESPACE_ID` | KV namespace ID for the user registry |
| `CF_SUBDOMAIN_REGISTRY_NAMESPACE_ID` | KV namespace ID for subdomain metadata |
| `CF_SUBSCRIPTION_REGISTRY_NAMESPACE_ID` | KV namespace ID for subscription data |

Additional overrides (worker names, compatibility dates, etc.) are documented in the `wrangler*.toml` configs and can be supplied as optional environment variables.

### Deploying

```bash
cd packages/public-api

pnpm run deploy
```
This deploys both workers using Wrangler (and applies route configuration from the `wrangler*.toml` files).

## API Endpoints

### User Management (OAuth-secured)

#### Create/Update User with Google OAuth
```http
POST /api/users/create-with-oauth
Content-Type: application/json

{
  "googleAccessToken": "ya29.a0ARrdaM..."
}
```

The canonical path is shown above. The worker also accepts the trailing-slash
form (`/api/users/create-with-oauth/`) because browser and edge normalization
can preserve that form during an OAuth callback. Both forms are the same
explicit unauthenticated bootstrap exception; adjacent or suffix-matching paths
remain behind the deny-by-default authentication boundary.

OAuth redirect validation compares a canonicalized `URL.origin` against the exact
origin allowlist. Callback paths remain intact for the provider exchange, while
origin authorization is independent of trailing-slash formatting.

#### Get Current User Profile
```http
GET /api/users/me
Authorization: Bearer ya29.a0ARrdaM...
```

#### Update Current User Profile
```http
PUT /api/users/me
Authorization: Bearer ya29.a0ARrdaM...
Content-Type: application/json

{
  "firstName": "John",
  "lastName": "Doe"
}
```

#### Delete Current User Account
```http
DELETE /api/users/me
Authorization: Bearer ya29.a0ARrdaM...
```

### Subdomain Management (Premium Feature)

**Authentication Required**: All subdomain endpoints require Google OAuth authentication via `Authorization: Bearer <token>` header.

**Subscription Required**: Subdomain management requires an active Pro, Business, or Enterprise subscription.

#### Verify Subdomain Ownership
```http
GET /api/subdomains/verify/{subdomain}
Authorization: Bearer ya29.a0ARrdaM...
```

**Response Examples:**
```json
// Success (existing subdomain)
{"exists": true, "status": "active"}

// Success (non-existent subdomain)
{"exists": false}

// Subscription required
{
  "error": "Subscription Required",
  "message": "This feature requires a Pro, Business, or Enterprise subscription",
  "requiredPlans": ["Pro", "Business", "Enterprise"],
  "currentPlan": "Free"
}
```

#### Register New Subdomain
```http
POST /api/subdomains/register
Authorization: Bearer ya29.a0ARrdaM...
Content-Type: application/json

{
  "subdomain": "abc123def456",
  "subdomainHash": "abc123def456",
  "publicKey": "-----BEGIN PUBLIC KEY-----...",
  "publicKeyFingerprint": "sha256:...",
  "registeredAt": "2025-01-09T...",
  "allowedAgents": ["source-verifier-agent"],
  "verificationService": "cloudflare_workers",
  "status": "pending"
}
```

**Note**: User ID, email, and membership plan are automatically added from the authenticated user's profile.

## Unified Router Architecture

The public API uses a single Cloudflare Worker (`aglit-public-api`) that handles all external API routes through a unified routing system:

- **Single Deployment**: One router handles all `/api/*` endpoints
- **Service Separation**: User management and subdomain services remain logically separated
- **OAuth Integration**: Google OAuth flows integrated with user management
- **Secure Storage**: KV namespaces for persistent data storage
- **Environment Isolation**: Production and development environment separation

## Security Features

### RSA Cryptographic Verification
- 2048-bit RSA key pairs with PSS padding
- SHA-256 hashing for signatures
- Challenge-response verification flow
- Public key fingerprinting for identification

### OAuth Authentication
- Google OAuth 2.0 token verification
- Secure client secret storage via Wrangler secrets
- Bearer token authentication for user endpoints
- Automatic user profile creation and updates

### Access Control
- Domain allowlist (aglit.ai only)
- User-scoped operations (users can only access their own data)
- Agent-specific permissions for subdomain operations
- RSA signature verification for cryptographic operations

### Monitoring
- Datadog metrics and error logs (production only by default)
- CORS support for frontend integration
- Environment-based configuration

#### Datadog Observability

- Request metrics: `aglit.public_api.request.count`, `aglit.public_api.request.latency_ms`, `aglit.public_api.request.error`
- Error-rate metrics: `aglit.public_api.request.server_error` (5xx), `aglit.public_api.request.client_error` (4xx)
- Error logs include sanitized error messages (PII/file path/token redaction applied before send)
- Local dev is disabled by default; production only unless `AGLIT_DATADOG_FORCE_ENABLE=1` is explicitly set for testing

## Development

### Local Remote Access Routing

Local dev should emulate production routing for Anywhere Access. Remote chat,
desktop, terminal, and session-asset API traffic must go through the public API
and the deterministic device API host (`https://<deviceId>-api.aglit.ai/...`)
instead of calling the local desktop runtime directly from web or mobile
clients.

Mobile Metro/dev-client runs use production-shaped endpoints by default. Use
`--local-endpoints` only for an explicit local proxy test; it must not be the
default simulator path.

### Coverage

```bash
pnpm run test -- --coverage
```

### Local Testing

```bash
# Start development server
wrangler dev

# Test user OAuth endpoint (requires valid Google access token)
curl -X POST http://localhost:8787/api/users/create-with-oauth \
  -H "Content-Type: application/json" \
  -d '{"googleAccessToken":"ya29.a0ARrdaM..."}'

# Test authenticated user endpoint
curl -X GET http://localhost:8787/api/users/me \
  -H "Authorization: Bearer ya29.a0ARrdaM..."

# Test subdomain verification
curl -X GET http://localhost:8787/api/subdomains/verify/test123
```

### Integration with Enterprise Desktop

The unified public API integrates with the enterprise desktop app through:

1. **UserOAuthRouter**: Handles Google OAuth authentication flows in the desktop app
2. **RemoteAccessService**: Manages RSA key generation and subdomain verification
3. **Unified API Service**: Provides consistent interface for all public API calls

## Production Considerations

### Scaling
- Cloudflare Workers automatically scale to handle traffic
- KV storage provides global distribution for user and subdomain data
- Unified router reduces deployment complexity

### Monitoring
- Use Cloudflare Analytics to monitor router performance
- Set up alerting for OAuth authentication failures
- Monitor KV usage and quota limits for both namespaces

### Security
- Regularly rotate Google OAuth client secrets via `wrangler secret put`
- Monitor for suspicious user registration patterns
- Secure storage of all sensitive configuration via Wrangler secrets

## Troubleshooting

### Common Issues

**Router not receiving requests**
- Check DNS configuration for aglit.ai domain
- Verify route patterns in wrangler.toml match `/api/users*` and `/api/subdomains*`
- Ensure router is deployed to production environment

**OAuth authentication failures**
- Verify Google OAuth client ID and secret configuration
- Check that Google access tokens are valid and not expired
- Ensure Bearer token format is correct in Authorization headers

**KV namespace binding errors**
- Check both USER_REGISTRY and SUBDOMAIN_REGISTRY namespace IDs
- Verify namespace bindings in wrangler.toml production environment
- Monitor KV usage quotas for both namespaces

### Debug Commands

```bash
# Check router status locally
wrangler dev

# View real-time logs
wrangler tail --env production --format pretty

# Test KV storage for both namespaces
wrangler kv:key list --binding USER_REGISTRY --env production
wrangler kv:key list --binding SUBDOMAIN_REGISTRY --env production

# Check deployment status
wrangler deployments list --env production

# Verify secrets configuration
wrangler secret list --env production
```

## Current Deployment

- **Worker Name**: `aglit-public-api`
- **Routes**:
  - `aglit.ai/api/users*` → User management (OAuth-secured)
  - `aglit.ai/api/subdomains*` → Subdomain management
- **KV Namespaces**: USER_REGISTRY, SUBDOMAIN_REGISTRY
- **Environment**: Production-ready with Google OAuth integration
