import type { Context } from 'hono';
import { Hono } from 'hono';

type NotificationWorkerEnv = {
  ENVIRONMENT?: string;
  DOMAIN_NAME?: string;
  REMOTE_DEMO_DOMAIN_ROOT?: string;
  DEV_SUBDOMAIN_PROXY_PORT?: string;
  AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY?: string;
};

const REMOTE_API_PREFIX = '/remote-access/api';
const IDENTITY_VERSION = 'v1';
const IDENTITY_ALGORITHM = 'RSA-SHA256';
let identityPrivateKeyPromise: Promise<CryptoKey> | null = null;

const base64urlEncode = (input: Uint8Array): string => {
  let binary = '';
  input.forEach(byte => (binary += String.fromCharCode(byte)));
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
};

const importIdentityPrivateKey = async (env: NotificationWorkerEnv): Promise<CryptoKey> => {
  if (!identityPrivateKeyPromise) {
    const material = env.AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY?.trim();
    if (!material) throw new Error('Notification worker identity is not configured');
    const normalized = material.includes('BEGIN PRIVATE KEY')
      ? material
          .replace(/REDACTED PRIVATE KEY/g, '')
          .replace(/\s/g, '')
      : material.replace(/\s/g, '');
    const binary = atob(normalized);
    const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
    identityPrivateKeyPromise = crypto.subtle.importKey(
      'pkcs8',
      bytes,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['sign']
    );
  }
  return identityPrivateKeyPromise;
};

const serializeBody = (body?: ArrayBuffer): string => {
  if (!body) return '';
  const text = new TextDecoder().decode(body);
  try {
    return JSON.stringify(JSON.parse(text));
  } catch {
    return text;
  }
};

const sha256Base64url = async (value: string): Promise<string> =>
  base64urlEncode(
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))
  );

const deterministicDeviceOrigin = (deviceId: string, env: NotificationWorkerEnv): string => {
  const label = deviceId.trim().toLowerCase();
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) return '';
  if (env.ENVIRONMENT !== 'production') {
    const devRoot = env.REMOTE_DEMO_DOMAIN_ROOT?.trim() || 'aglit.dev';
    const protocol = devRoot === 'localhost' || devRoot.endsWith('.localhost') ? 'http' : 'https';
    const portSuffix = protocol === 'https' ? '' : `:${env.DEV_SUBDOMAIN_PROXY_PORT?.trim() || '8788'}`;
    return `${protocol}://${label}-api.${devRoot}${portSuffix}`;
  }
  return `https://${label}-api.${env.DOMAIN_NAME?.trim() || 'aglit.ai'}`;
};

const createStandaloneSignedRequest = async (options: {
  env: NotificationWorkerEnv;
  target: URL;
  method: 'GET' | 'POST';
  workerIdentityEmail: string;
  headers: Headers;
  body?: ArrayBuffer;
}): Promise<Request> => {
  const timestamp = String(Date.now());
  const nonceBytes = new Uint8Array(16);
  crypto.getRandomValues(nonceBytes);
  const nonce = Array.from(nonceBytes, byte => byte.toString(16).padStart(2, '0')).join('');
  const path = `${options.target.pathname}${options.target.search}`;
  const privateKey = await importIdentityPrivateKey(options.env);
  const bodyHash = await sha256Base64url(serializeBody(options.body));
  const identityPayload = [
    `version=${IDENTITY_VERSION}`,
    `method=${options.method}`,
    `path=${path}`,
    `email=${options.workerIdentityEmail}`,
    'userId=',
    'authMode=email',
    `timestamp=${timestamp}`,
    `nonce=${nonce}`,
    `bodyHash=${bodyHash}`,
  ].join('\n');
  const emailPayload = [
    `version=${IDENTITY_VERSION}`,
    `email=${options.workerIdentityEmail}`,
    `timestamp=${timestamp}`,
    `nonce=${nonce}`,
  ].join('\n');
  const [identitySignature, emailSignature] = await Promise.all([
    crypto.subtle.sign(
      { name: 'RSASSA-PKCS1-v1_5' },
      privateKey,
      new TextEncoder().encode(identityPayload)
    ),
    crypto.subtle.sign(
      { name: 'RSASSA-PKCS1-v1_5' },
      privateKey,
      new TextEncoder().encode(emailPayload)
    ),
  ]);
  const headers = options.headers;
  headers.set('x-aglit-user-email', options.workerIdentityEmail);
  headers.set('x-aglit-worker-identity-version', IDENTITY_VERSION);
  headers.set('x-aglit-worker-identity-algorithm', IDENTITY_ALGORITHM);
  headers.set('x-aglit-worker-identity-timestamp', timestamp);
  headers.set('x-aglit-worker-identity-nonce', nonce);
  headers.set('x-aglit-worker-identity-path', path);
  headers.set(
    'x-aglit-worker-identity-signature',
    btoa(String.fromCharCode(...new Uint8Array(identitySignature)))
  );
  headers.set('x-aglit-worker-email-version', IDENTITY_VERSION);
  headers.set('x-aglit-worker-email-algorithm', IDENTITY_ALGORITHM);
  headers.set('x-aglit-worker-email-timestamp', timestamp);
  headers.set('x-aglit-worker-email-nonce', nonce);
  headers.set(
    'x-aglit-worker-email-signature',
    btoa(String.fromCharCode(...new Uint8Array(emailSignature)))
  );
  return new Request(options.target, {
    method: options.method,
    headers,
    ...(options.body ? { body: options.body } : {}),
  });
};

type NotificationCapabilityDeps = {
  remoteApiPrefix: string;
  getEnv: (c: Context) => unknown;
  resolveDeviceTunnelUrl: (deviceId: string, env: any) => string;
  createSignedRequest: (options: {
    env: any;
    target: URL;
    method: 'GET' | 'POST';
    workerIdentityEmail: string;
    headers: Headers;
    body?: ArrayBuffer;
  }) => Promise<Request>;
};

export const createNotificationCapabilityHandlers = (deps: NotificationCapabilityDeps) => {
  const encryptedAsset = async (c: Context) => {
    const assetId = c.req.param('assetId')?.trim() ?? '';
    const token = c.req.query('token')?.trim() ?? '';
    const deviceId = c.req.query('deviceId')?.trim() ?? '';
    const workspaceId = c.req.query('workspaceId')?.trim() ?? '';
    if (!assetId || !token || !deviceId) {
      return c.json(
        { error: 'bad_request', message: 'assetId, token, and deviceId are required' },
        400
      );
    }
    if (!/^[A-Za-z0-9_-]+$/.test(assetId) || token.length < 20 || token.length > 256) {
      return c.json({ error: 'not_found', message: 'Encrypted notification asset not found' }, 404);
    }
    const env = deps.getEnv(c);
    const targetOrigin = deps.resolveDeviceTunnelUrl(deviceId, env);
    if (!targetOrigin) {
      return c.json({ error: 'not_found', message: 'Encrypted notification asset not found' }, 404);
    }
    const target = new URL(
      `${targetOrigin}${deps.remoteApiPrefix}/notification-assets/${encodeURIComponent(assetId)}`
    );
    target.searchParams.set('token', token);
    target.searchParams.set('deviceId', deviceId);
    if (workspaceId) target.searchParams.set('workspaceId', workspaceId);
    try {
      const request = await deps.createSignedRequest({
        env,
        target,
        method: 'GET',
        workerIdentityEmail: 'notification-assets@aglit.ai',
        headers: new Headers({ Accept: 'application/json' }),
      });
      const upstream = await fetch(request);
      const headers = new Headers({
        'Cache-Control': 'no-store',
        'Content-Type': upstream.headers.get('content-type') || 'application/json',
      });
      if (upstream.headers.get('x-aglit-encrypted-blob') === '1') {
        headers.set('X-Aglit-Encrypted-Blob', '1');
      }
      return new Response(upstream.body, { status: upstream.status, headers });
    } catch (error) {
      console.warn('[NotificationCapabilities] Encrypted asset proxy failed', {
        assetId,
        deviceId,
        error: error instanceof Error ? error.message : String(error),
      });
      return c.json({ error: 'not_found', message: 'Encrypted notification asset not found' }, 404);
    }
  };

  const action = async (c: Context) => {
    const authorization = c.req.header('authorization')?.trim() ?? '';
    const token = authorization.startsWith('Bearer ') ? authorization.slice(7).trim() : '';
    const idempotencyKey = c.req.header('idempotency-key')?.trim() ?? '';
    const bodyBuffer = await c.req.raw.clone().arrayBuffer();
    if (
      token.length < 20 ||
      token.length > 256 ||
      idempotencyKey.length < 20 ||
      idempotencyKey.length > 128 ||
      bodyBuffer.byteLength === 0 ||
      bodyBuffer.byteLength > 64 * 1024
    ) {
      return c.json({ success: false, error: 'Invalid notification action credential' }, 401);
    }
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(new TextDecoder().decode(bodyBuffer)) as Record<string, unknown>;
    } catch {
      return c.json({ success: false, error: 'Invalid notification action request' }, 400);
    }
    const bodyDeviceId = typeof body.deviceId === 'string' ? body.deviceId.trim() : '';
    const queryDeviceId = c.req.query('deviceId')?.trim() ?? '';
    const deviceId = queryDeviceId || bodyDeviceId;
    if (!deviceId || (queryDeviceId && bodyDeviceId && queryDeviceId !== bodyDeviceId)) {
      return c.json({ success: false, error: 'Invalid notification action device scope' }, 400);
    }
    const env = deps.getEnv(c);
    const targetOrigin = deps.resolveDeviceTunnelUrl(deviceId, env);
    if (!targetOrigin) {
      return c.json({ success: false, error: 'Notification action target is unavailable' }, 404);
    }
    const target = new URL(`${targetOrigin}${deps.remoteApiPrefix}/notification-actions`);
    try {
      const request = await deps.createSignedRequest({
        env,
        target,
        method: 'POST',
        workerIdentityEmail: 'notification-actions@aglit.ai',
        headers: new Headers({
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'Idempotency-Key': idempotencyKey,
        }),
        body: bodyBuffer,
      });
      const upstream = await fetch(request);
      return new Response(upstream.body, {
        status: upstream.status,
        headers: {
          'Cache-Control': 'no-store',
          'Content-Type': upstream.headers.get('content-type') || 'application/json',
        },
      });
    } catch (error) {
      console.warn('[NotificationCapabilities] Action proxy failed', {
        deviceId,
        error: error instanceof Error ? error.message : String(error),
      });
      return c.json({ success: false, error: 'Notification action target is unavailable' }, 502);
    }
  };

  return { encryptedAsset, action };
};

const app = new Hono<{ Bindings: NotificationWorkerEnv }>();
const standaloneHandlers = createNotificationCapabilityHandlers({
  remoteApiPrefix: REMOTE_API_PREFIX,
  getEnv: c => c.env,
  resolveDeviceTunnelUrl: deterministicDeviceOrigin,
  createSignedRequest: createStandaloneSignedRequest,
});

app.get(`${REMOTE_API_PREFIX}/notification-assets/:assetId`, standaloneHandlers.encryptedAsset);
app.post(`${REMOTE_API_PREFIX}/notification-actions`, standaloneHandlers.action);
app.all('*', c => c.json({ error: 'not_found' }, 404));

export default app;
