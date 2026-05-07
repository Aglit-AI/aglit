import { Hono } from 'hono';

import type { KVNamespace } from '@cloudflare/workers-types';
import type { Context, MiddlewareHandler } from 'hono';

type AuthenticatedUser = {
  id?: string;
  userId?: string;
  email?: string;
};

type ModelCompanyAllowlistRecord = {
  company: {
    id: string;
    name: string;
  };
  tier: 'demo' | 'business';
};

type ModelDemoAccountAllowlistRecord = ModelCompanyAllowlistRecord & {
  email: string;
  allowedCompanyIds?: string[];
  deviceIds?: string[];
};

type ModelsWorkerEnv = {
  MODEL_COMPANY_ALLOWLIST?: KVNamespace;
  MODEL_WORKER_BASE_URL?: string;
  MODEL_WORKER_CF_ACCESS_CLIENT_ID?: string;
  MODEL_WORKER_CF_ACCESS_CLIENT_SECRET?: string;
  AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY?: string;
};

type ModelsWorkerVariables = {
  authenticatedUser?: AuthenticatedUser;
};

type ModelsWorkerContext = {
  Bindings: ModelsWorkerEnv;
  Variables: ModelsWorkerVariables;
};

type ModelsWorkerDependencies = {
  requireAuth: MiddlewareHandler;
};

const encoder = new TextEncoder();
const WORKER_IDENTITY_ALGORITHM = 'RSA-SHA256';
const WORKER_IDENTITY_VERSION = 'v1';
let workerIdentityPrivateKeyPromise: Promise<CryptoKey> | null = null;
let workerIdentityPrivateKeyMaterial: string | null = null;

const base64Url = (buffer: ArrayBuffer): string => {
  let binary = '';
  const bytes = new Uint8Array(buffer);
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
};

const decodeBase64DerOrPem = (input: string, pemLabel: string): Uint8Array => {
  const trimmed = input.trim();
  const normalized = trimmed.includes(`BEGIN ${pemLabel}`)
    ? trimmed
        .replace(new RegExp(`-----BEGIN ${pemLabel}-----`, 'g'), '')
        .replace(new RegExp(`-----END ${pemLabel}-----`, 'g'), '')
        .replace(/\s/g, '')
    : trimmed.replace(/\s/g, '');

  const binaryString = atob(normalized);
  const bytes = new Uint8Array(binaryString.length);
  for (let index = 0; index < binaryString.length; index += 1) {
    bytes[index] = binaryString.charCodeAt(index);
  }
  return bytes;
};

const importWorkerIdentityPrivateKey = async (privateKeyMaterial: string): Promise<CryptoKey> => {
  if (!workerIdentityPrivateKeyPromise || workerIdentityPrivateKeyMaterial !== privateKeyMaterial) {
    const keyBytes = decodeBase64DerOrPem(privateKeyMaterial, 'PRIVATE KEY');
    const keyBuffer = new ArrayBuffer(keyBytes.byteLength);
    new Uint8Array(keyBuffer).set(keyBytes);
    workerIdentityPrivateKeyMaterial = privateKeyMaterial;
    workerIdentityPrivateKeyPromise = crypto.subtle.importKey(
      'pkcs8',
      keyBuffer,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['sign']
    );
  }
  return workerIdentityPrivateKeyPromise;
};

const sha256Hex = async (value: string | ArrayBuffer): Promise<string> => {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    typeof value === 'string' ? encoder.encode(value) : value
  );
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
};

const signDispatchWithWorkerIdentity = async (
  privateKeyMaterial: string,
  canonical: string
): Promise<string> => {
  const privateKey = await importWorkerIdentityPrivateKey(privateKeyMaterial);
  const signature = await crypto.subtle.sign(
    { name: 'RSASSA-PKCS1-v1_5' },
    privateKey,
    encoder.encode(canonical)
  );
  return base64Url(signature);
};

const proxyError = (
  status: number,
  code: string,
  message: string,
  options: { fallbackAllowed?: boolean; retryAfterSeconds?: number } = {}
) => {
  const body = {
    error: {
      message,
      type: 'aglit_model_proxy_error',
      code,
      fallback_allowed: options.fallbackAllowed ?? true,
    },
  };
  const headers: Record<string, string> = {};
  if (options.retryAfterSeconds) {
    headers['Retry-After'] = String(options.retryAfterSeconds);
  }
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
  });
};

const getEmailDomain = (email: string | undefined): string | null => {
  const normalized = email?.trim().toLowerCase();
  const at = normalized?.lastIndexOf('@') ?? -1;
  if (!normalized || at < 0 || at === normalized.length - 1) {
    return null;
  }
  return normalized.slice(at + 1);
};

const resolveAllowlistRecord = async (
  c: Context<ModelsWorkerContext>
): Promise<{ user: AuthenticatedUser; record: ModelCompanyAllowlistRecord } | Response> => {
  const user = c.get('authenticatedUser');
  if (!user?.email) {
    return proxyError(401, 'missing_authenticated_user', 'Authenticated user email is required.');
  }

  if (!c.env.MODEL_COMPANY_ALLOWLIST) {
    return proxyError(
      503,
      'model_company_allowlist_unavailable',
      'Model access allowlist is not configured.'
    );
  }

  const domain = getEmailDomain(user.email);
  if (!domain) {
    return proxyError(403, 'invalid_company_domain', 'Authenticated user email is invalid.');
  }

  const normalizedEmail = user.email.trim().toLowerCase();
  const demoAccountRecord =
    await c.env.MODEL_COMPANY_ALLOWLIST.get<ModelDemoAccountAllowlistRecord>(
      `demo-account:${normalizedEmail}`,
      { type: 'json' }
    );
  if (demoAccountRecord?.company?.id && demoAccountRecord?.tier) {
    return { user, record: demoAccountRecord };
  }

  const record = await c.env.MODEL_COMPANY_ALLOWLIST.get<ModelCompanyAllowlistRecord>(
    `company:${domain}`,
    { type: 'json' }
  );
  if (!record?.company?.id || !record?.tier) {
    return proxyError(403, 'company_not_allowed', 'Company is not enabled for Aglit model proxy.');
  }

  return { user, record };
};

const buildCanonicalDispatch = (params: {
  method: string;
  path: string;
  timestamp: string;
  nonce: string;
  workerId: string;
  bodySha256: string;
}) =>
  [
    `method=${params.method.toUpperCase()}`,
    `path=${params.path}`,
    `timestamp=${params.timestamp}`,
    `nonce=${params.nonce}`,
    `workerId=${params.workerId}`,
    `bodySha256=${params.bodySha256}`,
  ].join('\n');

const stripHopByHopHeaders = (headers: Headers): Headers => {
  const forwarded = new Headers(headers);
  [
    'connection',
    'content-length',
    'authorization',
    'cookie',
    'host',
    'keep-alive',
    'proxy-authenticate',
    'proxy-authorization',
    'te',
    'trailer',
    'transfer-encoding',
    'upgrade',
    'x-api-key',
    'x-smoke-user-email',
  ].forEach(header => forwarded.delete(header));
  return forwarded;
};

const resolveProxyPath = (requestUrl: string): string => {
  const url = new URL(requestUrl);
  const prefix = '/api/models';
  const suffix = url.pathname.startsWith(prefix) ? url.pathname.slice(prefix.length) : url.pathname;
  return `${suffix || '/'}${url.search}`;
};

const proxyModelRequest = async (c: Context<ModelsWorkerContext>) => {
  const allowlist = await resolveAllowlistRecord(c);
  if (allowlist instanceof Response) {
    return allowlist;
  }

  const baseUrl = c.env.MODEL_WORKER_BASE_URL?.trim().replace(/\/+$/, '');
  const workerIdentityPrivateKey = c.env.AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY?.trim();
  if (!baseUrl) {
    return proxyError(503, 'model_worker_unavailable', 'Aglit model worker is not configured.');
  }

  const dispatchId = crypto.randomUUID();
  const proxyPath = resolveProxyPath(c.req.url);
  const requestBody =
    c.req.method === 'GET' || c.req.method === 'HEAD' ? null : await c.req.arrayBuffer();
  const bodySha256 = await sha256Hex(requestBody ?? '');
  const timestamp = new Date().toISOString();
  const nonce = crypto.randomUUID();
  const workerId = 'mike';

  const headers = stripHopByHopHeaders(c.req.raw.headers);
  headers.set('x-aglit-worker-id', workerId);
  headers.set('x-aglit-dispatch-id', dispatchId);
  headers.set('x-aglit-request-timestamp', timestamp);
  headers.set('x-aglit-request-nonce', nonce);
  headers.set('x-aglit-signed-path', proxyPath);
  headers.set('x-aglit-body-sha256', bodySha256);
  headers.set('x-aglit-authenticated-user-id', allowlist.user.userId ?? allowlist.user.id ?? '');
  headers.set('x-aglit-authenticated-user-email', allowlist.user.email ?? '');
  headers.set('x-aglit-company-id', allowlist.record.company.id);
  headers.set('x-aglit-company-tier', allowlist.record.tier);
  const canonicalDispatch = buildCanonicalDispatch({
    method: c.req.method,
    path: proxyPath,
    timestamp,
    nonce,
    workerId,
    bodySha256,
  });
  if (workerIdentityPrivateKey) {
    const signature = await signDispatchWithWorkerIdentity(
      workerIdentityPrivateKey,
      canonicalDispatch
    );
    headers.set('x-aglit-signature-version', WORKER_IDENTITY_VERSION);
    headers.set('x-aglit-signature-algorithm', WORKER_IDENTITY_ALGORITHM);
    headers.set('x-aglit-request-signature', signature);
  } else {
    return proxyError(
      503,
      'model_worker_identity_unavailable',
      'Aglit model worker identity signing is not configured.'
    );
  }
  if (c.env.MODEL_WORKER_CF_ACCESS_CLIENT_ID && c.env.MODEL_WORKER_CF_ACCESS_CLIENT_SECRET) {
    headers.set('CF-Access-Client-Id', c.env.MODEL_WORKER_CF_ACCESS_CLIENT_ID);
    headers.set('CF-Access-Client-Secret', c.env.MODEL_WORKER_CF_ACCESS_CLIENT_SECRET);
  }

  let upstream: Response;
  try {
    upstream = await fetch(`${baseUrl}${proxyPath}`, {
      method: c.req.method,
      headers,
      body: requestBody ?? undefined,
    });
  } catch (error) {
    console.warn('[ModelsWorker] Model worker fetch failed:', error);
    return proxyError(503, 'model_worker_unreachable', 'Aglit model worker is unreachable.');
  }

  const responseHeaders = new Headers(upstream.headers);
  responseHeaders.set('x-aglit-dispatch-id', dispatchId);
  responseHeaders.set('x-aglit-model-worker', workerId);
  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders,
  });
};

export const createModelsWorker = (deps: ModelsWorkerDependencies) => {
  const app = new Hono<ModelsWorkerContext>();

  app.get('/*', deps.requireAuth, proxyModelRequest);
  app.post('/*', deps.requireAuth, proxyModelRequest);
  app.put('/*', deps.requireAuth, proxyModelRequest);
  app.patch('/*', deps.requireAuth, proxyModelRequest);
  app.delete('/*', deps.requireAuth, proxyModelRequest);

  return app;
};
