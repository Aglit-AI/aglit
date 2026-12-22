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
import { allowedTailscaleRoute, fetchDeviceRequest, privateDevicePort, tailscaleRouteKey, usesPrivateDeviceTransport, type PrivateDeviceTransportEnv } from './remote-access/private-device-transport';

// Import Cloudflare Workers types
import type { KVNamespace } from '@cloudflare/workers-types';

interface Env extends PrivateDeviceTransportEnv {
  SUBDOMAIN_REGISTRY: KVNamespace;
  SCOPED_REMOTE_DEVICES?: KVNamespace;
  ENVIRONMENT: string;
  CLOUDFLARE_ACCOUNT_ID: string;
  CLOUDFLARE_ZONE_ID?: string;
  CLOUDFLARE_TUNNEL_MANAGEMENT_API_TOKEN?: string;
  REMOTE_ACCESS_SERVER_PORT?: string;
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

type CloudflareApiResponse<T> = {
  success: boolean;
  result?: T;
  errors?: Array<{ code?: number; message?: string }>;
};

type CloudflareTunnelResult = {
  id: string;
  name: string;
};

type CloudflareDnsRecordResult = {
  id: string;
  name: string;
  content: string;
  proxied?: boolean;
};

type DeviceTunnelBinding = {
  deviceId: string;
  publicKey: string;
  publicKeyFingerprint: string;
  createdAt: string;
  lastVerifiedAt: string;
  retiredAt?: string;
  runtimeMode?: string;
  isPackaged?: boolean;
  runtimeInstanceId?: string;
  appVersion?: string;
};


const normalizeDeviceId = (deviceId: string): string => deviceId.trim().toLowerCase();

const normalizePublicKeyPem = (publicKey: string): string =>
  publicKey.replace(/\r\n/g, '\n').trim();

const isValidDeviceId = (deviceId: string): boolean =>
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(normalizeDeviceId(deviceId));

const buildDeviceTunnelName = (deviceId: string): string => `${normalizeDeviceId(deviceId)}-api`;

const deviceApiHostname = (deviceId: string, env: Env): string | null => {
  if (env.AGLIT_DEVICE_API_ORIGIN?.trim()) {
    const origin = buildDeterministicDeviceApiOrigin(deviceId, env);
    return origin ? new URL(origin).hostname : null;
  }
  const domain = env.DOMAIN_NAME?.trim().toLowerCase() || 'aglit.ai';
  return `${normalizeDeviceId(deviceId)}-api.${domain}`;
};



const createErrorResponse = (error: string, message?: string): DeviceTunnelTokenApiResponse => ({
  success: false,
  error,
  ...(message ? { message } : {}),
});

const callCloudflareApi = async <T>(env: Env, path: string, init: RequestInit = {}): Promise<T> => {
  const token = env.CLOUDFLARE_TUNNEL_MANAGEMENT_API_TOKEN?.trim();
  if (!token) {
    throw new Error('Cloudflare tunnel management token is not configured');
  }

  const response = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(init.headers ?? {}),
    },
  });
  const payload = (await response.json()) as CloudflareApiResponse<T>;
  if (!response.ok || !payload.success || !payload.result) {
    const details = payload.errors
      ?.map(error => error.message)
      .filter(Boolean)
      .join('; ');
    throw new Error(details || `Cloudflare API request failed with ${response.status}`);
  }
  return payload.result;
};

const ensureCloudflareTunnel = async (
  env: Env,
  tunnelName: string
): Promise<CloudflareTunnelResult> => {
  const accountId = env.CLOUDFLARE_ACCOUNT_ID?.trim();
  if (!accountId) {
    throw new Error('Cloudflare account id is not configured');
  }

  const list = await callCloudflareApi<CloudflareTunnelResult[]>(
    env,
    `/accounts/${accountId}/cfd_tunnel?name=${encodeURIComponent(tunnelName)}&is_deleted=false`
  );
  const existing = list.find(tunnel => tunnel.name === tunnelName);
  if (existing) {
    return existing;
  }

  return callCloudflareApi<CloudflareTunnelResult>(env, `/accounts/${accountId}/cfd_tunnel`, {
    method: 'POST',
    body: JSON.stringify({
      name: tunnelName,
      config_src: 'cloudflare',
    }),
  });
};

const ensureCloudflareTunnelConfiguration = async (
  env: Env,
  tunnelId: string,
  hostname: string,
  localPort: number
): Promise<void> => {
  const accountId = env.CLOUDFLARE_ACCOUNT_ID.trim();
  if (usesPrivateDeviceTransport(env)) {
    await callCloudflareApi<unknown>(env, `/accounts/${accountId}/cfd_tunnel/${tunnelId}/configurations`, {
      method: 'PUT',
      body: JSON.stringify({ config: { ingress: [{ service: 'http_status:404' }] } }),
    });
    return;
  }
  const current = await callCloudflareApi<{
    config?: { ingress?: Array<{ hostname?: string; service?: string }>; 'warp-routing'?: { enabled?: boolean } };
  }>(env, `/accounts/${accountId}/cfd_tunnel/${tunnelId}/configurations`);
  if (current.config?.ingress?.length && current.config.ingress.every(rule =>
    !rule.hostname && rule.service === 'http_status:404')) {
    throw new Error('Refusing to reopen public ingress on a private device tunnel');
  }
  const service = `http://127.0.0.1:${localPort}`;
  const kept = (current.config?.ingress ?? []).filter(
    rule => rule.service !== 'http_status:404' && rule.hostname && rule.hostname !== hostname
  );
  await callCloudflareApi<unknown>(
    env,
    `/accounts/${accountId}/cfd_tunnel/${tunnelId}/configurations`,
    {
      method: 'PUT',
      body: JSON.stringify({
        config: {
          ingress: [...kept, { hostname, service }, { service: 'http_status:404' }],
        },
      }),
    }
  );
};

const cloudflareZoneIdForHostname = async (env: Env, hostname: string): Promise<string> => {
  const configuredDomain = env.DOMAIN_NAME?.trim().toLowerCase() || '';
  const configuredZoneId = env.CLOUDFLARE_ZONE_ID?.trim();
  if (
    configuredZoneId &&
    configuredDomain &&
    (hostname === configuredDomain || hostname.endsWith(`.${configuredDomain}`))
  ) {
    return configuredZoneId;
  }
  const zoneName = hostname.split('.').filter(Boolean).slice(-2).join('.');
  const zones = await callCloudflareApi<Array<{ id: string; name: string }>>(
    env,
    `/zones?name=${encodeURIComponent(zoneName)}`
  );
  const zone = zones.find(item => item.name === zoneName);
  if (!zone?.id) {
    throw new Error(`Cloudflare token cannot edit DNS for ${hostname}`);
  }
  return zone.id;
};

const ensureCloudflareDnsRecord = async (
  env: Env,
  hostname: string,
  tunnelId: string
): Promise<void> => {
  const zoneId = await cloudflareZoneIdForHostname(env, hostname);
  const content = `${tunnelId}.cfargotunnel.com`;
  const existing = await callCloudflareApi<CloudflareDnsRecordResult[]>(
    env,
    `/zones/${zoneId}/dns_records?type=CNAME&name=${encodeURIComponent(hostname)}`
  );
  const record = existing.find(item => item.name === hostname);
  if (!record) {
    await callCloudflareApi<CloudflareDnsRecordResult>(env, `/zones/${zoneId}/dns_records`, {
      method: 'POST',
      body: JSON.stringify({
        type: 'CNAME',
        name: hostname,
        content,
        ttl: 1,
        proxied: true,
      }),
    });
    return;
  }
  if (record.content !== content || record.proxied !== true) {
    await callCloudflareApi<CloudflareDnsRecordResult>(
      env,
      `/zones/${zoneId}/dns_records/${record.id}`,
      {
        method: 'PATCH',
        body: JSON.stringify({
          type: 'CNAME',
          name: hostname,
          content,
          ttl: 1,
          proxied: true,
        }),
      }
    );
  }
};

const getCloudflareTunnelToken = async (env: Env, tunnelId: string): Promise<string> => {
  const accountId = env.CLOUDFLARE_ACCOUNT_ID.trim();
  return callCloudflareApi<string>(env, `/accounts/${accountId}/cfd_tunnel/${tunnelId}/token`);
};

const getRequestedLocalPort = (env: Env, localPort: unknown): number => {
  if (
    typeof localPort === 'number' &&
    Number.isInteger(localPort) &&
    localPort > 0 &&
    localPort < 65536
  ) {
    return localPort;
  }
  const configured = parseInt(env.REMOTE_ACCESS_SERVER_PORT || '49118', 10);
  return Number.isInteger(configured) && configured > 0 && configured < 65536 ? configured : 49118;
};

const normalizeRuntimeMode = (runtimeMode: unknown): string =>
  typeof runtimeMode === 'string' ? runtimeMode.trim().toLowerCase() : '';

const normalizeRuntimeInstanceId = (runtimeInstanceId: unknown): string =>
  typeof runtimeInstanceId === 'string' ? runtimeInstanceId.trim() : '';

const provisionDeviceTunnel = async (
  env: Env,
  requestData: SubdomainRegistrationRequest,
  deviceId: string,
  localPort: number,
  privateTransport: boolean
): Promise<DeviceTunnelTokenApiResponse> => {
  const identity = await enrolledComputerIdentity(env, deviceId);
  if (!identity || normalizePublicKeyPem(identity.publicKey) !== normalizePublicKeyPem(requestData.publicKey) ||
      identity.publicKeyFingerprint !== requestData.fingerprint)
    return createErrorResponse('Forbidden', 'An account-enrolled computer key is required.');

  const bindingKey = `device-tunnel-binding:${deviceId}`;
  const existingBinding = await env.SUBDOMAIN_REGISTRY.get<DeviceTunnelBinding>(bindingKey, 'json');
  if (
    existingBinding &&
    existingBinding.publicKeyFingerprint !== requestData.fingerprint
  ) {
    return createErrorResponse('Forbidden', 'Device id is bound to a different key.');
  }

  const hostname = deviceApiHostname(deviceId, env);
  if (!hostname) {
    return createErrorResponse('Bad Request', 'Device API origin is not configured.');
  }
  const tunnelName = buildDeviceTunnelName(deviceId);
  const tunnel = await ensureCloudflareTunnel(env, tunnelName);
  await ensureCloudflareTunnelConfiguration(env, tunnel.id, hostname, localPort);
  if (!privateTransport) await ensureCloudflareDnsRecord(env, hostname, tunnel.id);
  const connectorToken = await getCloudflareTunnelToken(env, tunnel.id);

  await env.SUBDOMAIN_REGISTRY.put(
    bindingKey,
    JSON.stringify({
      deviceId,
      publicKey: requestData.publicKey,
      publicKeyFingerprint: requestData.fingerprint,
      createdAt: existingBinding?.createdAt ?? new Date().toISOString(),
      lastVerifiedAt: new Date().toISOString(),
      runtimeMode: normalizeRuntimeMode(requestData.deviceTunnel?.runtimeMode) || undefined,
      isPackaged:
        typeof requestData.deviceTunnel?.isPackaged === 'boolean'
          ? requestData.deviceTunnel.isPackaged
          : undefined,
      runtimeInstanceId:
        normalizeRuntimeInstanceId(requestData.deviceTunnel?.runtimeInstanceId) || undefined,
      appVersion:
        typeof requestData.deviceTunnel?.appVersion === 'string'
          ? requestData.deviceTunnel.appVersion.trim() || undefined
          : undefined,
    } satisfies DeviceTunnelBinding)
  );

  return {
    success: true,
    deviceId,
    tunnelId: tunnel.id,
    tunnelName,
    hostname,
    tunnelUrl: `https://${hostname}`,
    connectorToken,
    transport: privateTransport ? 'private' : 'public',
  };
};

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

const parseTunnelUrl = (value: unknown): URL | null => {
  if (typeof value !== 'string' || !value.trim() || value.length > 512) return null;
  const text = value.trim();
  try {
    // The proxy treats a bare host as https, so judge it the same way.
    return new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
};

const describeTunnelHost = (value: unknown): string | null => parseTunnelUrl(value)?.host ?? null;

/** Chat subdomains proxy to this URL, so it must be a tunnel host and nothing else. */
const isAllowedChatTunnelUrl = (value: unknown, environment: string): boolean => {
  if (value === undefined || value === null || value === '') return true;
  const url = parseTunnelUrl(value);
  if (!url || url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')) return false;
  if (url.protocol === 'https:' && !url.port && /^[a-z0-9-]+\.trycloudflare\.com$/.test(url.hostname)) return true;
  // Local stacks register a loopback listener instead of a public tunnel.
  return environment === 'development' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
};

const handleSubdomainRegistration = async (c: Context<{ Bindings: Env; Variables: Variables }>) => {
  try {
    const managementService = c.get('managementService');
    const requestData = (await c.req.json()) as SubdomainRegistrationRequest;
    const tunnel = requestData.deviceTunnel;
    const refuseDeviceRegistration = (reason: string, message: string) => {
      console.warn('[SubdomainManagement] Computer registration refused', {
        reason, status: 400, deviceId: tunnel?.deviceId, fingerprint: requestData.fingerprint,
      });
      return c.json(createErrorResponse('Bad Request', message), 400);
    };
    if (!tunnel) {
      // This path registers an enrolled computer; it never publishes a chat subdomain.
      if (/\/register-device\/?$/.test(c.req.path))
        return refuseDeviceRegistration('device_tunnel_missing', 'Device tunnel details are required.');
      // This route has no enrolled-device check, so the caller chooses the proxy target.
      // Allow only the quick-tunnel hosts the desktop creates; never an arbitrary origin.
      const tunnelUrl = requestData.mcpServerInfo?.tunnelUrl;
      if (!isAllowedChatTunnelUrl(tunnelUrl, c.env.ENVIRONMENT)) {
        console.warn('[SubdomainManagement] Chat subdomain registration refused: tunnel URL is not an allowed tunnel host', {
          fingerprint: requestData.fingerprint,
          tunnelHost: describeTunnelHost(tunnelUrl),
        });
        return c.json(createErrorResponse('Bad Request', 'Tunnel URL must be a supported tunnel host.'), 400);
      }
      const result = await managementService.register(requestData);
      return c.json(result, result.success ? 200 : 400);
    }

    // The service assigns a computer's tunnel; the computer never supplies its address.
    if (requestData.mcpServerInfo?.tunnelUrl)
      return refuseDeviceRegistration('tunnel_url_not_allowed', 'A computer registration cannot set a tunnel URL.');

    const privateTransport = usesPrivateDeviceTransport(c.env);
    if (privateTransport && tunnel.private_transport_version !== 1) {
      return c.json(createErrorResponse('Private device transport requires a compatible connector runtime.'), 409);
    }
    const deviceId = typeof tunnel.deviceId === 'string' ? normalizeDeviceId(tunnel.deviceId) : '';
    if (!isValidDeviceId(deviceId)) {
      return c.json(createErrorResponse('Bad Request', 'Missing or invalid device id.'), 400);
    }
    // Check the account's enrolled key before registration or provider side effects.
    const identity = await enrolledComputerIdentity(c.env, deviceId);
    if (!identity || normalizePublicKeyPem(identity.publicKey) !== normalizePublicKeyPem(requestData.publicKey) ||
        identity.publicKeyFingerprint !== requestData.fingerprint) {
      return c.json(createErrorResponse('Forbidden', 'Account-enrolled computer required.'), 403);
    }
    const localPort = getRequestedLocalPort(c.env, tunnel.localPort);
    if (privateTransport) {
      let configuredPort: number;
      try {
        configuredPort = privateDevicePort(c.env, deviceId);
      } catch {
        return c.json(createErrorResponse('device_transport_unavailable', 'Private device transport is not configured.'), 409);
      }
      if (configuredPort !== localPort)
        return c.json(createErrorResponse('Private device transport port does not match the installed runtime.'), 400);
    }

    const result = await managementService.register(requestData);
    if (!result.success) return c.json(result, 400);
    const deviceTunnelResult = await provisionDeviceTunnel(c.env, requestData, deviceId, localPort, privateTransport);
    return c.json(deviceTunnelResult, deviceTunnelResult.success ? 200 : 400);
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

// POST /register-chat - Register a new chat subdomain
app.post('/register-chat', handleSubdomainRegistration);

// POST /register-device - Register a signed device and return its scoped named tunnel token
app.post('/register-device', handleSubdomainRegistration);
publicSubdomainManagementApp.post('/register-device', handleSubdomainRegistration);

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
