// Copyright (c) 2024-2026 Aglit AI, Inc. Licensed under the Aglit Enterprise License (ee/LICENSE).
// Aglit Account Pool grants: one account's model connections serving another team's computers.
import type { Context } from 'hono';
import {
  buildCanonicalDispatch, proxyError, sha256Hex, signDispatchWithWorkerIdentity, TEAM_POOL_SIGNATURE_VERSION, WORKER_IDENTITY_ALGORITHM,
  type ModelsWorkerContext, type TeamPoolAccess, type TeamPoolModelProvider,
} from '../../../../../packages/public-api/src/worker/models-worker';
import { fetchDeviceRequest } from '../../../../../packages/public-api/src/worker/remote-access/private-device-transport';
import { authorizedDevicesInTeam } from '../../../../../packages/public-api/src/worker/remote-access/team-device-access';
import { teamsForDevice } from '../../../../../packages/public-api/src/worker/team-access-catalog';
import { teamEnrollmentOwner } from '../../../../../packages/public-api/src/worker/team-access-catalog-shared';

/**
 * Aglit Account Pool grant for one team (`model-team:<teamId>` in MODEL_COMPANY_ALLOWLIST).
 * Written only by an Aglit operator. Provider credentials never leave the pool host:
 * the team's devices receive inference responses, not OAuth tokens or API keys.
 */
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

/** Path on the pool device's remote API; see desktop middleware/team-model-pool-host.ts. */
const TEAM_POOL_DEVICE_ROUTE = '/remote-access/api/models/team-pool/responses';
const TEAM_POOL_CATALOG_ROUTE = '/remote-access/api/models/team-pool/catalog';
const DEVICE_ID_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

const TEAM_POOL_USER_SIGNATURE_VERSION = 'team-v2';
const TEAM_POOL_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const TEAM_POOL_MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
type ModelsWorkerEnv = ModelsWorkerContext['Bindings'];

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
export const resolveTeamPoolAccess = async (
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
export const dispatchToPoolDevice = async (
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

