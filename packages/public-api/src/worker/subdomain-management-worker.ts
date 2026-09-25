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
import managedDeviceRegistryRaw from './managed-device-registry.json';
import { normalizeManagedDeviceRegistry } from './managed-device-registry-types';
import { buildDeterministicDeviceApiOrigin } from './remote-access/device-registry';

// Import Cloudflare Workers types
import type { KVNamespace } from '@cloudflare/workers-types';

interface Env {
  SUBDOMAIN_REGISTRY: KVNamespace;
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
  runtimeMode?: string;
  isPackaged?: boolean;
  managedDevice?: boolean;
  runtimeInstanceId?: string;
  appVersion?: string;
};

const managedDeviceRegistry = normalizeManagedDeviceRegistry(managedDeviceRegistryRaw);

const normalizeDeviceId = (deviceId: string): string => deviceId.trim().toLowerCase();

const normalizePublicKeyPem = (publicKey: string): string =>
  publicKey.replace(/\r\n/g, '\n').trim();

const base64Decode = (input: string): Uint8Array => {
  const normalized = input.trim().replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
};

const toArrayBuffer = (bytes: Uint8Array): ArrayBuffer => {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return buffer;
};

const pemToArrayBuffer = (pem: string): ArrayBuffer => {
  const normalized = pem
    .replace(/-----BEGIN PUBLIC KEY-----/g, '')
    .replace(/-----END PUBLIC KEY-----/g, '')
    .replace(/\s/g, '');
  return toArrayBuffer(base64Decode(normalized));
};

const bytesToHex = (bytes: Uint8Array): string =>
  Array.from(bytes)
    .map(byte => byte.toString(16).padStart(2, '0'))
    .join('');

const derivePublicKeyFingerprint = async (publicKeyPem: string): Promise<string> => {
  const digest = await crypto.subtle.digest('SHA-256', pemToArrayBuffer(publicKeyPem));
  return bytesToHex(new Uint8Array(digest));
};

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

const getManagedDeviceIdentity = (deviceId: string) =>
  managedDeviceRegistry.find(entry => normalizeDeviceId(entry.deviceId ?? '') === deviceId)
    ?.deviceIdentity;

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
  const current = await callCloudflareApi<{
    config?: { ingress?: Array<{ hostname?: string; service?: string }> };
  }>(env, `/accounts/${accountId}/cfd_tunnel/${tunnelId}/configurations`);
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

const validateManagedDeviceRuntimeClaims = (
  requestData: SubdomainRegistrationRequest
): DeviceTunnelTokenApiResponse | null => {
  const deviceTunnel = requestData.deviceTunnel;
  const runtimeMode = normalizeRuntimeMode(deviceTunnel?.runtimeMode);
  const runtimeInstanceId = normalizeRuntimeInstanceId(deviceTunnel?.runtimeInstanceId);
  if (runtimeMode === 'development') {
    return null;
  }
  if (
    deviceTunnel?.managedDevice !== true ||
    deviceTunnel?.isPackaged !== true ||
    runtimeMode !== 'production' ||
    !runtimeInstanceId
  ) {
    return createErrorResponse(
      'Forbidden',
      'Managed device tunnel tokens require packaged production managed runtime claims.'
    );
  }
  return null;
};

const provisionDeviceTunnel = async (
  env: Env,
  requestData: SubdomainRegistrationRequest
): Promise<DeviceTunnelTokenApiResponse> => {
  const requestedDeviceId = requestData.deviceTunnel?.deviceId ?? '';
  const deviceId = normalizeDeviceId(requestedDeviceId);
  if (!deviceId || !isValidDeviceId(deviceId)) {
    return createErrorResponse('Bad Request', 'Missing or invalid device id.');
  }

  const managedIdentity = getManagedDeviceIdentity(deviceId);
  if (managedIdentity?.publicKey) {
    const expectedPublicKey = normalizePublicKeyPem(managedIdentity.publicKey);
    const actualPublicKey = normalizePublicKeyPem(requestData.publicKey);
    const publicKeyMatchesRegistry = actualPublicKey === expectedPublicKey;
    const registryFingerprint = managedIdentity.publicKeyFingerprint?.trim().toLowerCase() || '';
    let actualFingerprint = '';
    let expectedFingerprint = registryFingerprint;

    try {
      actualFingerprint = await derivePublicKeyFingerprint(actualPublicKey);
      if (!expectedFingerprint) {
        expectedFingerprint = await derivePublicKeyFingerprint(expectedPublicKey);
      }
    } catch (error) {
      console.warn('[SubdomainManagement] Failed to derive managed device public key fingerprint', {
        deviceId,
        error: error instanceof Error ? error.message : String(error),
      });
    }

    const fingerprintMatchesRegistry =
      Boolean(actualFingerprint) &&
      Boolean(expectedFingerprint) &&
      actualFingerprint === expectedFingerprint;
    if (!publicKeyMatchesRegistry && !fingerprintMatchesRegistry) {
      console.warn('[SubdomainManagement] Managed device key mismatch', {
        deviceId,
        expectedFingerprint: expectedFingerprint || null,
        actualFingerprint: actualFingerprint || null,
        requestFingerprint:
          typeof requestData.fingerprint === 'string' ? requestData.fingerprint : null,
      });
      return createErrorResponse('Forbidden', 'Device key does not match registry.');
    }

    const runtimeClaimError = validateManagedDeviceRuntimeClaims(requestData);
    if (runtimeClaimError) {
      return runtimeClaimError;
    }
  }

  const runtimeMode = normalizeRuntimeMode(requestData.deviceTunnel?.runtimeMode) || 'production';
  const bindingKey = `device-tunnel-binding:${deviceId}`;
  const existingBinding = await env.SUBDOMAIN_REGISTRY.get<DeviceTunnelBinding>(bindingKey, 'json');
  if (
    existingBinding &&
    existingBinding.publicKeyFingerprint !== requestData.fingerprint &&
    !managedIdentity?.publicKey
  ) {
    return createErrorResponse('Forbidden', 'Device id is bound to a different key.');
  }

  const hostname = deviceApiHostname(deviceId, env);
  if (!hostname) {
    return createErrorResponse('Bad Request', 'Device API origin is not configured.');
  }
  const tunnelName = buildDeviceTunnelName(deviceId);
  const localPort = getRequestedLocalPort(env, requestData.deviceTunnel?.localPort);
  const tunnel = await ensureCloudflareTunnel(env, tunnelName);
  await ensureCloudflareTunnelConfiguration(env, tunnel.id, hostname, localPort);
  await ensureCloudflareDnsRecord(env, hostname, tunnel.id);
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
      managedDevice:
        typeof requestData.deviceTunnel?.managedDevice === 'boolean'
          ? requestData.deviceTunnel.managedDevice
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

const handleSubdomainRegistration = async (c: Context<{ Bindings: Env; Variables: Variables }>) => {
  try {
    const managementService = c.get('managementService');
    const requestData = (await c.req.json()) as SubdomainRegistrationRequest;
    const result = await managementService.register(requestData);
    if (!result.success) {
      return c.json(result, 400);
    }

    if (requestData.deviceTunnel) {
      const deviceTunnelResult = await provisionDeviceTunnel(c.env, requestData);
      return c.json(deviceTunnelResult, deviceTunnelResult.success ? 200 : 400);
    }

    return c.json(result, 200);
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
