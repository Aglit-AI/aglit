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
import { teamsForDevice } from './team-access-catalog';
import { teamEnrollmentOwner } from './team-access-catalog-shared';
import { authorizedDevicesInTeam } from './remote-access/team-device-access';
import type { ComputerIdentityEnv } from './computer-identity';
import { fetchDeviceRequest } from './remote-access/private-device-transport';

import type { KVNamespace } from '@cloudflare/workers-types';
import type { Context, MiddlewareHandler } from 'hono';

type AuthenticatedUser = {
  id?: string;
  userId?: string;
  email?: string;
  deviceId?: string;
};

type ModelAccountSettings = {
  company: {
    id: string;
    name: string;
  };
  tier: 'demo' | 'business';
  modelAccountPoolId?: string;
  localModelAccountRequired?: boolean;
};

type ModelUserAccountRecord = ModelAccountSettings & {
  userId: string;
  enabled?: boolean;
};

/**
 * Aglit Account Pool grant for one team (`model-team:<teamId>` in MODEL_COMPANY_ALLOWLIST).
 * Written only by an Aglit operator. Provider credentials never leave the pool host:
 * the team's devices receive inference responses, not OAuth tokens or API keys.
 */
type TeamPoolModelProvider = 'codex' | 'claude' | 'gemini' | 'grok';

type ModelTeamPoolRecord = {
  teamId: string;
  /** Exactly one: a model-proxy-service pool id, or the enrolled computer that hosts the pool. */
  poolId?: string;
  poolDeviceId?: string;
  tier: 'demo' | 'business';
  enabled?: boolean;
  models: string[] | 'hosted';
  modelProviders?: Record<string, TeamPoolModelProvider>;
  dailyTokenLimit: number;
  /**
   * Pool-device grants only: sign the requesting computer's verified owner email into each
   * dispatch (team-v2) so the pool host records usage per user. Hosts on builds before
   * team-v2 reject it, so enable this only once the pool host runs a build that accepts it.
   */
  attributeUsers?: boolean;
  /** Optional rolling 24-hour token cap per attributed user (requires attributeUsers). */
  userDailyTokenLimit?: number;
};

type TeamPoolAccess = {
  teamId: string;
  teamName: string;
  deviceId: string;
  poolId: string;
  poolDeviceId?: string;
  models: string[];
  modelProviders?: ModelTeamPoolRecord['modelProviders'];
  claudeCodeModels?: Set<string>;
  dailyTokenLimit: number;
  /** Set only for pool-device grants with attributeUsers; signed into team-v2 dispatches. */
  user?: { email: string; dailyTokenLimit: number | null };
};

/** Path on the pool device's remote API; see desktop middleware/team-model-pool-host.ts. */
const TEAM_POOL_DEVICE_ROUTE = '/remote-access/api/models/team-pool/responses';
const TEAM_POOL_CATALOG_ROUTE = '/remote-access/api/models/team-pool/catalog';
const DEVICE_ID_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

type ModelsWorkerEnv = ComputerIdentityEnv & {
  MODEL_COMPANY_ALLOWLIST?: KVNamespace;
  MODEL_WORKER_BASE_URL?: string;
  MODEL_WORKER_RESOLVE_OVERRIDE?: string;
  MODEL_WORKER_CF_ACCESS_CLIENT_ID?: string;
  MODEL_WORKER_CF_ACCESS_CLIENT_SECRET?: string;
  AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY?: string;
  ENVIRONMENT?: string;
  AGLIT_DEPLOYMENT_MODE?: string;
  /** Self-hosted only: operator team grants from the private server configuration. */
  MODEL_TEAM_POOL_GRANTS?: string;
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
const TEAM_POOL_SIGNATURE_VERSION = 'team-v1';
const TEAM_POOL_USER_SIGNATURE_VERSION = 'team-v2';
const TEAM_POOL_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const TEAM_POOL_MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const TEAM_POOL_METADATA_PATH = '/team-pool';
const MODEL_WORKER_MAX_ATTEMPTS = 5;
// Retry only failures that indicate Cloudflare could not establish a usable
// origin connection. Do not replay 524 responses: the origin may already have
// accepted the POST, and replaying it can duplicate generation work and quota.
const TRANSIENT_MODEL_WORKER_STATUSES = new Set([502, 503, 521, 522, 523]);
const MODEL_WORKER_RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000] as const;
export const shouldRetryTransientModelWorkerAttempt = (
  method: string,
  attempt: number,
  maxAttempts: number,
  transient: boolean
): boolean =>
  Boolean(transient) && attempt < maxAttempts && (method === 'GET' || method === 'HEAD');

let workerIdentityPrivateKeyPromise: Promise<CryptoKey> | null = null;
let workerIdentityPrivateKeyMaterial: string | null = null;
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

const normalizeModelAccountPoolId = (value: unknown): string | null =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim().toLowerCase() : null;

const configuredTeamPoolGrant = (env: ModelsWorkerEnv, teamId: string): ModelTeamPoolRecord | null => {
  if (env.AGLIT_DEPLOYMENT_MODE !== 'self-hosted' || !env.MODEL_TEAM_POOL_GRANTS) return null;
  try {
    const grants = JSON.parse(env.MODEL_TEAM_POOL_GRANTS) as ModelTeamPoolRecord[];
    return Array.isArray(grants) ? grants.find(grant => grant?.teamId === teamId) ?? null : null;
  } catch {
    return null;
  }
};

const validTeamPoolRecord = (record: ModelTeamPoolRecord | null | undefined, teamId: string): record is ModelTeamPoolRecord =>
  Boolean(record) && record!.teamId === teamId && record!.enabled !== false &&
  ['demo', 'business'].includes(record!.tier) &&
  (record!.poolDeviceId === undefined
    ? typeof record!.poolId === 'string' && TEAM_POOL_ID_PATTERN.test(record!.poolId) &&
      record!.poolId !== 'default' && !record!.poolId.startsWith('local') && !record!.poolId.startsWith('device')
    : record!.poolId === undefined && typeof record!.poolDeviceId === 'string' && DEVICE_ID_PATTERN.test(record!.poolDeviceId)) &&
  (record!.models === 'hosted' ? Boolean(record!.poolDeviceId) && record!.modelProviders === undefined :
    Array.isArray(record!.models) && record!.models.length > 0 && record!.models.length <= 32 &&
    record!.models.every(model => typeof model === 'string' && TEAM_POOL_MODEL_PATTERN.test(model))) &&
  Number.isSafeInteger(record!.dailyTokenLimit) && record!.dailyTokenLimit > 0 &&
  (record!.attributeUsers === undefined || typeof record!.attributeUsers === 'boolean') &&
  (record!.userDailyTokenLimit === undefined || record!.attributeUsers === true && record!.poolDeviceId !== undefined &&
    Number.isSafeInteger(record!.userDailyTokenLimit) && record!.userDailyTokenLimit > 0);

/**
 * Device key -> team -> Aglit Account Pool. Only a request signed by the device's enrolled key
 * qualifies, and membership is re-read for every request so removing the device from its team,
 * revoking its key or deleting/disabling the team grant stops the next request.
 * Returns undefined when the device has no team grant; the account path then applies unchanged.
 */
const resolveTeamPoolAccess = async (
  c: Context<ModelsWorkerContext>
): Promise<TeamPoolAccess | Response | undefined> => {
  const user = c.get('authenticatedUser');
  const proof = c.get('managedDeviceAuth');
  if (!user?.deviceId || !proof?.ok || proof.deviceId !== user.deviceId || !proof.ownerUserId ||
      !proof.ownerEmail || proof.ownerUserId !== (user.userId ?? user.id)) return undefined;
  const kv = c.env.MODEL_COMPANY_ALLOWLIST;
  if (!kv) return undefined;
  let teams: Awaited<ReturnType<typeof teamsForDevice>>;
  try {
    teams = await teamsForDevice(c.env as never, proof.deviceId);
  } catch {
    return proxyError(503, 'team_pool_unavailable', 'Team membership is temporarily unavailable.', { fallbackAllowed: false });
  }
  // A computer can sit in more than one team (a personal team plus a managed one, or a stale placement).
  // Only teams its verified owner enrolled it into count, and the pool applies when exactly one of them
  // holds a grant, so an extra team never silently takes the granted models away.
  const eligible = teams.filter(team =>
    teamEnrollmentOwner(team, proof.deviceId) === proof.ownerUserId && team.deviceIds.includes(proof.deviceId));
  const granted: { team: (typeof teams)[number]; record: ModelTeamPoolRecord }[] = [];
  for (const team of eligible) {
    const record = await kv.get<ModelTeamPoolRecord>(`model-team:${team.teamId}`, { type: 'json', cacheTtlBypass: true } as any) ??
      configuredTeamPoolGrant(c.env, team.teamId);
    if (record) granted.push({ team, record });
  }
  if (granted.length !== 1) {
    // Logged so an empty team model picker can be traced to its cause without a device log.
    if (teams.length) console.log('[ModelsWorker] Team pool not applied', {
      deviceId: proof.deviceId, teams: teams.length, eligibleTeams: eligible.length, grantedTeams: granted.length,
    });
    return undefined;
  }
  const [{ team, record }] = granted;
  if (!validTeamPoolRecord(record, team.teamId))
    return proxyError(403, 'team_pool_unavailable', 'The Aglit Account Pool is not enabled for this team.', { fallbackAllowed: false });
  let allowed: Set<string>;
  try {
    allowed = await authorizedDevicesInTeam(c.env as never, team, [proof.deviceId], proof.ownerEmail);
  } catch {
    return proxyError(503, 'team_pool_unavailable', 'Team membership is temporarily unavailable.', { fallbackAllowed: false });
  }
  if (!allowed.has(proof.deviceId))
    return proxyError(403, 'team_device_unavailable', 'This computer is not a current member of the team.', { fallbackAllowed: false });
  const access: TeamPoolAccess = {
    teamId: team.teamId, teamName: team.teamName, deviceId: proof.deviceId,
    poolId: record.poolDeviceId ? `device:${record.poolDeviceId}` : record.poolId!,
    ...(record.poolDeviceId ? { poolDeviceId: record.poolDeviceId } : {}),
    models: Array.isArray(record.models) ? [...record.models] : [], dailyTokenLimit: record.dailyTokenLimit,
    modelProviders: record.modelProviders,
    // The device key proves the computer and its enrolled owner; that verified owner is the attributed user.
    ...(record.poolDeviceId && record.attributeUsers === true
      ? { user: { email: proof.ownerEmail.trim().toLowerCase(), dailyTokenLimit: record.userDailyTokenLimit ?? null } }
      : {}),
  };
  if (record.models === 'hosted' && record.poolDeviceId) {
    const unavailable = () => proxyError(503, 'team_pool_catalog_unavailable', 'The hosting computer did not return a usable model catalog.', { fallbackAllowed: false });
    const body = new TextEncoder().encode(JSON.stringify({ catalog: 'hosted' })).buffer;
    const host = { ...access, poolDeviceId: record.poolDeviceId };
    let response = await dispatchToPoolDevice(c, host, body, 'catalog');
    if ([502, 503, 504].includes(response.status) && !response.headers.has('retry-after') && !c.req.raw.signal.aborted) {
      console.warn('[ModelsWorker] Retrying hosted catalog read', { status: response.status, dispatchId: response.headers.get('x-aglit-dispatch-id') });
      await response.body?.cancel();
      await new Promise(resolve => setTimeout(resolve, 5_000));
      c.req.raw.signal.throwIfAborted();
      response = await dispatchToPoolDevice(c, host, body, 'catalog');
    }
    if (!response.ok) {
      console.warn('[ModelsWorker] Hosted catalog read failed', { status: response.status, dispatchId: response.headers.get('x-aglit-dispatch-id') });
      await response.body?.cancel();
      const failure = proxyError(response.status === 429 ? 429 : 503, 'team_pool_catalog_unavailable',
        `The hosting computer could not complete the model catalog lookup (HTTP ${response.status}).`, { fallbackAllowed: false });
      const retryAfter = response.headers.get('retry-after');
      if (retryAfter) failure.headers.set('Retry-After', retryAfter);
      return failure;
    }
    try {
      const { models } = await response.json() as { models: { id: string; provider: TeamPoolModelProvider; claudeCode?: boolean }[] };
      if (!Array.isArray(models) || !models.length || models.length > 512 || models.some(model =>
        typeof model?.id !== 'string' || !TEAM_POOL_MODEL_PATTERN.test(model.id) ||
        !['codex', 'claude', 'gemini', 'grok'].includes(model.provider) || (model.claudeCode && model.provider !== 'claude')) ||
        new Set(models.map(model => model.id)).size !== models.length) return unavailable();
      access.models = models.map(model => model.id);
      access.modelProviders = Object.fromEntries(models.map(model => [model.id, model.provider]));
      access.claudeCodeModels = new Set(models.filter(model => model.claudeCode === true).map(model => model.id));
    } catch { return unavailable(); }
  }
  return access;
};

/**
 * Forward one team inference request to the computer that hosts the team's pool, over the
 * existing private device transport. The pool device verifies this team-v1 signature,
 * requires its owner's opt-in for the team, and runs the request with its own connection.
 */
const dispatchToPoolDevice = async (
  c: Context<ModelsWorkerContext>,
  team: TeamPoolAccess & { poolDeviceId: string },
  requestBody: ArrayBuffer | null,
  operation: 'responses' | 'catalog' = 'responses'
): Promise<Response> => {
  const privateKey = c.env.AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY?.trim();
  if (!privateKey || !requestBody) {
    return proxyError(503, 'team_pool_unavailable', 'Aglit Account Pool signing is not configured.', { fallbackAllowed: false });
  }
  const route = operation === 'catalog' ? TEAM_POOL_CATALOG_ROUTE : TEAM_POOL_DEVICE_ROUTE;
  const timestamp = new Date().toISOString();
  const nonce = crypto.randomUUID();
  const workerId = 'aglit-account-pool';
  const bodySha256 = await sha256Hex(requestBody);
  const signature = await signDispatchWithWorkerIdentity(privateKey, buildCanonicalDispatch({
    method: 'POST', path: route, timestamp, nonce, workerId, bodySha256, team,
  }));
  const headers = new Headers({
    'content-type': 'application/json',
    accept: c.req.header('accept') ?? 'text/event-stream',
    'x-aglit-worker-id': workerId,
    'x-aglit-request-timestamp': timestamp,
    'x-aglit-request-nonce': nonce,
    'x-aglit-signed-path': route,
    'x-aglit-body-sha256': bodySha256,
    'x-aglit-signature-version': team.user ? TEAM_POOL_USER_SIGNATURE_VERSION : TEAM_POOL_SIGNATURE_VERSION,
    'x-aglit-signature-algorithm': WORKER_IDENTITY_ALGORITHM,
    'x-aglit-request-signature': signature,
    'x-aglit-team-id': team.teamId,
    'x-aglit-team-device-id': team.deviceId,
    'x-aglit-model-account-pool-id': team.poolId,
    'x-aglit-team-daily-token-limit': String(team.dailyTokenLimit),
    ...(team.user ? {
      'x-aglit-team-user-email': team.user.email,
      ...(team.user.dailyTokenLimit !== null ? { 'x-aglit-team-user-daily-token-limit': String(team.user.dailyTokenLimit) } : {}),
    } : {}),
  });
  const dispatchId = crypto.randomUUID();
  const measurementId = operation === 'responses'
    ? await sha256Hex(new TextEncoder().encode(nonce).buffer) : undefined;
  if (measurementId) {
    console.info('[Model pool dispatch measurement]', { measurementId, phase: 'start' });
  }
  console.log('[ModelsWorker] Dispatching team pool request to pool device', {
    dispatchId, teamId: team.teamId, teamDeviceId: team.deviceId, poolDeviceId: team.poolDeviceId,
    userEmail: team.user?.email ?? null, requestBodyBytes: requestBody.byteLength,
  });
  let upstream: Response;
  try {
    upstream = await fetchDeviceRequest(c.env as never, team.poolDeviceId,
      new Request(`https://pool-device.invalid${route}`, { method: 'POST', headers, body: requestBody }));
  } catch {
    if (measurementId) {
      console.info('[Model pool dispatch measurement]', { measurementId, phase: 'end', outcome: 'relay_error', status: 503 });
    }
    return proxyError(503, 'team_pool_device_unreachable', 'The Aglit Account Pool computer is unreachable.', { fallbackAllowed: false });
  }
  if (measurementId) {
    console.info('[Model pool dispatch measurement]', { measurementId, phase: 'end', outcome: 'relay_response', status: upstream.status });
  }
  const responseHeaders = new Headers();
  for (const name of ['content-type', 'retry-after', 'cache-control']) {
    const value = upstream.headers.get(name);
    if (value) responseHeaders.set(name, value);
  }
  responseHeaders.set('x-aglit-dispatch-id', dispatchId);
  return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: responseHeaders });
};

/** Team pools serve Responses inference and the model list only: no status, voice or browser relay. */
const teamPoolPathAllowed = (method: string, proxyPath: string): boolean => {
  const pathname = new URL(proxyPath, 'https://model-proxy.invalid').pathname;
  return (method === 'POST' && (pathname === '/v1/responses' || pathname === '/backend-api/codex/responses')) ||
    (method === 'GET' && (pathname === '/v1/models' || pathname === '/backend-api/codex/models'));
};

const requestedModelId = (body: ArrayBuffer | null): string | null => {
  if (!body) return null;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(body)) as { model?: unknown };
    return typeof parsed.model === 'string' ? parsed.model : null;
  } catch {
    return null;
  }
};

/** Model-provider access belongs to the verified account, without domain/email/device grants. */
const resolveAccountModelAccess = async (
  c: Context<ModelsWorkerContext>
): Promise<{ user: AuthenticatedUser; record: ModelUserAccountRecord; modelAccountPoolId: string } | Response> => {
  const user = c.get('authenticatedUser');
  const userId = user?.userId ?? user?.id;
  if (!user || !userId || !user.email) return proxyError(401, 'missing_authenticated_user', 'Authenticated account required.');
  if (user.deviceId) {
    const proof = c.get('managedDeviceAuth');
    if (!proof?.ok || proof.deviceId !== user.deviceId || proof.ownerUserId !== userId)
      return proxyError(403, 'verified_computer_required', 'An account-enrolled computer is required.');
  }
  const record = await c.env.MODEL_COMPANY_ALLOWLIST?.get<ModelUserAccountRecord>(
    `model-user:${userId}`, { type: 'json', cacheTtlBypass: true } as any);
  const modelAccountPoolId = normalizeModelAccountPoolId(record?.modelAccountPoolId);
  if (!record || record.enabled === false || record.userId !== userId || !record.company?.id ||
      !['demo', 'business'].includes(record.tier) || typeof record.localModelAccountRequired !== 'boolean' ||
      !modelAccountPoolId || (record.localModelAccountRequired && modelAccountPoolId !== `local:${userId.toLowerCase()}`))
    return proxyError(403, 'local_model_owner_unavailable', 'Connect a model account for this Aglit account.');
  return { user, record, modelAccountPoolId };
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
  team?: TeamPoolAccess;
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
    ...(params.team
      ? [
          `teamId=${JSON.stringify(params.team.teamId)}`,
          `teamPoolId=${JSON.stringify(params.team.poolId)}`,
          `teamDeviceId=${JSON.stringify(params.team.deviceId)}`,
          `teamDailyTokenLimit=${JSON.stringify(params.team.dailyTokenLimit)}`,
          ...(params.team.user
            ? [
                `teamUserEmail=${JSON.stringify(params.team.user.email)}`,
                `teamUserDailyTokenLimit=${JSON.stringify(params.team.user.dailyTokenLimit)}`,
              ]
            : []),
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
    // The model origin is a new ingress hop, including for a self-hosted gateway.
    'cdn-loop',
    'cf-connecting-ip',
    'cf-connecting-ipv6',
    'cf-ipcountry',
    'cf-ray',
    'cf-visitor',
    'cf-worker',
    'forwarded',
    'true-client-ip',
    'x-forwarded-for',
    'x-forwarded-host',
    'x-forwarded-proto',
    'x-real-ip',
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
  const teamPool = await resolveTeamPoolAccess(c);
  if (teamPool instanceof Response) return teamPool;
  const requestedPath = resolveProxyPath(c.req.url, c.req.method);
  const explicitPool = requestedPath === TEAM_POOL_METADATA_PATH;
  if (explicitPool && !teamPool) {
    return proxyError(403, 'team_pool_unavailable', 'This computer has no active team pool grant.', { fallbackAllowed: false });
  }
  if (teamPool && c.req.method === 'GET' && explicitPool) {
    // Catalog metadata only. It names the pool and models; it never contains a credential.
    return c.json({
      object: 'aglit.team_model_pool', name: 'Aglit Account Pool',
      team: { id: teamPool.teamId, name: 'Managed Team' },
      pool: teamPool.poolId, daily_token_limit: teamPool.dailyTokenLimit,
      models: teamPool.models.map(id => {
        const provider = teamPool.modelProviders?.[id];
        return { id, provider: provider === 'claude' || provider === 'gemini' || provider === 'grok' ? provider : 'codex',
          ...(teamPool.claudeCodeModels?.has(id) ? { claudeCode: true } : {}) };
      }),
    }, 200, { 'Cache-Control': 'no-store', Allow: 'GET, POST' });
  }
  const allowlist: Awaited<ReturnType<typeof resolveAccountModelAccess>> = teamPool
    ? {
        user: c.get('authenticatedUser')!,
        modelAccountPoolId: teamPool.poolId,
        record: {
          userId: c.get('authenticatedUser')?.userId ?? c.get('authenticatedUser')?.id ?? '',
          company: { id: teamPool.teamId, name: teamPool.teamName },
          tier: 'demo',
          modelAccountPoolId: teamPool.poolId,
          localModelAccountRequired: false,
        },
      }
    : await resolveAccountModelAccess(c);
  if (allowlist instanceof Response) {
    return allowlist;
  }
  const upstreamPath = explicitPool && c.req.method === 'POST' ? '/v1/responses' : requestedPath;
  if (teamPool && !teamPoolPathAllowed(c.req.method, upstreamPath)) {
    return proxyError(404, 'team_pool_route_unavailable', 'This route is not available for the Aglit Account Pool.', { fallbackAllowed: false });
  }

  const isRealtimeCall =
    c.req.method === 'POST' && new URL(c.req.url).pathname === '/api/models/voice/realtime';
  const proxyPath = isRealtimeCall
    ? CODEX_REALTIME_PATH
    : upstreamPath;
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
  // Pool-device grants reach the hosting computer over the device transport, not MODEL_WORKER_BASE_URL.
  if (!baseUrl && !teamPool?.poolDeviceId) {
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
  if (teamPool && c.req.method === 'POST') {
    const model = requestedModelId(requestBody);
    if (!model || !teamPool.models.includes(model)) {
      return proxyError(403, 'team_pool_model_unavailable', 'This model is not in the team\'s Aglit Account Pool.', { fallbackAllowed: false });
    }
  }
  if (teamPool?.poolDeviceId) {
    const poolPath = new URL(proxyPath, 'https://model-proxy.invalid');
    if (c.req.method === 'GET') {
      if (poolPath.pathname === '/backend-api/codex/models') {
        const clientVersion = poolPath.searchParams.get('client_version');
        if (clientVersion !== null && !/^[A-Za-z0-9.+_-]{1,80}$/.test(clientVersion))
          return proxyError(400, 'team_pool_request_invalid', 'Invalid native model catalog request.', { fallbackAllowed: false });
        // Only authenticated grant IDs enter this signed body. Native capability metadata
        // comes from the opted-in host's actual account, never synthesized at the gateway.
        const models = teamPool.models.filter(id => !teamPool.modelProviders?.[id] || teamPool.modelProviders[id] === 'codex');
        if (!models.length) return proxyError(503, 'team_pool_catalog_unavailable', 'No native Codex catalog is available.', { fallbackAllowed: false });
        const body = new TextEncoder().encode(JSON.stringify({ models,
          ...(clientVersion !== null ? { client_version: clientVersion } : {}) })).buffer as ArrayBuffer;
        return dispatchToPoolDevice(c, teamPool as TeamPoolAccess & { poolDeviceId: string }, body, 'catalog');
      }
      return c.json({ object: 'list', data: teamPool.models.map(id => ({ id, object: 'model', owned_by: 'aglit' })) },
        200, { 'Cache-Control': 'no-store' });
    }
    // teamPoolPathAllowed already admitted only the two Responses POST aliases.
    return dispatchToPoolDevice(c, teamPool as TeamPoolAccess & { poolDeviceId: string }, requestBody);
  }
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
  if (teamPool) {
    // The device signature was verified above; the pool host trusts only the Worker's team-v1 signature.
    headers.delete('x-aglit-device-id');
    headers.set('x-aglit-company-tier', allowlist.record.tier);
    headers.set('x-aglit-team-id', teamPool.teamId);
    headers.set('x-aglit-team-device-id', teamPool.deviceId);
    headers.set('x-aglit-team-daily-token-limit', String(teamPool.dailyTokenLimit));
  } else {
    headers.delete('x-aglit-team-id');
    headers.delete('x-aglit-team-device-id');
    headers.delete('x-aglit-team-daily-token-limit');
  }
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
    team: teamPool,
  });
  if (workerIdentityPrivateKey) {
    const signature = await signDispatchWithWorkerIdentity(
      workerIdentityPrivateKey,
      canonicalDispatch
    );
    headers.set(
      'x-aglit-signature-version',
      nativeScope ? NATIVE_BROWSER_SIGNATURE_VERSION : teamPool ? TEAM_POOL_SIGNATURE_VERSION
        : localOwnerId !== undefined ? 'v2' : WORKER_IDENTITY_VERSION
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

  if (!baseUrl) {
    return proxyError(503, 'model_worker_unavailable', 'Aglit model worker is not configured.');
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
    teamId: teamPool?.teamId ?? null,
    teamDeviceId: teamPool?.deviceId ?? null,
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
