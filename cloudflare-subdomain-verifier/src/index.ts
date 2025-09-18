/**
 * Cloudflare Workers RSA Subdomain Verification Service
 * Provides public API for cryptographic subdomain verification
 */

export interface Env {
  SUBDOMAIN_KV: KVNamespace;
  RATE_LIMIT_KV: KVNamespace;
  ADMIN_API_KEY?: string;
}

interface SubdomainRegistration {
  subdomainHash: string;
  publicKey: string;
  publicKeyFingerprint: string;
  userId: string;
  allowedAgents: string[];
  registeredAt: string;
  lastVerified?: string;
  accessCount: number;
  status: 'active' | 'suspended' | 'revoked';
  verificationMethod: 'rsa-sha256';
}

interface VerificationChallenge {
  nonce: string;
  subdomainHash: string;
  challengeData: string;
  expiresAt: string;
  algorithm: 'RSA-SHA256';
}

interface APIResponse {
  success: boolean;
  data?: any;
  error?: string;
  timestamp: string;
  version: string;
}

const API_VERSION = '1.0.0';
const SIGNATURE_ALGORITHM = 'RSA-SHA256';
const CHALLENGE_EXPIRY_MINUTES = 5;
const RATE_LIMIT_WINDOW_MINUTES = 15;
const RATE_LIMIT_MAX_REQUESTS = 100;

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    try {
      const url = new URL(request.url);
      const clientIP = request.headers.get('CF-Connecting-IP') || 'unknown';

      // CORS headers for all responses
      const corsHeaders = {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-API-Key',
        'Access-Control-Max-Age': '86400'
      };

      // Handle preflight requests
      if (request.method === 'OPTIONS') {
        return new Response(null, { status: 200, headers: corsHeaders });
      }

      // Rate limiting check
      const rateLimitResult = await checkRateLimit(env.RATE_LIMIT_KV, clientIP);
      if (!rateLimitResult.allowed) {
        return createErrorResponse('Rate limit exceeded', 429, corsHeaders);
      }

      // API route handling
      if (url.pathname.startsWith('/api/v1/subdomain/')) {
        return await handleSubdomainAPI(request, env, corsHeaders);
      }

      // User subdomain routing (*.mcp.aglit.ai)
      if (url.hostname.endsWith('.mcp.aglit.ai') && url.hostname !== 'mcp.aglit.ai') {
        return await handleUserSubdomainRouting(request, env, corsHeaders);
      }

      // Health check endpoint
      if (url.pathname === '/health') {
        return createSuccessResponse({
          status: 'healthy',
          version: API_VERSION,
          timestamp: new Date().toISOString()
        }, corsHeaders);
      }

      // Documentation endpoint
      if (url.pathname === '/' || url.pathname === '/docs') {
        return new Response(generateAPIDocumentation(), {
          headers: {
            ...corsHeaders,
            'Content-Type': 'text/html'
          }
        });
      }

      return createErrorResponse('Not Found', 404, corsHeaders);

    } catch (error) {
      console.error('Worker error:', error);
      return createErrorResponse('Internal Server Error', 500, {
        'Access-Control-Allow-Origin': '*'
      });
    }
  }
};

/**
 * Handle subdomain API requests
 */
async function handleSubdomainAPI(
  request: Request,
  env: Env,
  corsHeaders: Record<string, string>
): Promise<Response> {
  const url = new URL(request.url);
  const pathParts = url.pathname.split('/');
  const action = pathParts[4]; // /api/v1/subdomain/{action}

  try {
    switch (action) {
      case 'register':
        if (request.method !== 'POST') {
          return createErrorResponse('Method not allowed', 405, corsHeaders);
        }
        return await handleRegister(request, env, corsHeaders);

      case 'challenge':
        if (request.method !== 'POST') {
          return createErrorResponse('Method not allowed', 405, corsHeaders);
        }
        return await handleChallenge(request, env, corsHeaders);

      case 'verify':
        if (request.method !== 'POST') {
          return createErrorResponse('Method not allowed', 405, corsHeaders);
        }
        return await handleVerify(request, env, corsHeaders);

      case 'status':
        if (request.method !== 'GET' && request.method !== 'POST') {
          return createErrorResponse('Method not allowed', 405, corsHeaders);
        }
        return await handleStatus(request, env, corsHeaders);

      case 'revoke':
        if (request.method !== 'POST') {
          return createErrorResponse('Method not allowed', 405, corsHeaders);
        }
        return await handleRevoke(request, env, corsHeaders);

      default:
        return createErrorResponse('Invalid API endpoint', 404, corsHeaders);
    }
  } catch (error) {
    console.error('API handler error:', error);
    return createErrorResponse('Internal API error', 500, corsHeaders);
  }
}

/**
 * Handle subdomain registration
 */
async function handleRegister(
  request: Request,
  env: Env,
  corsHeaders: Record<string, string>
): Promise<Response> {
  try {
    const body = await request.json() as {
      subdomain: string;
      publicKey: string;
      fingerprint: string;
      userId: string;
      allowedAgents?: string[];
    };

    // Validate required fields
    if (!body.subdomain || !body.publicKey || !body.fingerprint || !body.userId) {
      return createErrorResponse('Missing required fields', 400, corsHeaders);
    }

    // Validate subdomain format (16 hex characters)
    if (!/^[a-f0-9]{16}$/.test(body.subdomain)) {
      return createErrorResponse('Invalid subdomain format', 400, corsHeaders);
    }

    // Check if subdomain already exists
    const existing = await env.SUBDOMAIN_KV.get(`subdomain:${body.subdomain}`);
    if (existing) {
      const existingData = JSON.parse(existing) as SubdomainRegistration;
      if (existingData.status === 'active') {
        return createErrorResponse('Subdomain already registered', 409, corsHeaders);
      }
    }

    // Validate public key format
    if (!body.publicKey.includes('-----BEGIN PUBLIC KEY-----')) {
      return createErrorResponse('Invalid public key format', 400, corsHeaders);
    }

    // Verify subdomain hash matches public key
    const expectedHash = await generateSubdomainHash(body.publicKey);
    if (expectedHash !== body.subdomain) {
      return createErrorResponse('Subdomain hash does not match public key', 400, corsHeaders);
    }

    // Create registration record
    const registration: SubdomainRegistration = {
      subdomainHash: body.subdomain,
      publicKey: body.publicKey,
      publicKeyFingerprint: body.fingerprint,
      userId: body.userId,
      allowedAgents: body.allowedAgents || [],
      registeredAt: new Date().toISOString(),
      accessCount: 0,
      status: 'active',
      verificationMethod: 'rsa-sha256'
    };

    // Store in KV
    await env.SUBDOMAIN_KV.put(
      `subdomain:${body.subdomain}`,
      JSON.stringify(registration),
      { expirationTtl: 365 * 24 * 60 * 60 } // 1 year
    );

    // Store reverse lookup (fingerprint -> subdomain)
    await env.SUBDOMAIN_KV.put(
      `fingerprint:${body.fingerprint}`,
      body.subdomain,
      { expirationTtl: 365 * 24 * 60 * 60 }
    );

    console.log(`✅ Registered subdomain: ${body.subdomain}.mcp.aglit.ai for user: ${body.userId}`);

    return createSuccessResponse({
      registrationId: body.subdomain,
      subdomain: `${body.subdomain}.mcp.aglit.ai`,
      status: 'registered',
      allowedAgents: registration.allowedAgents
    }, corsHeaders);

  } catch (error) {
    console.error('Registration error:', error);
    return createErrorResponse('Registration failed', 500, corsHeaders);
  }
}

/**
 * Handle verification challenge generation
 */
async function handleChallenge(
  request: Request,
  env: Env,
  corsHeaders: Record<string, string>
): Promise<Response> {
  try {
    const body = await request.json() as {
      subdomain: string;
    };

    if (!body.subdomain) {
      return createErrorResponse('Subdomain required', 400, corsHeaders);
    }

    // Get subdomain registration
    const registrationData = await env.SUBDOMAIN_KV.get(`subdomain:${body.subdomain}`);
    if (!registrationData) {
      return createErrorResponse('Subdomain not found', 404, corsHeaders);
    }

    const registration = JSON.parse(registrationData) as SubdomainRegistration;
    if (registration.status !== 'active') {
      return createErrorResponse('Subdomain not active', 403, corsHeaders);
    }

    // Generate cryptographically secure challenge
    const nonce = generateSecureNonce();
    const challengeData = `subdomain=${body.subdomain}&nonce=${nonce}&timestamp=${Date.now()}`;

    const challenge: VerificationChallenge = {
      nonce,
      subdomainHash: body.subdomain,
      challengeData,
      expiresAt: new Date(Date.now() + CHALLENGE_EXPIRY_MINUTES * 60 * 1000).toISOString(),
      algorithm: SIGNATURE_ALGORITHM
    };

    // Store challenge temporarily
    await env.SUBDOMAIN_KV.put(
      `challenge:${nonce}`,
      JSON.stringify(challenge),
      { expirationTtl: CHALLENGE_EXPIRY_MINUTES * 60 }
    );

    console.log(`🔐 Generated challenge for subdomain: ${body.subdomain}`);

    return createSuccessResponse({
      nonce,
      challengeData,
      algorithm: SIGNATURE_ALGORITHM,
      expiresAt: challenge.expiresAt
    }, corsHeaders);

  } catch (error) {
    console.error('Challenge generation error:', error);
    return createErrorResponse('Challenge generation failed', 500, corsHeaders);
  }
}

/**
 * Handle signature verification
 */
async function handleVerify(
  request: Request,
  env: Env,
  corsHeaders: Record<string, string>
): Promise<Response> {
  try {
    const body = await request.json() as {
      nonce: string;
      signature: string;
    };

    if (!body.nonce || !body.signature) {
      return createErrorResponse('Nonce and signature required', 400, corsHeaders);
    }

    // Get challenge
    const challengeData = await env.SUBDOMAIN_KV.get(`challenge:${body.nonce}`);
    if (!challengeData) {
      return createErrorResponse('Challenge not found or expired', 404, corsHeaders);
    }

    const challenge = JSON.parse(challengeData) as VerificationChallenge;

    // Check expiration
    if (new Date() > new Date(challenge.expiresAt)) {
      await env.SUBDOMAIN_KV.delete(`challenge:${body.nonce}`);
      return createErrorResponse('Challenge expired', 410, corsHeaders);
    }

    // Get subdomain registration
    const registrationData = await env.SUBDOMAIN_KV.get(`subdomain:${challenge.subdomainHash}`);
    if (!registrationData) {
      return createErrorResponse('Subdomain registration not found', 404, corsHeaders);
    }

    const registration = JSON.parse(registrationData) as SubdomainRegistration;

    // Verify signature using Web Crypto API
    const isValid = await verifyRSASignature(
      challenge.challengeData,
      body.signature,
      registration.publicKey
    );

    if (isValid) {
      // Update registration stats
      registration.lastVerified = new Date().toISOString();
      registration.accessCount += 1;

      await env.SUBDOMAIN_KV.put(
        `subdomain:${challenge.subdomainHash}`,
        JSON.stringify(registration)
      );

      // Clean up challenge
      await env.SUBDOMAIN_KV.delete(`challenge:${body.nonce}`);

      console.log(`✅ Signature verified for subdomain: ${challenge.subdomainHash}.mcp.aglit.ai`);

      return createSuccessResponse({
        verified: true,
        subdomain: `${challenge.subdomainHash}.mcp.aglit.ai`,
        userId: registration.userId,
        allowedAgents: registration.allowedAgents,
        verifiedAt: registration.lastVerified
      }, corsHeaders);

    } else {
      console.log(`❌ Signature verification failed for subdomain: ${challenge.subdomainHash}.mcp.aglit.ai`);

      return createSuccessResponse({
        verified: false,
        error: 'Invalid signature'
      }, corsHeaders);
    }

  } catch (error) {
    console.error('Verification error:', error);
    return createErrorResponse('Verification failed', 500, corsHeaders);
  }
}

/**
 * Handle status check
 */
async function handleStatus(
  request: Request,
  env: Env,
  corsHeaders: Record<string, string>
): Promise<Response> {
  try {
    let subdomain: string;

    if (request.method === 'GET') {
      const url = new URL(request.url);
      subdomain = url.searchParams.get('subdomain') || '';
    } else {
      const body = await request.json() as { subdomain: string };
      subdomain = body.subdomain;
    }

    if (!subdomain) {
      return createErrorResponse('Subdomain required', 400, corsHeaders);
    }

    const registrationData = await env.SUBDOMAIN_KV.get(`subdomain:${subdomain}`);
    if (!registrationData) {
      return createErrorResponse('Subdomain not found', 404, corsHeaders);
    }

    const registration = JSON.parse(registrationData) as SubdomainRegistration;

    return createSuccessResponse({
      subdomain: `${subdomain}.mcp.aglit.ai`,
      status: registration.status,
      registeredAt: registration.registeredAt,
      lastVerified: registration.lastVerified,
      accessCount: registration.accessCount,
      allowedAgents: registration.allowedAgents.length,
      verificationMethod: registration.verificationMethod
    }, corsHeaders);

  } catch (error) {
    console.error('Status check error:', error);
    return createErrorResponse('Status check failed', 500, corsHeaders);
  }
}

/**
 * Handle subdomain revocation
 */
async function handleRevoke(
  request: Request,
  env: Env,
  corsHeaders: Record<string, string>
): Promise<Response> {
  try {
    const body = await request.json() as {
      subdomain: string;
      reason: string;
      apiKey?: string;
    };

    if (!body.subdomain || !body.reason) {
      return createErrorResponse('Subdomain and reason required', 400, corsHeaders);
    }

    // Check admin API key for revocations
    if (env.ADMIN_API_KEY && body.apiKey !== env.ADMIN_API_KEY) {
      return createErrorResponse('Invalid admin API key', 403, corsHeaders);
    }

    const registrationData = await env.SUBDOMAIN_KV.get(`subdomain:${body.subdomain}`);
    if (!registrationData) {
      return createErrorResponse('Subdomain not found', 404, corsHeaders);
    }

    const registration = JSON.parse(registrationData) as SubdomainRegistration;
    registration.status = 'revoked';

    await env.SUBDOMAIN_KV.put(
      `subdomain:${body.subdomain}`,
      JSON.stringify(registration)
    );

    console.log(`🚨 Revoked subdomain: ${body.subdomain}.mcp.aglit.ai - Reason: ${body.reason}`);

    return createSuccessResponse({
      subdomain: `${body.subdomain}.mcp.aglit.ai`,
      status: 'revoked',
      reason: body.reason,
      revokedAt: new Date().toISOString()
    }, corsHeaders);

  } catch (error) {
    console.error('Revocation error:', error);
    return createErrorResponse('Revocation failed', 500, corsHeaders);
  }
}

/**
 * Generate subdomain hash from public key
 */
async function generateSubdomainHash(publicKey: string): Promise<string> {
  const keyData = publicKey
    .replace(/-----BEGIN PUBLIC KEY-----/g, '')
    .replace(/-----END PUBLIC KEY-----/g, '')
    .replace(/\s+/g, '');

  const encoder = new TextEncoder();
  const data = encoder.encode(keyData);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = new Uint8Array(hashBuffer);
  const hashHex = Array.from(hashArray)
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');

  return hashHex.substring(0, 40); // 160-bit collision resistance
}

/**
 * Verify RSA signature using Web Crypto API
 */
async function verifyRSASignature(
  data: string,
  signature: string,
  publicKeyPem: string
): Promise<boolean> {
  try {
    // Convert PEM to binary
    const publicKeyBinary = pemToBinary(publicKeyPem);

    // Import public key
    const publicKey = await crypto.subtle.importKey(
      'spki',
      publicKeyBinary,
      {
        name: 'RSA-PSS',
        hash: 'SHA-256'
      },
      false,
      ['verify']
    );

    // Convert signature from hex to binary
    const signatureBytes = hexToBytes(signature);

    // Verify signature
    const encoder = new TextEncoder();
    const dataBytes = encoder.encode(data);

    return await crypto.subtle.verify(
      {
        name: 'RSA-PSS',
        saltLength: 32 // SHA-256 digest length
      },
      publicKey,
      signatureBytes,
      dataBytes
    );

  } catch (error) {
    console.error('Signature verification error:', error);
    return false;
  }
}

/**
 * Convert PEM to binary
 */
function pemToBinary(pem: string): ArrayBuffer {
  const pemContents = pem
    .replace(/-----BEGIN PUBLIC KEY-----/g, '')
    .replace(/-----END PUBLIC KEY-----/g, '')
    .replace(/\s+/g, '');

  const binary = atob(pemContents);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

/**
 * Convert hex string to bytes
 */
function hexToBytes(hex: string): ArrayBuffer {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    bytes[i / 2] = parseInt(hex.substr(i, 2), 16);
  }
  return bytes.buffer;
}

/**
 * Generate cryptographically secure nonce
 */
function generateSecureNonce(): string {
  const array = new Uint8Array(32);
  crypto.getRandomValues(array);
  return Array.from(array)
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Rate limiting check
 */
async function checkRateLimit(
  rateLimitKV: KVNamespace,
  clientIP: string
): Promise<{ allowed: boolean; remaining?: number }> {
  try {
    const key = `rate_limit:${clientIP}`;
    const now = Date.now();
    const windowStart = now - (RATE_LIMIT_WINDOW_MINUTES * 60 * 1000);

    // Get current count
    const currentData = await rateLimitKV.get(key);
    let requestCount = 0;

    if (currentData) {
      const data = JSON.parse(currentData);
      if (data.windowStart > windowStart) {
        requestCount = data.count;
      }
    }

    if (requestCount >= RATE_LIMIT_MAX_REQUESTS) {
      return { allowed: false };
    }

    // Update count
    await rateLimitKV.put(key, JSON.stringify({
      count: requestCount + 1,
      windowStart: currentData ? JSON.parse(currentData).windowStart : now
    }), {
      expirationTtl: RATE_LIMIT_WINDOW_MINUTES * 60
    });

    return {
      allowed: true,
      remaining: RATE_LIMIT_MAX_REQUESTS - requestCount - 1
    };

  } catch (error) {
    console.error('Rate limit check error:', error);
    return { allowed: true }; // Fail open
  }
}

/**
 * Create success response
 */
function createSuccessResponse(data: any, corsHeaders: Record<string, string>): Response {
  const response: APIResponse = {
    success: true,
    data,
    timestamp: new Date().toISOString(),
    version: API_VERSION
  };

  return new Response(JSON.stringify(response), {
    status: 200,
    headers: {
      ...corsHeaders,
      'Content-Type': 'application/json'
    }
  });
}

/**
 * Create error response
 */
function createErrorResponse(
  error: string,
  status: number,
  corsHeaders: Record<string, string>
): Response {
  const response: APIResponse = {
    success: false,
    error,
    timestamp: new Date().toISOString(),
    version: API_VERSION
  };

  return new Response(JSON.stringify(response), {
    status,
    headers: {
      ...corsHeaders,
      'Content-Type': 'application/json'
    }
  });
}

/**
 * Generate API documentation
 */
/**
 * Handle user subdomain routing (*.mcp.aglit.ai)
 * Routes user subdomains to their localhost via tunnel information
 */
async function handleUserSubdomainRouting(
  request: Request,
  env: Env,
  corsHeaders: any
): Promise<Response> {
  try {
    const url = new URL(request.url);

    // Extract subdomain hash from hostname (e.g., abc123...def.mcp.aglit.ai)
    const hostname = url.hostname;
    const subdomainHash = hostname.replace('.mcp.aglit.ai', '');

    console.log(`🔗 [USER-ROUTING] Routing request for subdomain: ${subdomainHash}`);

    // Look up subdomain registration
    const registration = await env.SUBDOMAIN_KV.get(`subdomain:${subdomainHash}`);
    if (!registration) {
      console.log(`❌ [USER-ROUTING] Subdomain not registered: ${subdomainHash}`);
      return createErrorResponse('Subdomain not found', 404, corsHeaders);
    }

    const subdomainData: SubdomainRegistration = JSON.parse(registration);

    // Check if subdomain is active
    if (subdomainData.status !== 'active') {
      console.log(`❌ [USER-ROUTING] Subdomain not active: ${subdomainHash}, status: ${subdomainData.status}`);
      return createErrorResponse('Subdomain not active', 403, corsHeaders);
    }

    // Look up tunnel information
    const tunnelKey = `tunnel:${subdomainHash}`;
    const tunnelInfo = await env.SUBDOMAIN_KV.get(tunnelKey);

    if (!tunnelInfo) {
      console.log(`❌ [USER-ROUTING] No tunnel configured for subdomain: ${subdomainHash}`);
      return createErrorResponse('Tunnel not configured', 503, corsHeaders);
    }

    const tunnel = JSON.parse(tunnelInfo);
    const targetUrl = `http://localhost:${tunnel.targetPort}${url.pathname}${url.search}`;

    console.log(`🚀 [USER-ROUTING] Proxying to: ${targetUrl}`);

    // Proxy the request to the user's localhost
    try {
      const proxyRequest = new Request(targetUrl, {
        method: request.method,
        headers: request.headers,
        body: request.body
      });

      const response = await fetch(proxyRequest);

      // Update access count
      subdomainData.accessCount = (subdomainData.accessCount || 0) + 1;
      subdomainData.lastVerified = new Date().toISOString();
      await env.SUBDOMAIN_KV.put(`subdomain:${subdomainHash}`, JSON.stringify(subdomainData));

      console.log(`✅ [USER-ROUTING] Successfully proxied request for ${subdomainHash}`);
      return response;

    } catch (proxyError) {
      console.log(`❌ [USER-ROUTING] Proxy error for ${subdomainHash}:`, proxyError);
      return createErrorResponse('Service unavailable', 503, corsHeaders);
    }

  } catch (error) {
    console.error('❌ [USER-ROUTING] Routing error:', error);
    return createErrorResponse('Internal routing error', 500, corsHeaders);
  }
}

function generateAPIDocumentation(): string {
  return `<!DOCTYPE html>
<html>
<head>
    <title>RSA Subdomain Verification API</title>
    <meta charset="utf-8">
    <style>
        body { font-family: monospace; padding: 20px; background: #1a1a1a; color: #00ff00; }
        .endpoint { margin: 20px 0; padding: 15px; border: 1px solid #333; }
        .method { color: #ffaa00; font-weight: bold; }
        .path { color: #00aaff; }
        .description { color: #cccccc; margin: 10px 0; }
        pre { background: #2a2a2a; padding: 10px; overflow-x: auto; }
    </style>
</head>
<body>
    <h1>🔐 RSA Subdomain Verification API</h1>
    <p>Cryptographic verification service for enterprise desktop app subdomains</p>
    <p>Version: ${API_VERSION}</p>

    <div class="endpoint">
        <div><span class="method">POST</span> <span class="path">/api/v1/subdomain/register</span></div>
        <div class="description">Register a new subdomain with RSA public key</div>
        <pre>{
  "subdomain": "a1b2c3d4e5f6789a",
  "publicKey": "-----BEGIN PUBLIC KEY-----...",
  "fingerprint": "abc123...",
  "userId": "user-id",
  "allowedAgents": ["agent1", "agent2"]
}</pre>
    </div>

    <div class="endpoint">
        <div><span class="method">POST</span> <span class="path">/api/v1/subdomain/challenge</span></div>
        <div class="description">Get verification challenge for subdomain</div>
        <pre>{
  "subdomain": "a1b2c3d4e5f6789a"
}</pre>
    </div>

    <div class="endpoint">
        <div><span class="method">POST</span> <span class="path">/api/v1/subdomain/verify</span></div>
        <div class="description">Verify RSA signature for challenge</div>
        <pre>{
  "nonce": "challenge-nonce",
  "signature": "hex-encoded-signature"
}</pre>
    </div>

    <div class="endpoint">
        <div><span class="method">GET/POST</span> <span class="path">/api/v1/subdomain/status</span></div>
        <div class="description">Check subdomain registration status</div>
        <pre>GET: ?subdomain=a1b2c3d4e5f6789a
POST: { "subdomain": "a1b2c3d4e5f6789a" }</pre>
    </div>

    <div class="endpoint">
        <div><span class="method">GET</span> <span class="path">/health</span></div>
        <div class="description">Health check endpoint</div>
    </div>

    <p>Rate Limit: ${RATE_LIMIT_MAX_REQUESTS} requests per ${RATE_LIMIT_WINDOW_MINUTES} minutes</p>
    <p>Challenge Expiry: ${CHALLENGE_EXPIRY_MINUTES} minutes</p>
    <p>Signature Algorithm: ${SIGNATURE_ALGORITHM} with PSS padding</p>
</body>
</html>`;
}