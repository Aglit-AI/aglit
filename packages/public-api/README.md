# Public API - Unified Cloudflare Worker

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

### Prerequisites

1. **Cloudflare Account**: Ensure you have a Cloudflare account with the aglit.ai domain
2. **Wrangler CLI**: Install Wrangler CLI for deployment
3. **API Tokens**: Configure Cloudflare API tokens for tunnel management

### Setup

```bash
# Navigate to public API directory
cd packages/public-api

# Install dependencies
npm install

# Configure Wrangler (if not already done)
npx wrangler login

# Create KV namespaces for data storage
npx wrangler kv:namespace create "USER_REGISTRY"
npx wrangler kv:namespace create "SUBDOMAIN_REGISTRY"

# Update wrangler.toml with the KV namespace IDs
```

### Environment Configuration

The unified router is configured via `wrangler.toml`:

```toml
name = "aglit-public-api"
main = "src/worker/user-management-worker.ts"
routes = [
  { pattern = "aglit.ai/api/users*", zone_name = "aglit.ai" },
  { pattern = "aglit.ai/api/subdomains*", zone_name = "aglit.ai" }
]

[env.production.vars]
ENVIRONMENT = "production"
GOOGLE_CLIENT_ID = "your_google_client_id.apps.googleusercontent.com"
CLOUDFLARE_ACCOUNT_ID = "your_cloudflare_account_id"

[[env.production.kv_namespaces]]
binding = "USER_REGISTRY"
id = "your_user_registry_kv_id"

[[env.production.kv_namespaces]]
binding = "SUBDOMAIN_REGISTRY"
id = "your_subdomain_registry_kv_id"
```

Add secrets securely via Wrangler CLI:

```bash
# Set Google OAuth client secret (REQUIRED)
wrangler secret put GOOGLE_CLIENT_SECRET --env production

# Set additional API credentials as needed
wrangler secret put CLOUDFLARE_API_TOKEN --env production
```

### Deployment Commands

```bash
# Deploy to production
wrangler deploy --env production

# Development mode with live reload
wrangler dev

# Monitor logs
wrangler tail --env production
```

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
- Error logging and metrics
- CORS support for frontend integration
- Environment-based configuration

## Development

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
