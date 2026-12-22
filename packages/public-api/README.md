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

## Local hosted worker lifecycle

### Login and email capabilities

`AGLIT_AUTH_BUILTIN_PROVIDERS` selects comma-separated native login options,
including `email` (for example, `email,google,apple`). Options retain this list order,
followed by custom providers in `AGLIT_AUTH_PROVIDERS` order. Email is shown as **Email**,
and is advertised by `/auth/providers` only when both the policy and the configured
mail delivery service support it. Omit `email` to disable email login independently
of invitation delivery. Custom OIDC login names come from `AGLIT_AUTH_PROVIDERS`.

`/auth/providers` also reports `capabilities.email.enabled` for installation email
delivery. Team access responses expose `emailDeliveryAvailable`; clients use this
to offer email sending/resending only when configured. Invitations remain pending
without mail delivery. After signing in with the invited account, recipients can
accept or reject them in Notifications → Needs Attention. The recipient APIs use
the authenticated email and never accept a body-selected account or role.

Reuse the canonical `https://dev.aglit.ai/` services for validation.
`scripts/dev/run-public-api-stack.sh` supervises the public stack separately from
the model proxy, reuses healthy services, and defers to a live public lock owner
during startup. Public service loss must not terminate active model providers.
`infra/scripts/dev-local.js` restarts an exited worker after two seconds while
retaining its healthy sibling and host proxy.

The authorization KV seed starts asynchronously after host-proxy startup. A seed
exceeding 120 seconds has its process tree stopped; failed seeding is attempted
again after 60 seconds. Missing authorization records remain denied by existing
middleware. Listener readiness does not authorize scoped metadata access.

```mermaid
sequenceDiagram
    participant L as Shared launcher
    participant P as Public owner
    participant W as Workers and host proxy
    participant S as Authorization seed
    participant M as Model proxy
    L->>P: Start missing public service
    L->>M: Reuse healthy service
    P->>W: Start workers and host proxy
    P->>S: Start asynchronous seed
    S-->>P: Failure or 120-second timeout
    P->>S: Retry after 60 seconds
    Note over W: Authorization stays deny-by-default
    W-->>P: One worker exits
    P->>W: Restart exited worker after two seconds
    P-->>L: Public owner exits
    L->>P: Restart missing public service
    Note over M: Public failure preserves model providers
```

### Validation status (2026-09-07)

Node and Bash syntax checks passed with marker
`PUBLIC_LIFECYCLE_SYNTAX_9422_OK` (execution
`1c64d18e-572e-4818-9502-be1f5c5e3500`). The updated launcher was loaded in the
existing `aglit-dev:0.1` pane on September 8 at 00:08:39 UTC. The previous public
owner was stopped gracefully; the shared launcher lock was transferred without
terminating the old model-parent shell or either model process. New public owner
18373 and both workers were listening by 00:09:12 UTC; hosted HTTPS returned 200
in 1.91 seconds (execution `5d9b2449-2834-4fa0-9c9b-b7cbfde5729d`). Model PIDs
805 (port 49280) and 68070 (port 55280) were unchanged.

The authorization seed succeeded after 96,616 ms, after HTTP workers became
ready. The scoped unauthenticated request returned 401. An initial user-profile
request timed out; the subsequent check returned 401 in 0.332 seconds (execution
`76f4f918-e2b3-4bf9-b291-2aa4ef58b6bf`). These are supporting runtime observations,
not complete acceptance proof. The owned hosted browser tab was resolved and
refreshed, but background screenshots failed because CDP capture was unavailable;
focus-taking capture was correctly refused. Real visible behavior remains unverified.

An isolated worker-exit check stopped the public worker launcher at 00:17:37 UTC.
The first successful authorization response returned at 00:17:54 UTC (401), after
502 responses and one timeout. The replacement worker PID was 32043; public owner
18373, sibling worker 18627, and both model PIDs were unchanged (execution
`fce15485-409e-4099-bf39-8378eb1dbe55`). This proves automatic replacement at the
runtime layer, not uninterrupted service or the browser behavior.

The full public owner was stopped at 00:18:50 UTC. The shared launcher observed
its exit at 00:18:52 and started its replacement at 00:18:55. New owner 34771 and
workers 34878/34883 held the expected public ports; both model processes remained
unchanged. The final HTTP check at 00:20:15 returned 401 in 0.222 seconds; seeding
succeeded after 72,946 ms (executions `f41428f4-aa1f-4544-be84-66964fe89131` and
`ac4f008b-3b2f-42b9-9c3a-d1d76ccdd047`). Earlier samples saw connection failures,
502s, and a timeout; the sparse checks do not establish an exact outage duration.
The public-only window was then released for coordinated desktop validation.

Acceptance requires coordinated real authenticated hosted checks through worker
loss, public-owner loss, slow/failed seeding, and desktop-only restart, with a
recording from the same background browser target and matching HTTP/PID evidence.
Verify authorization denial during warmup and unchanged model providers. Immediate
terminal output may be stale: confirm a unique completion marker in a subsequent
view. Browser proof must have the correct agent/session scope. All acceptance
checks remain open while another task owns the shared runtime validation window.

## Deployment

Deployment is managed with the **Wrangler CLI** (Workers + routes via the `wrangler*.toml` configs). CDKTF/Terraform has been sunset (for now).

### Prerequisites

1. Cloudflare account with access to Workers, KV namespaces, and routes for the target zone.
2. `pnpm install` completed in the monorepo.
3. Latest TypeScript bundles produced with `pnpm run build`.

`pnpm run build` is Aglit's release build: it requires a clean checkout of `origin/master` and the team features in `ee/`. In a checkout without `ee/`, run `pnpm run build:prerequisites:raw`, then `pnpm run prepare-chat` (it fills `remote-access-dist`, which the Worker config requires), then `pnpm run build:compile:raw`. The last command skips the `ee/` type-check and builds the AGPL core Worker into `dist/core/public-api`; the hosted build keeps writing `dist/bundle/public-api`. The deploy scripts publish Aglit's hosted bundle only.

### Required environment variables

Set the following variables before running `pnpm run deploy` (these are Worker runtime configuration values, not Wrangler auth).

| Variable | Purpose |
| --- | --- |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare account ID |
| `DOMAIN` | Base domain (e.g. `aglit.ai`) |
| `APP_HOST` | App hostname (`console.${DOMAIN}` by default) |
| `GOOGLE_CLIENT_ID` | OAuth client ID consumed by the Workers |
| `STRIPE_PRO_PRICE_ID`, `STRIPE_BUSINESS_PRICE_ID`, `STRIPE_ENTERPRISE_PRICE_ID` | Stripe price identifiers |
| `CF_USER_REGISTRY_NAMESPACE_ID` | KV namespace ID for the user registry |
| `CF_SUBDOMAIN_REGISTRY_NAMESPACE_ID` | KV namespace ID for subdomain metadata |
| `CF_SUBSCRIPTION_REGISTRY_NAMESPACE_ID` | KV namespace ID for subscription data |

Additional overrides (worker names, compatibility dates, etc.) are documented in the `wrangler*.toml` configs and can be supplied as optional environment variables.

### Deploying

Enroll `GOOGLE_LOGIN_CLIENT_SECRET` as an opaque secret on `aglit-public-api`
before code deployment. It must match the committed `GOOGLE_LOGIN_CLIENT_ID`;
login requests keep their explicit credential source even when the workspace
client ID is identical. A `GOOGLE_CLIENT_SECRET` binding alone does not configure
login. Code CD preserves provider secrets and rejects a missing login binding;
the explicit environment-manager secret sync includes `GOOGLE_LOGIN_CLIENT_SECRET`.
Provision credentials through the original deployer's protected credential store,
separately from code CD, without putting secret values in source or release logs.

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
- 5xx responses are logged to Workers Logs with the route and error message
- CORS support for frontend integration
- Environment-based configuration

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

### Verification

Compile the public API package and exercise the changed route with a scoped account in Staging.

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
