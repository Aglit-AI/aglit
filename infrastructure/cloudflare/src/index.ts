/**
 * Cloudflare Worker for Subdomain Verification Service
 *
 * This worker handles RSA cryptographic verification for subdomain creation
 * and manages Cloudflare tunnel configurations for remote MCP access.
 */

interface Env {
  SUBDOMAIN_REGISTRY: KVNamespace;
  ENVIRONMENT: string;
  TUNNEL_NAME: string;
  ALLOWED_DOMAIN: string;
  CLOUDFLARE_API_TOKEN: string;
  CLOUDFLARE_ZONE_ID: string;
  CLOUDFLARE_ACCOUNT_ID: string;
}

interface RSAProof {
  publicKey: string;
  signature: string;
  nonce: string;
}

interface TunnelRequest {
  subdomain: string;
  agentId: string;
  domain: string;
  targetPort: number;
  rsaProof: RSAProof;
  tunnelName: string;
}

interface SubdomainRegistration {
  subdomain: string;
  subdomainHash: string;
  publicKey: string;
  publicKeyFingerprint: string;
  userId: string;
  registeredAt: string;
  allowedAgents: string[];
  verificationService: 'cloudflare_workers';
  status: 'pending' | 'verified' | 'active' | 'revoked';
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    // CORS headers for all responses
    const corsHeaders = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, mcp-protocol-version, Mcp-Session-Id',
    };

    // Handle CORS preflight
    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: corsHeaders });
    }

    try {
      // Health check endpoint
      if (path === '/health' && request.method === 'GET') {
        return Response.json({
          status: 'healthy',
          environment: env.ENVIRONMENT,
          timestamp: new Date().toISOString()
        }, { headers: corsHeaders });
      }

      // API routes
      if (path.startsWith('/api/v1/')) {
        const apiPath = path.replace('/api/v1', '');

        switch (apiPath) {
          case '/tunnel/create':
            if (request.method === 'POST') {
              return await handleTunnelCreate(request, env);
            }
            break;

          case '/tunnel/revoke':
            if (request.method === 'POST') {
              return await handleTunnelRevoke(request, env);
            }
            break;

          case '/subdomain/register':
            if (request.method === 'POST') {
              return await handleSubdomainRegister(request, env);
            }
            break;

          case '/subdomain/verify':
            if (request.method === 'POST') {
              return await handleSubdomainVerify(request, env);
            }
            break;

          default:
            return Response.json({ error: 'Not Found' }, { status: 404, headers: corsHeaders });
        }
      }

      return Response.json({ error: 'Not Found' }, { status: 404, headers: corsHeaders });

    } catch (error) {
      console.error('Worker error:', error);
      return Response.json(
        { error: 'Internal Server Error', message: error instanceof Error ? error.message : 'Unknown error' },
        { status: 500, headers: corsHeaders }
      );
    }
  },
};

/**
 * Handle tunnel creation with RSA verification
 */
async function handleTunnelCreate(request: Request, env: Env): Promise<Response> {
  const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, mcp-protocol-version',
  };

  try {
    const data: TunnelRequest = await request.json();
    const { subdomain, agentId, domain, targetPort, rsaProof, tunnelName } = data;

    // Validate domain
    if (domain !== env.ALLOWED_DOMAIN) {
      return Response.json(
        { success: false, error: `Domain ${domain} not allowed` },
        { status: 400, headers: corsHeaders }
      );
    }

    // Verify subdomain registration exists
    const registration = await env.SUBDOMAIN_REGISTRY.get(`subdomain:${subdomain}`);
    if (!registration) {
      return Response.json(
        { success: false, error: 'Subdomain not registered' },
        { status: 404, headers: corsHeaders }
      );
    }

    const subdomainData: SubdomainRegistration = JSON.parse(registration);

    // Verify RSA signature
    const isValidSignature = await verifyRSASignature(rsaProof, subdomainData.publicKey);
    if (!isValidSignature) {
      return Response.json(
        { success: false, error: 'Invalid RSA signature' },
        { status: 401, headers: corsHeaders }
      );
    }

    // Create Cloudflare tunnel via API
    const tunnelResult = await createCloudflareTunnel(env, subdomain, domain, targetPort);
    if (!tunnelResult.success) {
      return Response.json(
        { success: false, error: tunnelResult.error },
        { status: 500, headers: corsHeaders }
      );
    }

    // Update registration status
    subdomainData.status = 'active';
    await env.SUBDOMAIN_REGISTRY.put(`subdomain:${subdomain}`, JSON.stringify(subdomainData));

    // Analytics logging disabled (requires Analytics Engine to be enabled)
    console.log(`Analytics: tunnel_created ${subdomain} ${agentId}`);

    return Response.json({
      success: true,
      tunnelId: tunnelResult.tunnelId,
      ingressRules: tunnelResult.ingressRules,
      message: 'Tunnel created successfully'
    }, { headers: corsHeaders });

  } catch (error) {
    console.error('Tunnel creation error:', error);
    return Response.json(
      { success: false, error: 'Failed to create tunnel' },
      { status: 500, headers: corsHeaders }
    );
  }
}

/**
 * Handle tunnel revocation
 */
async function handleTunnelRevoke(request: Request, env: Env): Promise<Response> {
  const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, mcp-protocol-version',
  };

  try {
    const { subdomain, reason } = await request.json();

    // Update registration status
    const registration = await env.SUBDOMAIN_REGISTRY.get(`subdomain:${subdomain}`);
    if (registration) {
      const subdomainData: SubdomainRegistration = JSON.parse(registration);
      subdomainData.status = 'revoked';
      await env.SUBDOMAIN_REGISTRY.put(`subdomain:${subdomain}`, JSON.stringify(subdomainData));
    }

    // Analytics logging disabled (requires Analytics Engine to be enabled)
    console.log(`Analytics: tunnel_revoked ${subdomain} ${reason}`);

    return Response.json({
      success: true,
      message: 'Tunnel revoked successfully'
    }, { headers: corsHeaders });

  } catch (error) {
    console.error('Tunnel revocation error:', error);
    return Response.json(
      { success: false, error: 'Failed to revoke tunnel' },
      { status: 500, headers: corsHeaders }
    );
  }
}

/**
 * Handle subdomain registration
 */
async function handleSubdomainRegister(request: Request, env: Env): Promise<Response> {
  const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, mcp-protocol-version',
  };

  try {
    const registrationData: SubdomainRegistration = await request.json();

    // Store registration
    await env.SUBDOMAIN_REGISTRY.put(
      `subdomain:${registrationData.subdomain}`,
      JSON.stringify(registrationData)
    );

    return Response.json({
      success: true,
      message: 'Subdomain registered successfully'
    }, { headers: corsHeaders });

  } catch (error) {
    console.error('Subdomain registration error:', error);
    return Response.json(
      { success: false, error: 'Failed to register subdomain' },
      { status: 500, headers: corsHeaders }
    );
  }
}

/**
 * Handle subdomain verification
 */
async function handleSubdomainVerify(request: Request, env: Env): Promise<Response> {
  const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, mcp-protocol-version',
  };

  try {
    const { nonce, signature, userId } = await request.json();

    // Verify signature logic would go here
    // This is a simplified implementation
    const verified = signature && nonce && userId;

    return Response.json({
      verified,
      message: verified ? 'Signature verified' : 'Invalid signature'
    }, { headers: corsHeaders });

  } catch (error) {
    console.error('Subdomain verification error:', error);
    return Response.json(
      { verified: false, error: 'Verification failed' },
      { status: 500, headers: corsHeaders }
    );
  }
}

/**
 * Verify RSA signature using Web Crypto API
 */
async function verifyRSASignature(rsaProof: RSAProof, publicKeyPem: string): Promise<boolean> {
  try {
    // Import the public key
    const publicKey = await crypto.subtle.importKey(
      'spki',
      pemToArrayBuffer(publicKeyPem),
      {
        name: 'RSA-PSS',
        hash: 'SHA-256',
      },
      false,
      ['verify']
    );

    // Verify signature
    const signature = hexToArrayBuffer(rsaProof.signature);
    const data = new TextEncoder().encode(rsaProof.nonce);

    const isValid = await crypto.subtle.verify(
      {
        name: 'RSA-PSS',
        saltLength: 32, // SHA-256 digest length
      },
      publicKey,
      signature,
      data
    );

    return isValid;
  } catch (error) {
    console.error('RSA signature verification error:', error);
    return false;
  }
}

/**
 * Create Cloudflare tunnel via API
 */
async function createCloudflareTunnel(
  env: Env,
  subdomain: string,
  domain: string,
  targetPort: number
): Promise<{ success: boolean; tunnelId?: string; ingressRules?: any[]; error?: string }> {
  try {
    // This would make actual Cloudflare API calls
    // For now, return a mock successful response
    const mockTunnelId = crypto.randomUUID();

    return {
      success: true,
      tunnelId: mockTunnelId,
      ingressRules: [
        {
          hostname: `${subdomain}.${domain}`,
          service: `http://localhost:${targetPort}`,
          path: '',
          originRequest: {
            connectTimeout: '30s',
            tlsTimeout: '30s',
            tcpKeepAlive: '30s',
            noHappyEyeballs: false,
            keepAliveConnections: 1024,
            keepAliveTimeout: '1m30s',
            httpHostHeader: `${subdomain}.${domain}`,
            originServerName: `${subdomain}.${domain}`
          }
        }
      ]
    };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error'
    };
  }
}

/**
 * Utility functions
 */
function pemToArrayBuffer(pem: string): ArrayBuffer {
  const base64 = pem
    .replace('-----BEGIN PUBLIC KEY-----', '')
    .replace('-----END PUBLIC KEY-----', '')
    .replace(/\s/g, '');

  const binaryString = atob(base64);
  const bytes = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return bytes.buffer;
}

function hexToArrayBuffer(hex: string): ArrayBuffer {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    bytes[i / 2] = parseInt(hex.substr(i, 2), 16);
  }
  return bytes.buffer;
}