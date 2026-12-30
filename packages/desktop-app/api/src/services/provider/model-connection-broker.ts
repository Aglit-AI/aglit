import type { RuntimeApi } from '@aglit-ai/types';
import { selectModelConnection } from '@aglit-ai/runtime-api/provider/model-connections';
import { PathManager } from '../../utils/path-manager';
import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { FileStorageManager } from '../core/file-storage-manager';
import { isCustomerCatalogModelId, mountCustomerModelCatalog } from './customer-model-catalog';
import { userModelConnections, currentModelOwner } from './user-model-connections';
import { AGLIT_ACCOUNT_POOL_CONNECTION_ID, managedPoolTiming } from './aglit-account-pool-connection';
import { selectedConsumerVoiceConnection } from './consumer-voice-connections';
import { validateNativeModelResponse } from '../../routers/model-connections-router';
import { createModelConnectionRealtimeBroker } from './model-connection-realtime-broker';
import { forwardSharedClaudeRequest, sharedClaudeRoute } from './claude-shared-proxy';
import { hasSourceDevelopmentModelCatalog } from '../../../source-development-model-catalog';
import { codexCompactionEvents, codexCompactionHandoff, codexCompactionSummaryRequest, isCodexRemoteCompaction, readCodexCompactionSummary, recoverCodexCompactionInput, restoreCodexCompactionInput } from './codex-compaction-compat';

const state = globalThis as typeof globalThis & { __aglitMatchesOriginalCodex?: (ownerId: string, sessionId: string, id: string) => boolean; __aglitPrepareUserModelConnections?: (hint?: 'codex') => Promise<void>; __aglitUserModelBrokerPreparationV1?: Promise<void>; __aglitUserModelBrokerV1?: { ownerId: string; sessionId: string; rejectedModels: Map<string, number>; close(): Promise<void> } };
export const isTeamPoolConnectionId = (value: unknown): value is string => typeof value === 'string' && /^local:team-pool:[a-f0-9]{32}$/.test(value);
const poolRouteUnavailable = (connectionId: string) => `Model Account Pool (${connectionId}) has no verified route for the requested model.`;
const unavailableAccount = (message: string, connectionId?: string) => Object.assign(
  Error(message + (isTeamPoolConnectionId(connectionId) ? '\n\n' + poolRouteUnavailable(connectionId) : '')),
  isTeamPoolConnectionId(connectionId) ? { code: 'model_account_wait' } : {},
);
export const hasUserModelConnectionBroker = () => Boolean(state.__aglitUserModelBrokerV1);
/** Installed by native composition; request headers and environment claims cannot create it. */
export function registerUserModelConnectionPreparation(
  prepare: (hint?: 'codex') => Promise<void>,
  matchesOriginal?: typeof state.__aglitMatchesOriginalCodex,
) {
  state.__aglitMatchesOriginalCodex = matchesOriginal;
  state.__aglitPrepareUserModelConnections = prepare;
}
export async function prepareSelectedUserModelConnection(storage: FileStorageManager, hint?: 'codex') {
  // The verified private source entry already owns its loopback catalog binding.
  if (hasSourceDevelopmentModelCatalog()) return;
  if (state.__aglitPrepareUserModelConnections) {
    await state.__aglitPrepareUserModelConnections(hint);
    await prepareUserModelConnectionBroker(storage);
  }
}
export async function resolveUserModelConnectionId(storage: FileStorageManager, provider: string, useModelProxy: boolean, endpointId?: string) {
  return (await resolveUserModelConnection(storage, provider, useModelProxy, endpointId)).id;
}

// Reuse only an exact, selected team pool from this discovery call. Never
// cache grants across requests. Refusals still go through normal failover.
function selectedCodexPool(
  view: RuntimeApi.ModelConnectionSnapshot,
  id: string | undefined, model: string,
) {
  if (!isTeamPoolConnectionId(id) || view.selection.status !== 'selected' ||
      view.selection.connection_id !== id) return;
  const pool = view.connections.find(c => c.id === id && c.available &&
    c.models.some(m => m.id === model && m.provider === 'codex'));
  if (!pool) return;
  const route = pool.routing_connection_id ?? id;
  const rejected = state.__aglitUserModelBrokerV1?.rejectedModels;
  if ((rejected?.get(JSON.stringify([route, model])) ?? 0) > Date.now()) return;
  return { id, routing_connection_id: route };
}

export async function discoverExplicitModelRoute(storage: FileStorageManager, options: {
  model: string;
  provider?: string;
  endpointId?: string;
  useModelProxy: boolean;
}) {
  const service = await userModelConnections(storage);
  const connectionId = options.useModelProxy && options.endpointId
    ? (/^(?:local|remote|account):/.test(options.endpointId) ? options.endpointId : 'local:custom:' + options.endpointId)
    : undefined;
  // Check the preferred native account's actual catalog before enumerating
  // peers. Never pass configuredCodexModel for discovery: that is an execution
  // hint, not evidence that the account advertises this model.
  if (options.useModelProxy && options.provider === 'codex' && (!connectionId || connectionId.startsWith('account:'))) {
    const owner = await currentModelOwner(storage);
    const preferred = connectionId ?? (await storage.modelConnections<{ preferred_connection_id: string | null }>(
      'read', { ownerId: owner.ownerId })).preferred_connection_id;
    if (!connectionId && isTeamPoolConnectionId(preferred)) {
      const pool = await service.preferredTeamModel(preferred, options.model, options.provider);
      if (pool) {
        return { provider: options.provider, admittedPool: selectedCodexPool(pool, preferred, options.model), availableModels: [...new Set(pool.connections
          .filter(c => c.id === preferred).flatMap(c => c.models.map(m => m.id)))].sort() } as const;
      }
    }
    // An account key may belong to a different device or imported account.
    // Never fetch the original CLI's catalog just to discover that mismatch.
    if (preferred && (/^local:codex(?::[a-f0-9]{24})?$/.test(preferred) ||
        state.__aglitMatchesOriginalCodex?.(owner.ownerId, owner.sessionId, preferred))) {
      const localId = preferred.startsWith('account:') ? 'local:codex' : preferred;
      const native = await service.snapshot(undefined, { connectionId: localId, provider: 'codex' }, { localOnly: true })
        .catch(async () => { await service.assertCurrentOwner(); return undefined; });
      const local = native?.connections.find(c => c.id === localId && c.available &&
        (preferred === localId || (c.account_key && preferred === 'account:' + c.account_key)) &&
        c.models.some(m => m.provider === 'codex' && m.id === options.model && m.transport === 'provider-credential'));
      if (local && (connectionId || native?.preferred_connection_id === preferred) &&
          selectModelConnection([local], localId, options.model).status === 'selected') {
        return { provider: 'codex', availableModels: local.models.map(m => m.id).sort() } as const;
      }
    }
  }
  // A pool's general catalog can omit models available through a model-specific route.
  const poolModel = isTeamPoolConnectionId(connectionId) ? options.model : undefined;
  const snapshot = await service.snapshot(poolModel, connectionId ? { connectionId, provider: options.provider } : undefined,
    { localOnly: !options.useModelProxy, preferRequestedModel: true });
  // A saved pool selection is explicit even when setup left the system endpoint
  // unset. Only that connection may use the preference during model discovery.
  const preferred = options.useModelProxy ? snapshot.preferred_connection_id : null;
  const eligible = snapshot.connections.filter(connection => connection.available &&
    (connectionId ? connection.id === connectionId || connection.connection_ids?.includes(connectionId)
      : selectModelConnection([connection], connection.id === preferred ? preferred : null).status === 'selected'));
  // At startup the advertised catalog can predate the signed-in Codex account.
  // On a miss, read only the saved on-device account. Do not infer support
  // from the requested model or switch to an alternative account or pool.
  if (options.provider === 'codex' && !connectionId && preferred &&
      (preferred.startsWith('account:') || preferred === 'local:codex' || preferred.startsWith('local:codex:')) &&
      !eligible.some(c => c.models.some(m => m.provider === 'codex' && m.id === options.model))) {
    const current = await service.snapshot(undefined, { connectionId: preferred, provider: 'codex' },
      { localOnly: true });
    const saved = current.connections.find(c => c.id === preferred && c.available &&
      c.models.some(m => m.provider === 'codex' && m.id === options.model && m.transport === 'provider-credential'));
    if (saved && current.preferred_connection_id === preferred &&
        selectModelConnection([saved], preferred, options.model).status === 'selected') {
      eligible.push(saved);
    }
  }
  const availableModels = [...new Set(eligible.flatMap(connection => connection.models.map(model => model.id)))].sort();
  const providers = [...new Set(eligible.flatMap(connection => connection.models
    .filter(model => model.id === options.model && (!options.provider || model.provider === options.provider))
    .map(model => model.provider)))];
  const [provider] = providers;
  if (!provider || providers.length !== 1) {
    return { reason: providers.length > 1 ? 'ambiguous_provider' : 'model_unavailable', availableModels } as const;
  }
  const admittedPool = options.provider === 'codex' && poolModel
    ? selectedCodexPool(snapshot, connectionId, options.model) : undefined;
  return { provider, availableModels, admittedPool } as const;
}

export async function getModelProxyAvailabilityHint(
  storage: FileStorageManager, model: string, provider: string | undefined, useModelProxy: boolean
): Promise<string> {
  if (useModelProxy) return '';
  try {
    const route = await discoverExplicitModelRoute(storage, { model, provider, useModelProxy: true });
    if (!route.provider) return '';
    await resolveUserModelConnection(storage, route.provider, true, undefined, model, true);
    return ` ${model} is available through the model proxy. Enable Use model proxy and select a connection that serves it.`;
  } catch {
    return '';
  }
}

// Native Codex can reject a model that the account catalog still advertises.
// Scope the hint to this signed-in broker. Never replay the failed turn.
export function watchNativeModelRejection(route: string, model: string) {
  const rejected = state.__aglitUserModelBrokerV1?.rejectedModels;
  return (detail: string | null) => {
    if (!rejected || detail !== `The '${model}' model is not supported when using Codex with a ChatGPT account.`) return;
    const key = JSON.stringify([route, model]);
    rejected.delete(key);
    if (rejected.size >= 256) rejected.delete(rejected.keys().next().value!);
    rejected.set(key, Date.now() + 5 * 60_000);
  };
}

export async function resolveUserModelConnection(storage: FileStorageManager, provider: string, useModelProxy: boolean,
  endpointId?: string, configuredModel?: string, preferRequestedModel = false) {
  const service = await userModelConnections(storage);
  if (!useModelProxy) return service.directConnection(provider, configuredModel);
  const connectionId = endpointId && !/^(?:local|remote|account):/.test(endpointId) ? 'local:custom:' + endpointId : endpointId;
  const snapshot = await service.snapshot(configuredModel,
    { connectionId, provider, configuredCodexModel: provider === 'codex' && Boolean(configuredModel) },
    { preferRequestedModel });
  type Route = typeof snapshot.connections[number];
  const rejected = provider === 'codex' && configuredModel ? state.__aglitUserModelBrokerV1?.rejectedModels : undefined;
  const blocked = (value: Route) => (rejected?.get(JSON.stringify([
    value.routing_connection_id ?? value.id, configuredModel,
  ])) ?? 0) > Date.now();
  const eligible = (value: Route) => value.available && !blocked(value) && value.models.some(model =>
    model.provider === provider && (!configuredModel || model.id === configuredModel));
  const candidates = snapshot.connections.filter(eligible);
  const preferredId = connectionId ?? snapshot.preferred_connection_id;
  const serves = (value: typeof candidates[number], id?: string | null) =>
    Boolean(id) && (value.id === id || Boolean(value.connection_ids?.includes(id!)));
  // Managed pool failover belongs to dispatchModelPool, which verifies the
  // paired team's grant. Broad account discovery can also include personal logins.
  if (preferredId === AGLIT_ACCOUNT_POOL_CONNECTION_ID) {
    const managed = candidates.find(value => value.id === AGLIT_ACCOUNT_POOL_CONNECTION_ID);
    if (!managed) throw unavailableAccount('Selected model account is unavailable\n\nAglit Account Pool has no verified route for the requested model.');
    return managed;
  }
  let preferred = candidates.find(value => serves(value, preferredId));
  const refused = snapshot.connections.some(value => serves(value, preferredId) && blocked(value));
  if (!preferred && (connectionId || refused)) {
    // Native discovery includes other device accounts but omits the team pool.
    // After a refusal, check the full authorized catalog before trying another
    // account with the same optimistic model list.
    const scoped = candidates.length && !refused ? candidates : await service.snapshot(configuredModel,
      { provider, configuredCodexModel: provider === 'codex' && Boolean(configuredModel) })
      .then(broad => broad.connections.filter(value => eligible(value) && !serves(value, connectionId)))
      .catch(() => [] as typeof candidates);
    preferred = scoped.find(value => serves(value, snapshot.preferred_connection_id)) ??
      scoped.find(value => value.id.startsWith('local:team-pool:') || value.id === 'local:aglit-account-pool') ??
      scoped.find(value => value.id.startsWith('account:') || value.id.startsWith('local:')) ??
      scoped[0];
    if (!preferred) throw unavailableAccount('Selected model account is unavailable', connectionId);
    console.warn('[ModelConnections] Selected account unavailable; rotating', { from: connectionId, to: preferred.id, model: configuredModel ?? null });
    return preferred;
  }
  // Exact-model discovery may fall back when the saved account cannot serve the model.
  const requiredId = connectionId ?? (preferRequestedModel ? undefined : preferredId);
  const selection = selectModelConnection(candidates, preferred?.id ?? requiredId ?? null, configuredModel);
  const selected = candidates.find(value => value.id === selection.connection_id);
  if (requiredId && !selected) throw unavailableAccount(
    endpointId ? 'Selected model account is unavailable' : 'Preferred model account is unavailable for this provider', requiredId);
  if (!selected && preferRequestedModel && !connectionId && provider === 'codex' &&
      configuredModel && isTeamPoolConnectionId(preferredId)) {
    // Broad discovery can miss a pool during catalog renewal. Resolve the saved
    // pool through its normal model-specific grants before asking for setup.
    const scoped = await service.snapshot(configuredModel,
      { connectionId: preferredId, provider, configuredCodexModel: true });
    if (scoped.preferred_connection_id !== preferredId) throw Error('Model account changed');
    const routes = scoped.connections.filter(value => serves(value, preferredId) && eligible(value));
    const retry = selectModelConnection(routes, preferredId, configuredModel);
    const route = routes.find(value => value.id === retry.connection_id);
    if (route && retry.status === 'selected') return route;
    throw Error('Preferred model account is unavailable for this provider');
  }
  if (!selected) throw Error('Connect a '+provider+' account to use its models');
  return selected;
}
/** Native-only composition. The private token is never returned by control/HTTP.
 * Codex sees the existing Aglit Responses provider; remote hops remain E2E. */
export async function prepareUserModelConnectionBroker(storage: FileStorageManager) {
  // Native control and chat admission can arrive together. Serialize replacement
  // of the one process-wide binding, then resolve each caller's current owner.
  const previous = state.__aglitUserModelBrokerPreparationV1;
  const preparation = (previous ?? Promise.resolve()).catch(() => undefined)
    .then(() => prepareUserModelConnectionBrokerNow(storage));
  state.__aglitUserModelBrokerPreparationV1 = preparation;
  try { await preparation; }
  finally { if (state.__aglitUserModelBrokerPreparationV1 === preparation) delete state.__aglitUserModelBrokerPreparationV1; }
}
// HTTP dispatch and the Responses WebSocket probe use the same pool routing
// prefix. A missed probe reaches the voice handler and triggers Codex retries.
const poolChatPrefix = /^\/pool-chats\/(aglit-chat-v1-[a-f0-9]{64})(?=\/(?:connections\/[^/]+\/)?v1\/(?:models|responses)$)/;

async function prepareUserModelConnectionBrokerNow(storage: FileStorageManager) {
  const owner = await currentModelOwner(storage);
  if (state.__aglitUserModelBrokerV1?.ownerId === owner.ownerId && state.__aglitUserModelBrokerV1.sessionId === owner.sessionId) return;
  await state.__aglitUserModelBrokerV1?.close();
  const lifetime = new AbortController(), token = randomBytes(32).toString('hex');
  const assertOwner = async () => { const current = await currentModelOwner(storage);
    if (current.ownerId !== owner.ownerId || current.sessionId !== owner.sessionId) throw Error('Model account changed'); };
  const service = await userModelConnections(storage);
  const authenticated = (req: import('node:http').IncomingMessage) => {
    const credential = req.headers.authorization;
    if (typeof credential !== 'string') return false;
    const supplied = Buffer.from(credential), expected = Buffer.from('Bearer ' + token);
    return supplied.length === expected.length && timingSafeEqual(supplied, expected);
  };
  const realtime = createModelConnectionRealtimeBroker({ signal: lifetime.signal, authenticate: authenticated,
    nodeExecutable: PathManager.getNodeExecutablePath(),
    account: async (req, connectionId) => {
      await assertOwner();
      const id = req.headers['x-aglit-model-connection-id'];
      if (id !== undefined && (typeof id !== 'string' || !/^[A-Za-z0-9._:-]{1,200}$/.test(id) ||
          connectionId && id !== connectionId)) throw Error('Original model connection required');
      // This header attributes the harness's text account. A saved consumer
      // voice account is selected independently and used only for realtime.
      const voiceConnectionId = await selectedConsumerVoiceConnection(storage, owner);
      return service.acquireNativeVoiceAccount(voiceConnectionId ?? connectionId ?? id);
    },
  });
  const server = createServer(async(req,res) => {
    if (!authenticated(req)) { res.writeHead(401);res.end();return; }
    if (await realtime.handle(req, res)) return;
    const caller = new AbortController(), stop = () => caller.abort();
    res.once('close',stop); lifetime.signal.addEventListener('abort',stop,{once:true});
    let result: Awaited<ReturnType<typeof service.dispatch>> | undefined;
    let scopedPoolId: string | undefined;
    const receivedAt = performance.now();
    const receivedAtMs = Date.now();
    let dispatchAt: number | undefined;
    let headersAt: number | undefined;
    let firstChunkAt: number | undefined;
    const timer = setInterval(()=>{void assertOwner().catch(stop)},1000);
    try {
      await assertOwner();
      const url = new URL(req.url ?? '/','http://127.0.0.1');
      // Routing hint only. The connection service applies this after pool
      // admission, never to a direct account or a remote serving request.
      const prefix = poolChatPrefix.exec(url.pathname);
      if (prefix) url.pathname = url.pathname.slice(prefix[0].length);
      const headerKey = req.headers['x-aglit-pool-chat'];
      if (prefix && headerKey !== undefined && prefix[1] !== headerKey) throw Error('Conflicting pool chat');
      const key = prefix?.[1] ?? headerKey;
      const poolKey = typeof key === 'string' && /^aglit-chat-v1-[a-f0-9]{64}$/.test(key) ? key : undefined;
      const dispatch = (request: Parameters<typeof service.dispatch>[0]) =>
        service.dispatch(request, caller.signal, false, 0, undefined, poolKey);
      const routed = /^\/connections\/([^/]+)\/v1\/(models|responses)$/.exec(url.pathname);
      const routedId = routed ? decodeURIComponent(routed[1]) : undefined;
      const headerId = req.headers['x-aglit-model-connection-id'];
      if (routedId && headerId !== undefined && headerId !== routedId) throw Error('Conflicting model connection');
      const connectionId = routedId ?? headerId;
      const pathname = routed ? '/v1/' + routed[2] : url.pathname;
      if (connectionId !== undefined && (typeof connectionId !== 'string' || !/^[A-Za-z0-9._:-]{1,200}$/.test(connectionId))) throw Error('Invalid model connection');
      if (isTeamPoolConnectionId(connectionId)) scopedPoolId = connectionId;
      // Claude Code on this computer using a Claude account another computer shares (full proxy).
      const sharedClaude = req.method === 'POST' ? sharedClaudeRoute(url.pathname) : null;
      if (sharedClaude) {
        if (headerId !== undefined && headerId !== sharedClaude.connectionId || ![ '', '?beta=true' ].includes(url.search)) throw Error('Invalid shared Claude request');
        await forwardSharedClaudeRequest(req, res, { ...sharedClaude, pool: isTeamPoolConnectionId(sharedClaude.connectionId), betaQuery: url.search === '?beta=true', signal: caller.signal,
          dispatch,
          hold: value => { result = value; },
          hostLabel: async () => (await service.snapshot(sharedClaude.model, { connectionId: sharedClaude.connectionId })).connections
            .find((value: { id: string; name: string; connection_ids?: string[] }) => value.id === sharedClaude.connectionId || value.connection_ids?.includes(sharedClaude.connectionId))?.name });
        return;
      }
      if (req.method === 'GET' && pathname === '/v1/models') {
        const model = req.headers['x-aglit-catalog-model'];
        if (model !== undefined && (!connectionId || !isCustomerCatalogModelId(model))) {
          res.writeHead(400); res.end(); return;
        }
        const snapshot = await service.snapshot(model, { connectionId });
        if (!connectionId && snapshot.selection.status !== 'selected') { res.writeHead(409);res.end(JSON.stringify({error:snapshot.selection.status}));return; }
        const selected = snapshot.connections.find(value => connectionId
          ? value.id === connectionId || value.connection_ids?.includes(connectionId)
          : value.id === snapshot.selection.connection_id);
        if (!selected?.available) throw Error('Selected model connection unavailable');
        res.setHeader('content-type','application/json');res.end(JSON.stringify({object:'list',default_model:selected.models[0]?.id??null,
          data:selected.models.map(model=>({...model,object:'model',owned_by:model.provider}))}));return;
      }
      if (req.method !== 'POST' || pathname !== '/v1/responses' || url.search) { res.writeHead(404);res.end();return; }
      const chunks: Buffer[] = [];
      for await (const chunk of req.iterator({ destroyOnReturn: false })) chunks.push(chunk);
      let body;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        validateNativeModelResponse(body);
      } catch {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid model response request' }));
        return;
      }
      const compact = isCodexRemoteCompaction(req.headers['x-codex-turn-metadata']);
      const input = restoreCodexCompactionInput(body.input);
      let response: Response;
      if (compact) {
        // Retry once with a short transcript; if the model still returns no summary,
        // hand Codex a handoff built from the transcript so the task continues in a
        // fresh context instead of failing every turn on the same history.
        const summarize = async (trimmed: boolean) => {
          await result?.response.body?.cancel().catch(() => undefined);
          await result?.release(); result = undefined;
          result = await dispatch(codexCompactionSummaryRequest(body.model, input, connectionId ?? body.connection_id, trimmed) as Parameters<typeof service.dispatch>[0]);
          return readCodexCompactionSummary(result.response);
        };
        const transient = (status?: number) => status === 408 || status === 409 || status === 429 || (status ?? 0) >= 500;
        let summary = await summarize(false);
        if ('reason' in summary && !transient(summary.upstream?.status)) {
          console.warn(`[ModelConnectionBroker] Context summary failed (${summary.reason}); retrying with a shorter transcript`);
          const emptySummary = summary.reason === 'empty summary';
          summary = await summarize(true);
          // A completed but empty summary followed by a failed short retry can loop
          // forever on the same history. Use the existing transcript handoff once
          // both attempts fail. Preserve first-attempt outages and explicit backoff.
          if ('reason' in summary && (!transient(summary.upstream?.status) ||
              (emptySummary && summary.upstream?.status === 500 && !summary.upstream.headers.has('retry-after')))) {
            await summary.upstream?.body?.cancel().catch(() => undefined);
            console.warn(`[ModelConnectionBroker] Context summary failed again (${summary.reason}); starting a fresh context from a handoff`);
            summary = { id: 'resp_aglit_' + randomBytes(12).toString('hex'), summary: codexCompactionHandoff(input) };
          }
        }
        response = 'reason' in summary ? summary.upstream! : codexCompactionEvents(summary);
      } else {
        const request = {...body,input,...(connectionId ? {connection_id:connectionId} : {})};
        dispatchAt = performance.now();
        result = await dispatch(request);
        headersAt = performance.now();
        const recovered = await recoverCodexCompactionInput(result.response, input);
        if (recovered && !caller.signal.aborted) {
          await result.response.body?.cancel().catch(() => undefined);
          await result.release();
          result = undefined;
          result = await dispatch({...request, input: recovered});
          headersAt = performance.now();
        }
        response = result.response;
      }
      let clientStatus = response.status;
      if (clientStatus === 429 && response.headers.get('content-type')?.includes('application/json')) {
        const denial = await response.clone().json().catch(() => null) as {
          error?: { type?: string; code?: string; fallback_allowed?: boolean };
        } | null;
        const error = denial?.error;
        if (error?.type === 'aglit_model_proxy_error' && error.fallback_allowed === false &&
            (error.code === 'team_quota_exhausted' || error.code === 'team_user_quota_exhausted')) {
          clientStatus = 422;
        }
      }
      const retryAfter = clientStatus === response.status ? response.headers.get('retry-after') : null;
      res.writeHead(clientStatus,{'content-type':response.headers.get('content-type')??'application/json',
        ...(retryAfter && /^[\x20-\x7e]{1,64}$/.test(retryAfter) ? {'retry-after':retryAfter} : {})});
      if(!response.body)throw Error('Model response missing');
      for await(const bytes of response.body as any){
        firstChunkAt ??= performance.now();
        if(!res.write(bytes))await new Promise<void>((resolve,reject)=>{
        const done=()=>{res.off('drain',drain);res.off('close',close)},drain=()=>{done();resolve()},close=()=>{done();reject(Error('Closed'))};res.once('drain',drain);res.once('close',close);
      })}res.end();
    } catch (error) {
      // An expired or missing Aglit account session is not transient. Answering 503
      // made Codex retry ~30 times and then stop silently; 401 ends the turn with a
      // visible sign-in error instead.
      const message = error instanceof Error ? error.message : '';
      const signInRequired = (error as { status?: number } | null)?.status === 401 ||
        /sign[- ]in (again|required)|session expired|origin or expiry mismatch/i.test(message);
      if (res.destroyed) return;
      console.error(res.headersSent ? '[ModelConnectionBroker] Response stream interrupted' : '[ModelConnectionBroker] Native response failed',
        error instanceof Error ? error.message : 'Unknown error');
      if (res.headersSent) {
        res.destroy();
      } else {
        const headers: Record<string, string> = { 'content-type': 'application/json' };
        const poolFailure = scopedPoolId && (message === 'preferred-unavailable' || message === 'Selected model connection unavailable')
          ? poolRouteUnavailable(scopedPoolId) : undefined;
        // A scoped pool with no eligible route has already exhausted pool resolution.
        // End this turn so the client does not retry the same selection as a transient outage.
        // A signed peer was explicitly refused. Replaying this same request as a
        // transient outage cannot repair its device authorization.
        const peerRefusal = /^Private device authentication denied \(HTTP 403: (device_forbidden_peer_(?:source_not_enrolled|target_not_enrolled|source_other_account|target_other_account|no_shared_team|bootstrap_body|signature))\)/.exec(message)?.[1];
        const status = signInRequired ? 401 : poolFailure || peerRefusal ? 422 : 503;
        res.writeHead(status, headers);
        res.end(JSON.stringify({
          error: signInRequired ? 'Aglit account session expired. Sign in again to use your model accounts.'
            : peerRefusal ? `Aglit declined this computer's model connection (${peerRefusal}).`
            : poolFailure ?? 'Model connection unavailable',
        }));
      }
    }
    finally {
      clearInterval(timer);caller.abort();res.off('close',stop);lifetime.signal.removeEventListener('abort',stop);
      if (dispatchAt !== undefined) {
        const pool = result && managedPoolTiming(result.response);
        const ms = (end?: number) => end === undefined ? -1 : Math.round(end - receivedAt);
        if (headersAt === undefined || ms(headersAt) > 1000 || ms(firstChunkAt) > 2000) {
          // All offsets start at loopback receipt. No request or account data in installed logs.
          if (pool) {
            console.info('[ModelBrokerTiming]', 'receivedAtMs=' + receivedAtMs, 'prepareMs=' + ms(dispatchAt),
              'poolMs=' + ms(pool.poolAt), 'sendMs=' + ms(pool.sentAt), 'headersMs=' + ms(headersAt),
              'firstChunkMs=' + ms(firstChunkAt), 'totalMs=' + ms(performance.now()));
          } else if (process.env.NODE_ENV === 'development' || process.env.AGLIT_DEV_SOURCE_API === '1') {
            console.warn('[ModelBrokerTiming]', 'team=' + Boolean(scopedPoolId), 'prepareMs=' + ms(dispatchAt),
              'headersMs=' + ms(headersAt), 'firstChunkMs=' + ms(firstChunkAt), 'totalMs=' + ms(performance.now()));
          }
        }
      }
      await result?.release();
    }
  });
  server.on('upgrade', (req, socket, head) => {
    // Codex's OpenAI provider probes Responses WebSocket before using HTTP.
    // Return its explicit fallback status; native voice upgrades keep their own path.
    const route = (req.url ?? '').replace(poolChatPrefix, '');
    if (req.method === 'GET' && /^\/(?:connections\/[A-Za-z0-9._:%-]+\/)?v1\/responses$/.test(route) && authenticated(req)) {
      socket.on('error', () => {});
      socket.end('HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    realtime.upgrade(req, socket, head);
  });
  try { await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)}); }
  catch (error) { realtime.close(); server.close(); throw error; }
  const address=server.address();if(!address||typeof address==='string')throw Error('Model broker unavailable');
  const baseUrl=`http://127.0.0.1:${address.port}/v1`;
  let unmount: (()=>void)|undefined;
  const broker={ownerId:owner.ownerId,sessionId:owner.sessionId,rejectedModels:new Map<string, number>(),async close(){lifetime.abort();realtime.close();unmount?.();
    if(state.__aglitUserModelBrokerV1===broker)delete state.__aglitUserModelBrokerV1;
    if(process.env.AGLIT_LOCAL_MODEL_PROXY_BASE_URL===baseUrl){delete process.env.AGLIT_LOCAL_MODEL_PROXY_BASE_URL;delete process.env.AGLIT_PROXY_DUMMY_TOKEN;}
    server.closeAllConnections();if(server.listening)await new Promise<void>(resolve=>server.close(()=>resolve()));
  }};
  try {
    await assertOwner();
    unmount=mountCustomerModelCatalog({environment:()=>({AGLIT_LOCAL_MODEL_PROXY_BASE_URL:baseUrl,AGLIT_PROXY_DUMMY_TOKEN:token}),signal:lifetime.signal,assertOwner});
    process.env.AGLIT_LOCAL_MODEL_PROXY_BASE_URL=baseUrl;process.env.AGLIT_PROXY_DUMMY_TOKEN=token;state.__aglitUserModelBrokerV1=broker;
  } catch(error){await broker.close();throw error}
}
