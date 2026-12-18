import { teamPoolId } from './team-pool-id';
import { createHash, randomUUID, sign } from 'node:crypto';
import type { LocalModelConnection } from '@aglit-ai/runtime-api/node/providers/model-connection-service';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { getAppBaseUrl } from '../../config/remote-config';
import { readRemoteDeviceIdentity } from '../remote/remote-device-identity';

/**
 * Aglit Account Pool: inference for a team that an Aglit operator granted a managed pool.
 * The Public API derives the team from this computer's enrolled device key on every request
 * and forwards inference to the pool host. No OAuth token, API key or refresh token is ever
 * sent to this computer; it only receives the model response.
 *
 * The signed team binding permits failover only with that team's own account pool.
 */
export const AGLIT_ACCOUNT_POOL_CONNECTION_ID = 'local:aglit-account-pool';

type TeamPoolMetadata = {
  object: 'aglit.team_model_pool';
  name: string;
  team: { id: string; name: string };
  pool: string;
  models: { id: string; provider: string; claudeCode?: boolean }[];
};

// Local milestones only. Keep them off the wire and let them expire with the response.
const timings = new WeakMap<Response, { poolAt: number; sentAt: number }>();
export const managedPoolTiming = (response: Response) => timings.get(response);

const METADATA_TTL_MS = 30_000;
let cached: { key: string; at: number; value: TeamPoolMetadata | null } | undefined;

const modelsBaseUrl = () => `${getAppBaseUrl().replace(/\/+$/, '')}/api/models`;

async function deviceSignedHeaders(userDataPath: string, method: 'GET' | 'POST', url: URL, body: Buffer) {
  const deviceId = getLocalSessionDeviceId();
  if (!deviceId) throw Error('Aglit Account Pool requires an enrolled computer');
  const { key } = await readRemoteDeviceIdentity(userDataPath);
  const signedPath = `${url.pathname}${url.search}`;
  const timestamp = new Date().toISOString();
  const nonce = randomUUID();
  const bodySha256 = createHash('sha256').update(body).digest('hex');
  const canonical = [`method=${method}`, `path=${signedPath}`, `timestamp=${timestamp}`, `nonce=${nonce}`,
    `deviceId=${deviceId}`, `bodySha256=${bodySha256}`].join('\n');
  return {
    'x-aglit-device-id': deviceId,
    'x-aglit-request-timestamp': timestamp,
    'x-aglit-request-nonce': nonce,
    'x-aglit-signed-path': signedPath,
    'x-aglit-body-sha256': bodySha256,
    'x-aglit-signature-version': 'v1',
    'x-aglit-signature-algorithm': 'RSA-SHA256',
    'x-aglit-request-signature': sign('RSA-SHA256', Buffer.from(canonical, 'utf8'), key).toString('base64url'),
  };
}

const validMetadata = (value: unknown): value is TeamPoolMetadata => {
  const data = value as TeamPoolMetadata;
  return Boolean(data) && data.object === 'aglit.team_model_pool' && typeof data.team?.id === 'string' && data.team.id.length > 0 &&
    typeof data.team?.name === 'string' && typeof data.pool === 'string' && Array.isArray(data.models) &&
    data.models.length > 0 && data.models.length <= 512 &&
    data.models.every(model => typeof model?.id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(model.id));
};

/** Reads the team's grant. A device with no team or no grant gets null (connection not offered). */
async function readTeamPool(userDataPath: string, force = false): Promise<TeamPoolMetadata | null> {
  const key = `${getAppBaseUrl()}\n${getLocalSessionDeviceId() ?? ''}`;
  if (!force && cached?.key === key && Date.now() - cached.at < METADATA_TTL_MS) return cached.value;
  let value: TeamPoolMetadata | null = null;
  try {
    const url = new URL(`${modelsBaseUrl()}/team-pool`);
    const response = await fetch(url, {
      method: 'GET', redirect: 'error', signal: AbortSignal.timeout(40_000),
      headers: await deviceSignedHeaders(userDataPath, 'GET', url, Buffer.alloc(0)),
    });
    const data = response.ok ? await response.json().catch(() => null) : null;
    if (validMetadata(data)) {
      const methods = response.headers.get('allow')?.split(',').map(method => method.trim());
      if (methods?.includes('POST') || (!methods && await legacyPoolAcceptsResponses(userDataPath, url))) value = data;
    }
    if (!response.ok) await response.body?.cancel().catch(() => undefined);
  } catch {
    value = null;
  }
  cached = { key, at: Date.now(), value };
  return value;
}

// Older gateways have identical catalogs whether or not they serve signed POST
// on this route. Omitting the model reaches validation but cannot run inference.
async function legacyPoolAcceptsResponses(userDataPath: string, url: URL): Promise<boolean> {
  const body = Buffer.from('{}');
  const response = await fetch(url, {
    method: 'POST', body, redirect: 'error', signal: AbortSignal.timeout(40_000),
    headers: { ...(await deviceSignedHeaders(userDataPath, 'POST', url, body)), 'content-type': 'application/json' },
  });
  if (response.status === 403) {
    const rejection = await response.json().catch(() => null) as { error?: { code?: string } } | null;
    return rejection?.error?.code === 'team_pool_model_unavailable';
  }
  await response.body?.cancel();
  return false;
}

// Setup needs a fresh, device-signed grant before recording a pool selection.
export async function managedPoolServesGuestModel(userDataPath: string, provider: string, model: string) {
  const deviceId = getLocalSessionDeviceId();
  const grant = await readTeamPool(userDataPath, true);
  return Boolean(deviceId && getLocalSessionDeviceId() === deviceId &&
    grant?.models.some(entry => entry.id === model && entry.provider === provider));
}

export async function aglitAccountPoolConnections(deps: {
  userDataPath: string;
  assertOwner(): Promise<unknown>;
  connectionIds?: readonly string[];
}): Promise<LocalModelConnection[]> {
  if (deps.connectionIds && !deps.connectionIds.includes(AGLIT_ACCOUNT_POOL_CONNECTION_ID)) return [];
  await deps.assertOwner();
  const pool = await readTeamPool(deps.userDataPath);
  if (!pool) return [];
  const models = pool.models.map(model => model.id);
  return [{
    id: AGLIT_ACCOUNT_POOL_CONNECTION_ID,
    teamPoolId: teamPoolId(pool.team.id),
    name: 'Aglit Account Pool',
    kind: 'local',
    shareable: false,
    native_voice: false,
    available: true,
    claudeCodeModels: pool.models.filter(model => model.provider === 'claude' && model.claudeCode === true).map(model => model.id),
    // Served by the pool host; this computer holds no provider credential for it.
    models: pool.models.map(({ id, provider }) => ({
      id, name: id, transport: 'private-endpoint',
      provider: provider === 'claude' || provider === 'gemini' || provider === 'grok' ? provider : 'codex',
    })),
    async dispatch(body, signal) {
      const poolAt = performance.now();
      await deps.assertOwner();
      if (!models.includes(body.model) || signal.aborted) throw Error('Aglit Account Pool model unavailable');
      const codexText = typeof body.input === 'string' &&
        pool.models.some(entry => entry.id === body.model && entry.provider === 'codex');
      const payload = Buffer.from(JSON.stringify(codexText
        ? { ...body, input: [{ role: 'user', content: [{ type: 'input_text', text: body.input }] }] }
        : body));
      const url = new URL(`${modelsBaseUrl()}/team-pool`);
      const signed = await deviceSignedHeaders(deps.userDataPath, 'POST', url, payload);
      const sentAt = performance.now();
      let response = await fetch(url, {
        method: 'POST', redirect: 'error', body: payload,
        signal: AbortSignal.any([signal, AbortSignal.timeout(300_000)]),
        headers: {
          ...signed,
          'content-type': 'application/json',
          accept: body.stream ? 'text/event-stream' : 'application/json',
        },
      });
      timings.set(response, { poolAt, sentAt });
      // A revoked team grant or removed device shows up here; refresh the offer next time.
      if ([401, 403, 404].includes(response.status)) cached = undefined;
      if (response.status === 404 && response.headers.get('content-type')?.includes('application/json')) {
        const rejection = await response.clone().json().catch(() => null) as { error?: { code?: string } } | null;
        if (rejection?.error?.code === 'team_pool_route_unavailable') {
          // A gateway rolled back between discovery and dispatch. It rejected
          // this route before inference, so the original turn can retry safely.
          await response.body?.cancel();
          response = Response.json({ error: {
            type: 'aglit_model_proxy_error', code: 'team_pool_route_unavailable', fallback_allowed: false,
            message: 'The Aglit Account Pool gateway is temporarily unable to serve this chat.',
          } }, { status: 503, headers: { 'retry-after': '15' } });
        }
      }
      return { response, release: async () => { await response.body?.cancel().catch(() => undefined); } };
    },
  }];
}
