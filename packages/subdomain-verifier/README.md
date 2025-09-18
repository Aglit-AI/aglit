# Subdomain Verifier Service

A cryptographic subdomain verification service for secure remote MCP access. Provides RSA-based domain ownership verification with pluggable storage backends.

## Features

- **Cryptographic Security**: RSA-4096 signature verification
- **Pluggable Storage**: Memory, Cloudflare KV, Redis, File system
- **Platform Agnostic**: Cloudflare Workers, Express server, AWS Lambda
- **Enterprise Ready**: Configurable security policies and audit logging
- **Developer Friendly**: TypeScript, comprehensive testing, clear documentation

## Quick Start

### Development with Memory Storage

```bash
npm install
npm run build
npm run dev
```

### Cloudflare Workers Deployment

1. **Install dependencies**:
   ```bash
   npm install
   npm install -g wrangler
   ```

2. **Login to Cloudflare**:
   ```bash
   wrangler login
   ```

3. **Create KV namespace**:
   ```bash
   wrangler kv:namespace create "SUBDOMAIN_REGISTRY"
   ```

4. **Update wrangler.toml** with the KV namespace ID:
   ```toml
   [[kv_namespaces]]
   binding = "SUBDOMAIN_REGISTRY"
   id = "your-kv-namespace-id"  # Replace with actual ID
   ```

5. **Deploy**:
   ```bash
   npm run build
   npm run deploy:cloudflare
   ```

6. **Configure DNS**:
   - Add CNAME record: `subdomain-verifier.aglit.ai` → `subdomain-verifier.your-account.workers.dev`
   - Or use custom domain in Cloudflare dashboard

### Express Server Deployment

```typescript
import { createServer } from '@aglit-ai/subdomain-verifier/platforms/express-server';

const server = await createServer({
  port: 3000,
  verification: {
    debug: true,
    challengeExpiryMinutes: 10
  }
});
```

## API Endpoints

### POST /api/v1/subdomain/register
Register a new cryptographic subdomain.

**Request:**
```json
{
  "subdomain": "a1b2c3d4e5f67890123456789abcdef01234567",
  "publicKey": "-----BEGIN PUBLIC KEY-----...",
  "fingerprint": "sha256:abc123...",
  "userId": "user-123",
  "allowedAgents": ["agent-1", "agent-2"]
}
```

**Response:**
```json
{
  "success": true,
  "data": {
    "registrationId": "a1b2c3d4e5f67890123456789abcdef01234567",
    "subdomain": "a1b2c3d4e5f67890123456789abcdef01234567.aglit.ai",
    "status": "registered"
  }
}
```

### POST /api/v1/subdomain/challenge
Create a verification challenge.

**Request:**
```json
{
  "subdomainHash": "a1b2c3d4e5f67890123456789abcdef01234567"
}
```

**Response:**
```json
{
  "success": true,
  "nonce": "challenge-nonce-123",
  "challengeData": "data-to-sign",
  "expiresAt": "2024-09-18T18:00:00Z"
}
```

### POST /api/v1/subdomain/verify
Verify a cryptographic signature.

**Request:**
```json
{
  "nonce": "challenge-nonce-123",
  "signature": "hex-encoded-signature",
  "userId": "user-123"
}
```

**Response:**
```json
{
  "verified": true,
  "subdomainHash": "a1b2c3d4e5f67890123456789abcdef01234567",
  "verifiedAt": "2024-09-18T17:30:00Z"
}
```

### GET /api/v1/subdomain/status/:hash
Get subdomain status.

**Response:**
```json
{
  "exists": true,
  "status": "active",
  "registeredAt": "2024-09-18T16:00:00Z",
  "lastVerified": "2024-09-18T17:30:00Z",
  "accessCount": 5
}
```

### POST /api/v1/subdomain/revoke
Revoke a subdomain.

**Request:**
```json
{
  "subdomainHash": "a1b2c3d4e5f67890123456789abcdef01234567",
  "userId": "user-123"
}
```

## Storage Backends

### Memory Storage (Development)
```typescript
import { MemoryStorage } from '@aglit-ai/subdomain-verifier';
const storage = new MemoryStorage();
```

### Cloudflare KV (Production)
```typescript
import { createCloudflareKVStorage } from '@aglit-ai/subdomain-verifier';
const storage = createCloudflareKVStorage(env, 'SUBDOMAIN_REGISTRY');
```

### Custom Storage
```typescript
import { StorageInterface } from '@aglit-ai/subdomain-verifier';

class MyStorage implements StorageInterface {
  async get<T>(key: string): Promise<T | null> { /* ... */ }
  async put<T>(key: string, value: T, ttl?: number): Promise<void> { /* ... */ }
  async delete(key: string): Promise<void> { /* ... */ }
  async health(): Promise<boolean> { /* ... */ }
}
```

## Configuration

### Environment Variables

- `DEBUG`: Enable debug logging
- `CHALLENGE_EXPIRY_MINUTES`: Challenge expiration time (default: 5)
- `RATE_LIMIT_WINDOW_MINUTES`: Rate limiting window (default: 15)
- `MAX_REQUESTS_PER_WINDOW`: Max requests per window (default: 100)

### TypeScript Configuration

```typescript
interface VerificationServiceConfig {
  challengeExpiryMinutes?: number;
  rateLimitWindowMinutes?: number;
  maxRequestsPerWindow?: number;
  debug?: boolean;
}
```

## Security Features

- **RSA-4096 Encryption**: Strong cryptographic verification
- **Challenge-Response**: Prevents replay attacks
- **Time-Limited Challenges**: Automatic expiration
- **Rate Limiting**: Protection against abuse
- **Audit Logging**: Comprehensive security events
- **Domain Validation**: Ensures subdomain ownership

## Enterprise Deployment

### Docker
```dockerfile
FROM node:18-alpine
COPY . /app
WORKDIR /app
RUN npm install && npm run build
EXPOSE 3000
CMD ["node", "dist/platforms/express-server/index.js"]
```

### Kubernetes
```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: subdomain-verifier
spec:
  replicas: 3
  selector:
    matchLabels:
      app: subdomain-verifier
  template:
    metadata:
      labels:
        app: subdomain-verifier
    spec:
      containers:
      - name: app
        image: subdomain-verifier:latest
        ports:
        - containerPort: 3000
        env:
        - name: DEBUG
          value: "false"
```

## Testing

```bash
# Run tests
npm test

# Run with coverage
npm run test:coverage

# Integration tests
npm run test:integration
```

## License

Not licensed for use, copying or distribution.