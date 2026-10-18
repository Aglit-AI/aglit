import { Hono } from 'hono';
import { removeUnsupportedInteractiveModelTools, takeModelBody } from './model-request-body';
export { removeUnsupportedInteractiveModelTools } from './model-request-body';
import { CODEX_REALTIME_PATH, createRealtimeCallBody } from './realtime-call';
import { OPENAI_CODEX_REALTIME_VOICES } from '@aglit-ai/types';
import {
  buildNativeBrowserDispatch, isNativeBrowserNamespace, NATIVE_BROWSER_SIGNATURE_VERSION,
  validNativeBrowserScope, validateNativeBrowserRequest, type NativeBrowserScope,
} from './native-browser-relay-contract';
import type { DeviceAuthResult } from './third-party-api/device-signature-auth';

import type { KVNamespace } from '@cloudflare/workers-types';
import type { Context, MiddlewareHandler } from 'hono';
import generatedEnterpriseWorkspaces from '../../../pipeline-app/data/generated-enterprise-workspaces.json';

type AuthenticatedUser = {
  id?: string;
  userId?: string;
  email?: string;
  deviceId?: string;
};

type ModelCompanyAllowlistRecord = {
  company: {
    id: string;
    name: string;
  };
  tier: 'demo' | 'business';
  modelAccountPoolId?: string;
  localModelAccountRequired?: boolean;
};

type ModelDemoAccountAllowlistRecord = ModelCompanyAllowlistRecord & {
  email: string;
  allowedCompanyIds?: string[];
  deviceIds?: string[];
};

type ModelUserAccountAllowlistRecord = ModelCompanyAllowlistRecord & {
  userId: string;
  email: string;
  enabled?: boolean;
};

type ModelDeviceAllowlistRecord = {
  deviceId: string;
  platform?: string;
  tags?: string[];
  companies?: ModelCompanyAllowlistRecord['company'][];
  demoAccounts?: string[];
  emailPatterns?: string[];
  modelAccountPoolId?: string;
  localModelAccountRequired?: boolean;
  enabled?: boolean;
};

type ModelsWorkerEnv = {
  MODEL_COMPANY_ALLOWLIST?: KVNamespace;
  MODEL_WORKER_BASE_URL?: string;
  MODEL_WORKER_RESOLVE_OVERRIDE?: string;
  MODEL_WORKER_CF_ACCESS_CLIENT_ID?: string;
  MODEL_WORKER_CF_ACCESS_CLIENT_SECRET?: string;
  AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY?: string;
  ENVIRONMENT?: string;
};

type ModelsWorkerVariables = {
  authenticatedUser?: AuthenticatedUser;
  managedDeviceAuth?: DeviceAuthResult;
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
const MODEL_WORKER_MAX_ATTEMPTS = 5;
// Retry only failures that indicate Cloudflare could not establish a usable
// origin connection. Do not replay 524 responses: the origin may already have
// accepted the POST, and replaying it can duplicate generation work and quota.
const TRANSIENT_MODEL_WORKER_STATUSES = new Set([502, 503, 521, 522, 523]);
const MODEL_WORKER_RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000] as const;
const MODEL_ALLOWLIST_CACHE_TTL_MS = 60_000;
const MODEL_ALLOWLIST_CACHE_MAX_ENTRIES = 256;

type ModelAllowlistCacheEntry = { value: unknown; cachedAt: number };
const modelAllowlistCache = new Map<string, ModelAllowlistCacheEntry>();

const readCachedAllowlistJson = async <T>(
  kv: KVNamespace | undefined,
  key: string
): Promise<T | null> => {
  const now = Date.now();
  const cached = modelAllowlistCache.get(key);
  if (cached && now - cached.cachedAt <= MODEL_ALLOWLIST_CACHE_TTL_MS) {
    return cached.value as T | null;
  }
  const value = kv ? await kv.get<T>(key, { type: 'json' }) : null;
  modelAllowlistCache.delete(key);
  modelAllowlistCache.set(key, { value, cachedAt: now });
  while (modelAllowlistCache.size > MODEL_ALLOWLIST_CACHE_MAX_ENTRIES) {
    const oldestKey = modelAllowlistCache.keys().next().value as string | undefined;
    if (!oldestKey) break;
    modelAllowlistCache.delete(oldestKey);
  }
  return value;
};

export const shouldRetryTransientModelWorkerAttempt = (
  method: string,
  attempt: number,
  maxAttempts: number,
  transient: boolean
): boolean =>
  Boolean(transient) && attempt < maxAttempts && (method === 'GET' || method === 'HEAD');

let workerIdentityPrivateKeyPromise: Promise<CryptoKey> | null = null;
let workerIdentityPrivateKeyMaterial: string | null = null;
type GeneratedWorkspaceCompany = {
  companyId?: string;
  companyName?: string;
};

type GeneratedWorkspaceEntry = {
  companyId?: string;
  isDemoComputer?: boolean;
};

export const isTransientModelWorkerResponse = async (response: Response): Promise<boolean> => {
  if (TRANSIENT_MODEL_WORKER_STATUSES.has(response.status)) return true;
  // Never consume a successful model stream before forwarding it. Waiting for
  // response.completed here stalls first-byte delivery and can trigger retries
  // while the origin has already generated (and charged for) the response.
  if (response.ok || !response.headers.get('content-type')?.includes('application/json')) {
    return false;
  }
  try {
    return /(?:"(?:error|code)"\s*:\s*"tunnel_unreachable"|\btunnel_unreachable\b)/i.test(
      await response.clone().text()
    );
  } catch {
    return false;
  }
};

const GENERATED_MODEL_ALLOWLIST = (() => {
  const companies = Array.isArray((generatedEnterpriseWorkspaces as any)?.companies)
    ? ((generatedEnterpriseWorkspaces as any).companies as GeneratedWorkspaceCompany[])
    : [];
  const workspaces = Array.isArray((generatedEnterpriseWorkspaces as any)?.workspaces)
    ? ((generatedEnterpriseWorkspaces as any).workspaces as GeneratedWorkspaceEntry[])
    : [];
  const demoCompanyIds = new Set(
    workspaces
      .filter(workspace => workspace && workspace.isDemoComputer)
      .map(workspace =>
        typeof workspace.companyId === 'string' ? workspace.companyId.trim().toLowerCase() : ''
      )
      .filter(Boolean)
  );
  const records = new Map<string, ModelCompanyAllowlistRecord>();
  for (const company of companies) {
    const companyId =
      typeof company?.companyId === 'string' ? company.companyId.trim().toLowerCase() : '';
    if (!companyId) {
      continue;
    }
    records.set(companyId, {
      company: {
        id: companyId,
        name:
          typeof company?.companyName === 'string' && company.companyName.trim().length > 0
            ? company.companyName.trim()
            : companyId,
      },
      tier: demoCompanyIds.has(companyId) ? 'demo' : 'business',
    });
  }
  return records;
})();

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

const normalizeModelAccountPoolId = (value: unknown): string | null =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim().toLowerCase() : null;

const resolveUserLocalAllowlist = async (
  c: Context<ModelsWorkerContext>,
  user: AuthenticatedUser
): Promise<ModelUserAccountAllowlistRecord | Response | null> => {
  const userId = user.userId ?? user.id;
  if (!userId || !user.email) return null;
  const record = await readCachedAllowlistJson<ModelUserAccountAllowlistRecord>(
    c.env.MODEL_COMPANY_ALLOWLIST,
    `model-user:${userId}`
  );
  if (!record) return null;
  if (
    record.enabled === false ||
    record.userId !== userId ||
    typeof record.email !== 'string' ||
    record.email.trim().toLowerCase() !== user.email.trim().toLowerCase() ||
    !record.company?.id ||
    !record.tier ||
    !record.localModelAccountRequired ||
    normalizeModelAccountPoolId(record.modelAccountPoolId) !== `local:${userId.toLowerCase()}`
  ) {
    return proxyError(
      403,
      'local_model_owner_unavailable',
      'Owner-scoped model access is unavailable.'
    );
  }
  return record;
};

const resolveAllowlistRecord = async (
  c: Context<ModelsWorkerContext>
): Promise<
  | {
      user: AuthenticatedUser;
      record: ModelCompanyAllowlistRecord;
      modelAccountPoolId: string;
    }
  | Response
> => {
  const user = c.get('authenticatedUser');
  if (!user) {
    return proxyError(
      401,
      'missing_authenticated_user',
      'Authenticated user identity is required.'
    );
  }
  const modelProxyDeviceId = user?.deviceId?.trim().toLowerCase();
  if (modelProxyDeviceId) {
    const deviceRecord = await readCachedAllowlistJson<ModelDeviceAllowlistRecord>(
      c.env.MODEL_COMPANY_ALLOWLIST,
      `device:${modelProxyDeviceId}`
    );
    const firstCompany = Array.isArray(deviceRecord?.companies)
      ? deviceRecord.companies.find(company => company?.id)
      : null;
    if (deviceRecord && deviceRecord.enabled !== false && firstCompany?.id) {
      const userLocalRecord = await resolveUserLocalAllowlist(c, user);
      if (userLocalRecord instanceof Response) return userLocalRecord;
      if (userLocalRecord) {
        if (!deviceRecord.companies?.some(company => company.id === userLocalRecord.company.id)) {
          return proxyError(
            403,
            'local_model_device_unavailable',
            'Device is not enabled for this owner.'
          );
        }
        return {
          user,
          record: userLocalRecord,
          modelAccountPoolId: normalizeModelAccountPoolId(userLocalRecord.modelAccountPoolId)!,
        };
      }
      const modelAccountPoolId =
        normalizeModelAccountPoolId(deviceRecord?.modelAccountPoolId) || 'default';
      return {
        user,
        modelAccountPoolId,
        record: {
          company: firstCompany,
          tier: 'demo',
          modelAccountPoolId,
          localModelAccountRequired: deviceRecord.localModelAccountRequired,
        },
      };
    }
    return proxyError(403, 'device_not_allowed', 'Device is not enabled for Aglit model proxy.');
  }
  if (!user?.email) {
    return proxyError(
      401,
      'missing_authenticated_user',
      'Authenticated user identity is required.'
    );
  }

  const domain = getEmailDomain(user.email);
  if (!domain) {
    return proxyError(403, 'invalid_company_domain', 'Authenticated user email is invalid.');
  }

  const normalizedEmail = user.email.trim().toLowerCase();

  const userLocalRecord = await resolveUserLocalAllowlist(c, user);
  if (userLocalRecord instanceof Response) return userLocalRecord;
  if (userLocalRecord) {
    return {
      user,
      record: userLocalRecord,
      modelAccountPoolId: normalizeModelAccountPoolId(userLocalRecord.modelAccountPoolId)!,
    };
  }

  const demoAccountRecord = await readCachedAllowlistJson<ModelDemoAccountAllowlistRecord>(
    c.env.MODEL_COMPANY_ALLOWLIST,
    `demo-account:${normalizedEmail}`
  );
  if (demoAccountRecord?.company?.id && demoAccountRecord?.tier) {
    return {
      user,
      record: demoAccountRecord,
      modelAccountPoolId:
        normalizeModelAccountPoolId(demoAccountRecord.modelAccountPoolId) || 'default',
    };
  }

  const record = await readCachedAllowlistJson<ModelCompanyAllowlistRecord>(
    c.env.MODEL_COMPANY_ALLOWLIST,
    `company:${domain}`
  );
  if (record?.company?.id && record?.tier) {
    return {
      user,
      record,
      modelAccountPoolId: normalizeModelAccountPoolId(record.modelAccountPoolId) || 'default',
    };
  }

  const generatedRecord = GENERATED_MODEL_ALLOWLIST.get(domain);
  if (generatedRecord) {
    console.log('[ModelsWorker] Using generated workspace allowlist fallback', {
      email: normalizedEmail,
      domain,
      tier: generatedRecord.tier,
    });
    return { user, record: generatedRecord, modelAccountPoolId: 'default' };
  }

  return proxyError(403, 'company_not_allowed', 'Company is not enabled for Aglit model proxy.');
};

const buildCanonicalDispatch = (params: {
  method: string;
  path: string;
  timestamp: string;
  nonce: string;
  workerId: string;
  bodySha256: string;
  localOwnerId?: string;
  localPoolId?: string;
}) =>
  [
    `method=${params.method.toUpperCase()}`,
    `path=${params.path}`,
    `timestamp=${params.timestamp}`,
    `nonce=${params.nonce}`,
    `workerId=${params.workerId}`,
    `bodySha256=${params.bodySha256}`,
    ...(params.localOwnerId !== undefined
      ? [
          `localOwnerId=${JSON.stringify(params.localOwnerId)}`,
          `localPoolId=${JSON.stringify(params.localPoolId)}`,
        ]
      : []),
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

export const resolveProxyPath = (requestUrl: string, method: string): string => {
  const url = new URL(requestUrl);
  const prefix = '/api/models';
  const suffix = url.pathname.startsWith(prefix) ? url.pathname.slice(prefix.length) : url.pathname;
  // Running Codex signers historically rewrote the native catalog to /v1/models.
  // Its explicit client_version identifies the native discovery protocol; preserve
  // that contract without changing ordinary OpenAI model-list requests.
  if (
    method === 'GET' &&
    suffix === '/v1/models' &&
    url.searchParams.get('client_version')?.trim()
  ) {
    return `/backend-api/codex/models${url.search}`;
  }
  return `${suffix || '/'}${url.search}`;
};


const proxyModelRequest = async (c: Context<ModelsWorkerContext>) => {
  const allowlist = await resolveAllowlistRecord(c);
  if (allowlist instanceof Response) {
    return allowlist;
  }

  const isRealtimeCall =
    c.req.method === 'POST' && new URL(c.req.url).pathname === '/api/models/voice/realtime';
  const proxyPath = isRealtimeCall
    ? CODEX_REALTIME_PATH
    : resolveProxyPath(c.req.url, c.req.method);
  const nativeUrl = new URL(proxyPath, 'https://model-proxy.invalid');
  const nativeBrowser = isNativeBrowserNamespace(nativeUrl.pathname);
  let nativeScope: NativeBrowserScope | undefined;
  if (nativeBrowser) {
    if (!validateNativeBrowserRequest(c.req.method, nativeUrl) ||
        (c.req.header('content-length') && c.req.header('content-length') !== '0') ||
        c.req.header('transfer-encoding')) {
      return proxyError(400, 'invalid_native_browser_request', 'Unsupported native browser input.');
    }
    const device = c.get('managedDeviceAuth');
    // A legacy bearer token's claimed deviceId is not a verified device identity.
    if (!device?.ok || !device.ownerUserId ||
        device.deviceId !== allowlist.user.deviceId ||
        device.ownerUserId !== (allowlist.user.userId ?? allowlist.user.id)) {
      return proxyError(403, 'native_browser_device_required', 'A verified registered device is required.');
    }
    nativeScope = {
      deviceId: device.deviceId, ownerId: device.ownerUserId,
      poolId: allowlist.modelAccountPoolId,
      sessionId: c.req.header('x-aglit-session-id') ?? '',
    };
    if (!validNativeBrowserScope(nativeScope)) {
      return proxyError(400, 'invalid_native_browser_scope', 'Native browser context is unavailable.');
    }
  }
  const loggedProxyPath = nativeBrowser ? nativeUrl.pathname : proxyPath;
  // Quota-free authenticated POST used by managed device installers to prove
  // that the public origin dispatches model routes to Worker code instead of
  // letting the SPA asset layer answer GET with HTML and reject POST with 405.
  if (c.req.method === 'POST' && proxyPath === '/v1/preflight') {
    return new Response(null, {
      status: 204,
      headers: { 'x-aglit-model-gateway-preflight': 'ready' },
    });
  }

  const baseUrl = c.env.MODEL_WORKER_BASE_URL?.trim().replace(/\/+$/, '');
  const workerIdentityPrivateKey = c.env.AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY?.trim();
  if (!baseUrl) {
    return proxyError(503, 'model_worker_unavailable', 'Aglit model worker is not configured.');
  }

  const dispatchId = crypto.randomUUID();
  let rawRequestBody =
    c.req.method === 'GET' || c.req.method === 'HEAD' ? null : await takeModelBody(c.req.raw);
  // Codex exec cannot service its native request_user_input action, and advertising it causes
  // delegated/background turns to hang after the model selects it. Aglit uses the audited
  // p1_system request_clarification flow instead, so remove only this unsupported native tool
  // before hashing, signing, and forwarding the exact sanitized body.
  let requestBody = removeUnsupportedInteractiveModelTools(rawRequestBody, proxyPath);
  if (isRealtimeCall) {
    try {
      requestBody = createRealtimeCallBody(
        JSON.parse(new TextDecoder().decode(rawRequestBody ?? new ArrayBuffer(0))),
        OPENAI_CODEX_REALTIME_VOICES
      );
    } catch {
      return proxyError(400, 'invalid_voice_offer', 'A valid audio WebRTC offer is required.');
    }
  }
  // Do not retain an unsanitized duplicate while inference streams.
  rawRequestBody = null;
  const bodySha256 = await sha256Hex(requestBody ?? '');
  const timestamp = new Date().toISOString();
  const nonce = crypto.randomUUID();
  const workerId = 'mike';

  const headers = stripHopByHopHeaders(c.req.raw.headers);
  if (isRealtimeCall) {
    headers.set('Content-Type', 'application/json');
    headers.set('OpenAI-Alpha', 'quicksilver=v2');
    headers.set('Thread-Id', crypto.randomUUID());
    headers.set('originator', 'Codex Desktop');
  }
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
  headers.set('x-aglit-model-account-pool-id', allowlist.modelAccountPoolId);
  if (nativeScope) {
    headers.set('x-aglit-device-id', nativeScope.deviceId);
    headers.set('x-aglit-authenticated-user-id', nativeScope.ownerId);
    headers.set('x-aglit-session-id', nativeScope.sessionId);
  }
  if (
    allowlist.record.localModelAccountRequired &&
    allowlist.modelAccountPoolId !==
      `local:${(allowlist.user.userId ?? allowlist.user.id ?? '').toLowerCase()}`
  ) {
    return proxyError(403, 'local_model_pool_unavailable', 'Owner-scoped model pool is required.');
  }
  const localOwnerId = allowlist.modelAccountPoolId.startsWith('local:')
    ? (allowlist.user.userId ?? allowlist.user.id ?? '')
    : undefined;
  if (localOwnerId !== undefined && !localOwnerId) {
    return proxyError(
      403,
      'local_model_owner_unavailable',
      'A local model account owner is required.'
    );
  }
  const canonicalDispatch = nativeScope ? buildNativeBrowserDispatch({
    ...nativeScope, method: c.req.method, path: proxyPath,
    timestamp, nonce, workerId, bodySha256,
  }) : buildCanonicalDispatch({
    method: c.req.method,
    path: proxyPath,
    timestamp,
    nonce,
    workerId,
    bodySha256,
    localOwnerId,
    localPoolId: localOwnerId !== undefined ? allowlist.modelAccountPoolId : undefined,
  });
  if (workerIdentityPrivateKey) {
    const signature = await signDispatchWithWorkerIdentity(
      workerIdentityPrivateKey,
      canonicalDispatch
    );
    headers.set(
      'x-aglit-signature-version',
      nativeScope ? NATIVE_BROWSER_SIGNATURE_VERSION : localOwnerId !== undefined ? 'v2' : WORKER_IDENTITY_VERSION
    );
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

  const upstreamUrl = `${baseUrl}${proxyPath}`;
  const sanitizedBaseUrl = (() => {
    try {
      return new URL(baseUrl).origin;
    } catch {
      return baseUrl;
    }
  })();
  console.log('[ModelsWorker] Dispatching model request', {
    dispatchId,
    // Join the local signer attempt to this Worker dispatch without logging auth.
    signedRequestNonce:
      /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(c.req.header('x-aglit-request-nonce') ?? '')
        ? c.req.header('x-aglit-request-nonce')
        : null,
    method: c.req.method,
    proxyPath: loggedProxyPath,
    upstreamOrigin: sanitizedBaseUrl,
    requestBodyBytes: requestBody?.byteLength ?? 0,
    responsesTransport:
      c.req.header('x-aglit-responses-transport') === 'delta-v1' ? 'delta-v1' : 'full',
    hasCfAccessClientId: Boolean(c.env.MODEL_WORKER_CF_ACCESS_CLIENT_ID),
    companyId: allowlist.record.company.id,
    companyTier: allowlist.record.tier,
    modelAccountPoolId: allowlist.modelAccountPoolId,
    userEmail: allowlist.user.email ?? null,
  });

  let upstream: Response | null = null;
  let lastFetchError: unknown = null;
  for (let attempt = 1; attempt <= MODEL_WORKER_MAX_ATTEMPTS; attempt += 1) {
    const attemptStartedAt = Date.now();
    try {
      const resolveOverride = c.env.MODEL_WORKER_RESOLVE_OVERRIDE?.trim() || undefined;
      upstream = await fetch(upstreamUrl, {
        method: c.req.method,
        headers,
        body: requestBody ?? undefined,
        ...(nativeBrowser ? { redirect: 'manual' as const, signal: AbortSignal.timeout(15_000) } : {}),
        ...(resolveOverride ? { cf: { resolveOverride } } : {}),
      });
      // POSTs are never replayed. Release the payload when the origin accepts it.
      requestBody = null;
      console.log('[ModelsWorker] Model worker response', {
        dispatchId,
        attempt,
        status: upstream.status,
        statusText: upstream.statusText,
        elapsedMs: Date.now() - attemptStartedAt,
        hasResolveOverride: Boolean(resolveOverride),
      });
      const transientResponse = nativeBrowser ? false : await isTransientModelWorkerResponse(upstream);
      if (
        nativeBrowser ||
        !shouldRetryTransientModelWorkerAttempt(
          c.req.method,
          attempt,
          MODEL_WORKER_MAX_ATTEMPTS,
          transientResponse
        )
      ) {
        break;
      }
      console.warn('[ModelsWorker] Retrying transient model worker response', {
        dispatchId,
        attempt,
        status: upstream.status,
        proxyPath: loggedProxyPath,
      });
      await new Promise(resolve =>
        setTimeout(resolve, MODEL_WORKER_RETRY_DELAYS_MS[attempt - 1] ?? 8_000)
      );
      upstream = null;
    } catch (error) {
      lastFetchError = error;
      console.warn('[ModelsWorker] Model worker fetch failed', {
        dispatchId,
        attempt,
        upstreamOrigin: sanitizedBaseUrl,
        proxyPath: loggedProxyPath,
        elapsedMs: Date.now() - attemptStartedAt,
        error: nativeBrowser ? 'native_browser_upstream_unavailable' :
          error instanceof Error
            ? {
                name: error.name,
                message: error.message,
                stack: error.stack?.split('\n').slice(0, 4).join('\n') ?? null,
              }
            : String(error),
      });
      if (
        nativeBrowser ||
        !shouldRetryTransientModelWorkerAttempt(
          c.req.method,
          attempt,
          MODEL_WORKER_MAX_ATTEMPTS,
          true
        )
      ) {
        return proxyError(503, 'model_worker_unreachable', 'Aglit model worker is unreachable.');
      }
      await new Promise(resolve =>
        setTimeout(resolve, MODEL_WORKER_RETRY_DELAYS_MS[attempt - 1] ?? 8_000)
      );
    }
  }

  if (!upstream) {
    console.warn('[ModelsWorker] Exhausted model worker retries without response', {
      dispatchId,
      upstreamOrigin: sanitizedBaseUrl,
      proxyPath: loggedProxyPath,
      lastFetchError: nativeBrowser ? 'native_browser_upstream_unavailable' :
        lastFetchError instanceof Error
          ? { name: lastFetchError.name, message: lastFetchError.message }
          : String(lastFetchError),
    });
    return proxyError(503, 'model_worker_unreachable', 'Aglit model worker is unreachable.');
  }

  if (isRealtimeCall) {
    if (!upstream.ok) {
      await upstream.body?.cancel();
      return proxyError(
        upstream.status === 429 ? 429 : 503,
        'voice_call_unavailable',
        'Voice could not connect. Please try again.'
      );
    }
    const sdp = await upstream.text();
    if (!sdp.startsWith('v=0')) {
      return proxyError(
        503,
        'invalid_voice_answer',
        'Voice returned an invalid connection answer.'
      );
    }
    return c.json({ sdp }, 200, { 'Cache-Control': 'no-store' });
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

  app.post('/voice/realtime', deps.requireAuth, proxyModelRequest);
  app.get('/backend-api/aura/identity', deps.requireAuth, proxyModelRequest);
  app.get('/backend-api/aura/site_status', deps.requireAuth, proxyModelRequest);
  app.get('/*', deps.requireAuth, proxyModelRequest);
  app.post('/*', deps.requireAuth, proxyModelRequest);
  app.put('/*', deps.requireAuth, proxyModelRequest);
  app.patch('/*', deps.requireAuth, proxyModelRequest);
  app.delete('/*', deps.requireAuth, proxyModelRequest);

  return app;
};
