/**
 * Public API - Cloudflare Worker for Subdomain Management Service
 *
 * This worker handles RSA cryptographic verification for subdomain creation.
 * Uses the comprehensive SubdomainManagementService with Hono for clean routing.
 */

import {
  DeviceTunnelTokenApiResponse,
  SubdomainRegistration,
  SubdomainRegistrationRequest,
  SubdomainUnregistrationRequest,
} from '@aglit-ai/types';
import { Context, Hono } from 'hono';
import { CloudflareKVStorage } from '../core/cloudflare-kv-storage';
import { SubdomainManagementService } from '../core/services/subdomain-management-service';
import { enrolledComputerIdentity } from './computer-identity';
import { buildDeterministicDeviceApiOrigin } from './remote-access/device-registry';
import { randomBytes, verify } from 'node:crypto';
import { allowedTailscaleRoute, fetchDeviceRequest, tailscaleRouteKey, type PrivateDeviceTransportEnv } from './remote-access/private-device-transport';

// Import Cloudflare Workers types
import type { KVNamespace } from '@cloudflare/workers-types';

interface Env extends PrivateDeviceTransportEnv {
  SUBDOMAIN_REGISTRY: KVNamespace;
  SCOPED_REMOTE_DEVICES?: KVNamespace;
  ENVIRONMENT: string;
  CLOUDFLARE_ACCOUNT_ID: string;
  DOMAIN_NAME?: string;
  AGLIT_DEVICE_API_ORIGIN?: string;
  DEBUG?: string;
  RATE_LIMIT_WINDOW_MINUTES?: string;
  MAX_REQUESTS_PER_WINDOW?: string;
}

type Variables = {
  managementService: SubdomainManagementService;
  managedDeviceAuth?: { ok: boolean; deviceId: string };
};

type SubdomainManagementHono = Hono<{ Bindings: Env; Variables: Variables }>;

// Create Hono app with type safety
const app: SubdomainManagementHono = new Hono();
export const publicSubdomainManagementApp: SubdomainManagementHono = new Hono();

const createErrorResponse = (error: string, message?: string): DeviceTunnelTokenApiResponse => ({
  success: false,
  error,
  ...(message ? { message } : {}),
});

// Initialize services middleware
const installManagementServiceMiddleware = (target: SubdomainManagementHono): void => {
  target.use('*', async (c, next) => {
    const storage = new CloudflareKVStorage({
      namespace: 'SUBDOMAIN_REGISTRY',
      accountId: c.env.CLOUDFLARE_ACCOUNT_ID,
      // Workers use KV bindings directly; no Cloudflare API token required.
      apiToken: '',
      kv: c.env.SUBDOMAIN_REGISTRY,
    });
    const managementService = new SubdomainManagementService(storage);

    c.set('managementService', managementService);

    await next();
  });
};

installManagementServiceMiddleware(app);
installManagementServiceMiddleware(publicSubdomainManagementApp);

// Routes

const handleSubdomainRegistration = async (c: Context<{ Bindings: Env; Variables: Variables }>) => {
  try {
    const requestData = (await c.req.json()) as SubdomainRegistrationRequest;
    if (requestData.deviceTunnel) return retiredDeviceTunnel(c);
    const result = await c.get('managementService').register(requestData);
    return c.json(result, result.success ? 200 : 400);
  } catch (error) {
    console.error('Register chat subdomain error:', error);
    return c.json(
      {
        error: 'Internal Server Error',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
};

// Every device connects through the shared relay. Older runtimes still ask for a
// per-device tunnel; answer with a clear, permanent refusal instead of creating one.
const retiredDeviceTunnel = (c: Context<{ Bindings: Env; Variables: Variables }>) =>
  c.json(createErrorResponse('device_tunnel_retired',
    'Per-device tunnels are retired. Devices connect through the shared relay.'), 410);

// POST /register-chat - Register a new chat subdomain
app.post('/register-chat', handleSubdomainRegistration);

app.post('/register-device', retiredDeviceTunnel);
publicSubdomainManagementApp.post('/register-device', retiredDeviceTunnel);

// The signed registration selects a device, and a separate challenge proves that
// the proposed listener is backed by that same device key.
publicSubdomainManagementApp.post('/device-health', async c => {
  const auth = c.get('managedDeviceAuth');
  if (!auth?.ok || !auth.deviceId) return c.json({ error: 'authentication_required' }, 401);
  if (new URL(c.req.url).search) return c.json({ error: 'invalid_device_route' }, 400);
  try {
    const body = await c.req.json();
    const origin = body && Object.keys(body).join(',') === 'origin' && typeof body.origin === 'string'
      ? allowedTailscaleRoute(c.env, body.origin) : null;
    if (!origin) return c.json({ error: 'invalid_device_route' }, 400);
    const identity = await enrolledComputerIdentity(c.env, auth.deviceId, { requireEnabled: true });
    if (!identity) return c.json({ error: 'device_not_enabled' }, 403);
    const nonce = randomBytes(32).toString('base64url');
    const response = await fetch(origin + '/remote-access/api/device-route-proof', {
      headers: { 'x-aglit-route-challenge': nonce, 'x-aglit-route-origin': origin }, redirect: 'manual', signal: AbortSignal.timeout(8000),
    });
    await response.body?.cancel();
    const signature = response.headers.get('x-aglit-route-proof');
    if (response.status !== 204 || !signature || signature.length > 2048 ||
        !verify('RSA-SHA256', Buffer.from(JSON.stringify(['aglit-device-route-v1', origin, nonce])), identity.publicKey, Buffer.from(signature, 'base64')))
      return c.json({ error: 'device_route_verification_failed' }, 503);
    await c.env.SUBDOMAIN_REGISTRY.put(tailscaleRouteKey(auth.deviceId), JSON.stringify({
      origin, fingerprint: identity.publicKeyFingerprint,
    }), {expirationTtl: 300});
    return c.json({ success: true });
  } catch {
    return c.json({ error: 'device_route_verification_failed' }, 503);
  }
});

// The parent default-deny middleware verifies the current enrolled signing key.
// The signature selects the only target; arbitrary hosts and query inputs deny.
publicSubdomainManagementApp.get('/device-health', async c => {
  const auth = c.get('managedDeviceAuth');
  if (!auth?.ok || !auth.deviceId) return c.json({ error: 'authentication_required' }, 401);
  if (new URL(c.req.url).search) return c.json({ error: 'invalid_device_health_request' }, 400);
  try {
    const origin = buildDeterministicDeviceApiOrigin(auth.deviceId, c.env);
    if (!origin) return c.json({ error: 'device_transport_unavailable' }, 503);
    const observation: NonNullable<Parameters<typeof fetchDeviceRequest>[4]> = {};
    const response = await fetchDeviceRequest(c.env, auth.deviceId,
      new Request(new URL('/remote-access/api/health', origin), { signal: AbortSignal.timeout(8000), redirect: 'manual' }),
      undefined, observation);
    if (!response.ok) { await response.body?.cancel(); return c.json({ error: 'device_transport_unavailable' }, 503); }
    const payload = await response.json() as { status?: string };
    if (payload.status !== 'ok') return c.json({ error: 'device_transport_unavailable' }, 503);
    return c.json({ success: true, route: observation.route }, 200, { 'Cache-Control': 'no-store' });
  } catch { return c.json({ error: 'device_transport_unavailable' }, 503); }
});

// POST /unregister-chat - Unregister a chat subdomain
app.post('/unregister-chat', async c => {
  try {
    const managementService = c.get('managementService');
    const requestData = (await c.req.json()) as SubdomainUnregistrationRequest;
    const result = await managementService.unregister(requestData);
    return c.json(result, result.success ? 200 : 400);
  } catch (error) {
    console.error('Unregister chat subdomain error:', error);
    return c.json(
      {
        error: 'Internal Server Error',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
});

// POST /revoke-chat - Revoke a chat subdomain without requiring RSA unregistration payload
app.post('/revoke-chat', async c => {
  try {
    const managementService = c.get('managementService');
    const requestData = (await c.req.json()) as { subdomainHash?: string };
    const subdomainHash =
      typeof requestData?.subdomainHash === 'string' ? requestData.subdomainHash.trim() : '';
    const result = await managementService.revoke(subdomainHash);
    return c.json(result, result.success ? 200 : 400);
  } catch (error) {
    console.error('Revoke chat subdomain error:', error);
    return c.json(
      {
        error: 'Internal Server Error',
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
});

// GET /health - Health check
app.get('/health', async c => {
  return c.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    service: 'subdomain-management',
    version: '1.0.0',
  });
});

// Subdomain proxy handler - catch all other routes for subdomain access
app.get('*', async c => {
  const hostname = new URL(c.req.url).hostname;

  // Extract subdomain hash from hostname
  let subdomainHash: string;
  if (hostname.endsWith('.aglit.ai')) {
    subdomainHash = hostname.replace('.aglit.ai', '');
  } else {
    return c.json(
      {
        error: 'Invalid domain',
        hostname,
        allowedDomains: ['*.aglit.ai'],
      },
      400
    );
  }

  // Check if subdomain exists and is active
  try {
    const storage = new CloudflareKVStorage({
      namespace: 'SUBDOMAIN_REGISTRY',
      accountId: c.env.CLOUDFLARE_ACCOUNT_ID,
      // Workers use KV bindings directly; no Cloudflare API token required.
      apiToken: '',
      kv: c.env.SUBDOMAIN_REGISTRY,
    });
    const registration = await storage.get<SubdomainRegistration>(
      'subdomain-registry',
      `${subdomainHash}`
    );

    if (!registration || registration.status !== 'active') {
      return c.json(
        {
          error: 'Subdomain not found or inactive',
          subdomainHash,
          status: registration?.status || 'not_found',
          message: registration
            ? `Subdomain status: ${registration.status}`
            : 'Subdomain not registered',
        },
        404
      );
    }

    // Return agent access portal page
    const html = `
      <!DOCTYPE html>
      <html>
        <head>
          <title>Agent Access - ${subdomainHash}.aglit.ai</title>
          <meta charset="utf-8">
          <style>
            body { font-family: system-ui, -apple-system, sans-serif; margin: 40px; line-height: 1.6; }
            .container { max-width: 600px; margin: 0 auto; }
            .status { color: #10b981; font-weight: bold; }
            .subdomain { color: #6366f1; font-family: monospace; }
          </style>
        </head>
        <body>
          <div class="container">
            <h1>🤖 Agent Access Portal</h1>
            <p>Subdomain: <span class="subdomain">${subdomainHash}.aglit.ai</span></p>
            <p>Status: <span class="status">Active</span></p>
            <p>This subdomain is registered and active. Agent access is available through this endpoint.</p>
            <p><em>Registered on: ${new Date(registration.registeredAt).toLocaleDateString()}</em></p>
          </div>
        </body>
      </html>
    `;

    return c.html(html);
  } catch (error) {
    console.error('Subdomain lookup error:', error);
    return c.json(
      {
        error: 'Failed to verify subdomain',
        subdomainHash,
        message: error instanceof Error ? error.message : 'Unknown error',
      },
      500
    );
  }
});

// 404 handler
app.notFound(c => {
  return c.json(
    {
      error: 'Not found',
      path: c.req.path,
      method: c.req.method,
    },
    404
  );
});

// Error handler
app.onError((err, c) => {
  console.error('Hono error:', err);
  return c.json(
    {
      error: 'Internal Server Error',
      message: err.message,
    },
    500
  );
});

export default app;
