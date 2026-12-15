import { createRuntimeApiClient, RuntimeApiEndpoint, type RuntimeApi } from '@aglit-ai/types';
import { poolMemberProtocol, requestProtocol, type SharingProtocol } from '@aglit-ai/runtime-api/provider/provider-sharing';
import * as Crypto from 'expo-crypto';
import { createMobileCodexMemories } from './mobileCodexMemories';
import type { MobileEmployee } from './personalTeamTasks';
import { performVerifiedMobileDeviceRequest, type NativeDeviceAssetContext } from '../utils/verifiedMobileDeviceRequest';

export type SharedCodexTokens = { accessToken: string; chatgptAccountId: string };
export type MobileSharedCodexModels = ReturnType<typeof createMobileSharedCodexModels>;
// Older embedded API bundles included delegated Codex endpoints. New bundles
// publish account folders instead. Skip the legacy fleet scan before pairing.
const delegatedCatalog = 'GET_MODEL_ENDPOINT_CATALOG' in RuntimeApiEndpoint
  ? RuntimeApiEndpoint.GET_MODEL_ENDPOINT_CATALOG : undefined;
const delegatedCredential = 'GET_MODEL_ENDPOINT_CREDENTIAL' in RuntimeApiEndpoint
  ? RuntimeApiEndpoint.GET_MODEL_ENDPOINT_CREDENTIAL : undefined;
type Employee = MobileEmployee;
type TeamPoolAccount = {
  id: string;
  models: Array<{ id: string; name: string; provider: string }>;
};
type TeamPoolMember = { deviceId: string; teamId: string; accounts: TeamPoolAccount[] };
type TeamPool = { teamId: string; members: TeamPoolMember[] };
type AccountRef = { deviceId: string; connectionId: string };
const validId = (value: unknown, maximum = 256): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= maximum && !/[\x00-\x20\x7f]/.test(value);

/** Native capability only. Credentials never enter a WebView, tool response, or persisted setting. */
export function createMobileSharedCodexModels(
  getContext: () => NativeDeviceAssetContext, roster: () => Employee[],
  ensureSession: (deviceId: string, signal?: AbortSignal, interactive?: boolean) => Promise<void>
) {
  const request = async (deviceId: string, operation: 'catalog' | 'credential' | 'team-pool' | 'responses', body: unknown, signal?: AbortSignal, interactive = true, teamId?: string, receive?: (payload: unknown) => void | Promise<void>) => {
    if (signal?.aborted) throw new Error('Shared model request stopped');
    const captured = getContext();
    const isAssigned = () => roster().some(row => row.id === deviceId && (!teamId || row.teamId === teamId));
    if (!captured.accountId || !captured.deviceIds.includes(deviceId) || !isAssigned())
      throw new Error('Shared model computer unavailable');
    await ensureSession(deviceId, signal, interactive);
    if (signal?.aborted) throw new Error('Shared model request stopped');
    const current = getContext();
    if (current.accountId !== captured.accountId || current.scopeId !== captured.scopeId || !isAssigned())
      throw new Error('Shared model account changed');
    const client = createRuntimeApiClient({ baseUrl: current.runtimeBaseUrl, context: 'remote' });
    const endpoint = operation === 'team-pool' ? RuntimeApiEndpoint.SYNC_PROVIDER_ACCOUNT_FOLDER
      : operation === 'responses' ? RuntimeApiEndpoint.PROXY_MODEL_RESPONSES
        : operation === 'catalog' ? delegatedCatalog : delegatedCredential;
    if (typeof endpoint !== 'string') throw Error('Choose a model from the Model Account Pool');
    const path = new URL(client.url(endpoint as Parameters<typeof client.url>[0], {}));
    path.searchParams.set('deviceId', deviceId);
    const result = await performVerifiedMobileDeviceRequest(current.scopeId, deviceId, {
      method: 'POST', path: path.href, body, ...(receive ? { timeoutMs: 120000 } : {}),
    }, () => ({ ...getContext(), ...(signal ? { signal } : {}) }), undefined, receive && (payload => {
      if (!isAssigned()) throw new Error('Shared model computer unavailable');
      return receive(payload);
    }));
    const latest = getContext();
    if (latest.accountId !== captured.accountId || latest.scopeId !== captured.scopeId || !isAssigned())
      throw new Error('Shared model account changed');
    return result;
  };
  const catalog = async (deviceId: string, signal?: AbortSignal, interactive = true) => {
    const result = await request(deviceId, 'catalog', {}, signal, interactive);
    if (result.object !== 'list' || !Array.isArray(result.data) || result.data.length > 512)
      throw new Error('Shared model catalog unavailable');
    const models = result.data.filter((row: any) => row?.provider === 'codex' && row.transport === 'provider-credential');
    if (models.some((row: any) => !validId(row.id, 128) || typeof row.name !== 'string' || row.name.length > 200) ||
        new Set(models.map((row: any) => row.id)).size !== models.length) throw new Error('Invalid shared model catalog');
    return models.map((row: any) => ({ id: row.id as string, name: row.name as string, provider: 'codex' as const }));
  };
  const teamPoolAccounts = async (deviceId: string, teamId: string, signal: AbortSignal): Promise<TeamPoolAccount[]> => {
      if (!/^[A-Za-z0-9._:-]{1,128}$/.test(teamId)) throw new Error('Invalid model account pool team');
      const manifest = await request(deviceId, 'team-pool', { part: 'manifest', team_id: teamId }, signal, false, teamId);
      if (manifest.object !== 'list' || !Array.isArray(manifest.accounts) || manifest.accounts.length > 128)
        throw new Error('Team model account pool unavailable');
      const accounts: TeamPoolAccount[] = [];
      const seen = new Set<string>();
      for (const account of manifest.accounts) {
        if (!/^[A-Za-z0-9._:-]{1,200}$/.test(typeof account?.id === 'string' ? account.id : '') ||
            account.kind !== 'local' || account.available !== true || !Array.isArray(account.models) ||
            account.models.length > 512 || seen.has(account.id)) throw new Error('Invalid team model account');
        seen.add(account.id);
        const models: TeamPoolAccount['models'] = [];
        const modelIds = new Set<string>();
        for (const model of account.models) {
          if (!validId(model?.id, 128) || typeof model.name !== 'string' || model.name.length > 200 ||
              !validId(model.provider, 64) || modelIds.has(model.id)) throw new Error('Invalid team pool model');
          modelIds.add(model.id);
          models.push({ id: model.id, name: model.name, provider: model.provider });
        }
        if (models.length) accounts.push({ id: account.id, models });
      }
      return accounts;
  };
  const modelsForPool = (pool: TeamPool) => [...new Map(pool.members.flatMap(member =>
    member.accounts.flatMap(account => account.models.map(model => [JSON.stringify([model.provider, model.id]), model] as const)))).values()];
  const digest = (value: string) => Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, value);
  const poolId = async (teamId: string) => 'local:team-pool:' + (await digest(teamId)).slice(0, 32);
  const routes = new Map<string, AccountRef>();
  const poolDiscoveries = new Map<string, { at: number; result: Promise<TeamPool[]> }>();
  const rememberRoute = (key: string, ref: AccountRef) => {
    routes.set(key, ref);
    if (routes.size > 2048) {
      const oldest = routes.keys().next().value;
      if (oldest !== undefined) routes.delete(oldest);
    }
  };
  const api = {
    memories:createMobileCodexMemories(getContext,roster,ensureSession),
    catalog,
    async streamTeamPoolAccount(deviceId: string, teamId: string, connectionId: string,
      body: RuntimeApi.ModelResponseRequest, signal: AbortSignal, receive: (payload: unknown) => void | Promise<void>) {
      if (!/^[A-Za-z0-9._:-]{1,128}$/.test(teamId) || !/^[A-Za-z0-9._:-]{1,200}$/.test(connectionId) ||
          !validId(body.model, 128)) throw new Error('Invalid team pool selection');
      await request(deviceId, 'responses', { ...body, team_id: teamId, connection_id: connectionId, stream: true },
        signal, false, teamId, receive);
    },
    // Every model list and pool selection asks for the pools. Share one discovery per account for a
    // minute so a picker does not wait on offline team computers each time it opens.
    async teamPools(signal?: AbortSignal, requestedPool?: string): Promise<TeamPool[]> {
      const scope = getContext();
      const key = JSON.stringify([scope.accountId, scope.scopeId, scope.deviceIds, requestedPool ?? '']);
      const cached = poolDiscoveries.get(key);
      if (cached && Date.now() - cached.at < 60_000) {
        const pools = await cached.result;
        if (pools.length || Date.now() - cached.at < 5_000) return pools;
      }
      const result = api.discoverTeamPools(undefined, requestedPool);
      poolDiscoveries.set(key, { at: Date.now(), result });
      void result.catch(() => { if (poolDiscoveries.get(key)?.result === result) poolDiscoveries.delete(key); });
      if (poolDiscoveries.size > 16) poolDiscoveries.delete(poolDiscoveries.keys().next().value!);
      if (!signal) return result;
      return Promise.race([result, new Promise<TeamPool[]>(resolve => signal.addEventListener('abort', () => resolve([]), { once: true }))]);
    },
    async discoverTeamPools(signal?: AbortSignal, requestedPool?: string) {
      const captured = getContext();
      if (!captured.accountId || signal?.aborted) return [];
      const enrolled = roster().filter((row): row is Employee & { teamId: string } =>
        Boolean(row.teamId && captured.deviceIds.includes(row.id))).slice(0, 64);
      const teams = requestedPool ? [...new Set(enrolled.map(row => row.teamId))] : [];
      const ids = await Promise.all(teams.map(poolId));
      const requestedTeam = requestedPool ? teams[ids.indexOf(requestedPool)] : undefined;
      const computers = requestedPool ? enrolled.filter(row => row.teamId === requestedTeam) : enrolled;
      if (signal?.aborted || getContext().scopeId !== captured.scopeId || getContext().accountId !== captured.accountId)
        return [];
      const controller = new AbortController();
      // Ask every computer at once; each gets 10 s (below), so the whole discovery stays near that.
      const timer = setTimeout(() => controller.abort(), 30000);
      const abort = () => controller.abort();
      signal?.addEventListener('abort', abort, { once: true });
      const results: TeamPoolMember[] = [];
      let next = 0;
      const discover = async () => {
        while (!controller.signal.aborted && next < computers.length) {
          const { id: deviceId, teamId } = computers[next++];
          try {
            // Pool members live on several computers: give each up to 10 s so an offline one cannot hold
            // up the rest, and read once more if this computer's session was refreshed mid-request.
            const member = new AbortController();
            const stop = () => member.abort();
            const memberTimer = setTimeout(stop, 10000);
            controller.signal.addEventListener('abort', stop, { once: true });
            const accounts = await teamPoolAccounts(deviceId, teamId, member.signal).catch(error =>
              /native_asset_scope_changed/.test(error instanceof Error ? error.message : String(error))
                ? teamPoolAccounts(deviceId, teamId, member.signal) : Promise.reject(error))
              .finally(() => { clearTimeout(memberTimer); controller.signal.removeEventListener('abort', stop); });
            if (accounts.length) results.push({ deviceId, teamId, accounts });
          } catch (error) { console.warn('[mobile-pool] Team computer did not answer', deviceId, error instanceof Error ? error.message : String(error)); continue; }
        }
      };
      try { await Promise.all(computers.map(() => discover())); }
      finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
      }
      const current = getContext();
      if (current.accountId !== captured.accountId || current.scopeId !== captured.scopeId)
        throw new Error('Shared model account changed');
      const assigned = new Map(roster().map(row => [row.id, row.teamId]));
      const pools = new Map<string, typeof results>();
      for (const result of results.sort((first, second) => first.deviceId.localeCompare(second.deviceId))) {
        if (!current.deviceIds.includes(result.deviceId) || assigned.get(result.deviceId) !== result.teamId) continue;
        const members = pools.get(result.teamId) ?? [];
        members.push(result);
        pools.set(result.teamId, members);
      }
      return [...pools].map(([teamId, members]) => ({ teamId, members }));
    },
    async poolConnections() {
      const scoped = getContext();
      const connections = await Promise.all((await api.teamPools()).map(async pool => ({
        id: await poolId(pool.teamId), name: 'Model Account Pool', kind: 'local' as const,
        available: true, models: modelsForPool(pool),
      })));
      const current = getContext();
      if (current.accountId !== scoped.accountId || current.scopeId !== scoped.scopeId)
        throw new Error('Shared model account changed');
      return connections;
    },
    async streamPool(connectionId: string, body: RuntimeApi.ModelResponseRequest, signal: AbortSignal,
      receive: (payload: unknown, protocol: SharingProtocol) => void | Promise<void>, sessionId: string, provider?: string,
      translatedMessages?: unknown) {
      if (!/^local:team-pool:[a-f0-9]{32}$/.test(connectionId) || !validId(body.model, 128) ||
          !validId(sessionId, 256)) throw new Error('Invalid team pool selection');
      const scoped = getContext();
      const pools = await api.teamPools(signal, connectionId);
      const ids = await Promise.all(pools.map(pool => poolId(pool.teamId)));
      const pool = pools[ids.indexOf(connectionId)];
      if (!pool || signal.aborted) throw new Error('Model Account Pool unavailable');
      // Older saved phone defaults store only a model ID. Never guess across providers.
      const matching = modelsForPool(pool).filter(model => model.id === body.model && (!provider || model.provider === provider));
      if (matching.length !== 1) throw new Error('Choose an available model and provider in the Model Account Pool');
      const selectedProvider = matching[0].provider;
      const candidates = pool.members.flatMap(member => member.accounts
        .filter(account => account.models.some(model => model.id === body.model && model.provider === selectedProvider))
        .map(account => ({ deviceId: member.deviceId, connectionId: account.id })));
      if (!candidates.length) throw new Error('Selected model is not available in the Model Account Pool');
      candidates.sort((first, second) => first.deviceId.localeCompare(second.deviceId) || first.connectionId.localeCompare(second.connectionId));
      const routeKey = (responseId: string | null) => JSON.stringify([scoped.scopeId, scoped.accountId, connectionId, sessionId, selectedProvider, body.model, responseId]);
      const find = (ref: AccountRef | undefined) => candidates.find(candidate =>
        ref?.deviceId === candidate.deviceId && ref.connectionId === candidate.connectionId);
      const previousId = 'previous_response_id' in body ? body.previous_response_id : null;
      if (previousId != null && !validId(previousId)) throw new Error('Invalid Model Account Pool response reference');
      const upstream = previousId != null ? find(routes.get(routeKey(previousId))) :
        find(routes.get(routeKey(null))) ?? candidates[parseInt((await digest(routeKey(null))).slice(0, 8), 16) % candidates.length];
      if (!upstream) throw new Error('Original Model Account Pool response is unavailable');
      const current = getContext();
      if (current.accountId !== scoped.accountId || current.scopeId !== scoped.scopeId || signal.aborted)
        throw new Error('Shared model account changed');
      let completedResponse: string | undefined;
      // Resolve the wire format only after matching the signed manifest and
      // original route. Never trust a protocol hint from the Responses body.
      const protocol = poolMemberProtocol(upstream.connectionId);
      if (requestProtocol(body) !== 'responses') throw Error('Invalid local model request protocol');
      let requestBody = body;
      if (protocol === 'anthropic-messages') {
        if (previousId != null) throw Error('Claude needs the full conversation');
        if (selectedProvider !== 'claude' ||
            !translatedMessages || typeof translatedMessages !== 'object' ||
            !('model' in translatedMessages) || translatedMessages.model !== body.model ||
            !('messages' in translatedMessages) || !Array.isArray(translatedMessages.messages) ||
            !('stream' in translatedMessages) || translatedMessages.stream !== true)
          throw Error('Claude needs a complete Messages request from this phone');
        requestBody = { model: body.model, input: translatedMessages, stream: true,
          metadata: { aglit_protocol: protocol, path: 'messages', anthropic_version: '2023-06-01' } } as unknown as RuntimeApi.ModelResponseRequest;
      }
      await api.streamTeamPoolAccount(upstream.deviceId, pool.teamId, upstream.connectionId, requestBody, signal, async payload => {
        if (payload && typeof payload === 'object' && '_aglitSse' in payload && payload._aglitSse === 2 && 'data' in payload) {
          const event = payload.data as { type?: unknown; response?: { id?: unknown } } | undefined;
          if (event?.type === 'response.completed' && validId(event.response?.id)) completedResponse = event.response.id;
        }
        await receive(payload, protocol);
      });
      if (protocol === 'anthropic-messages') rememberRoute(routeKey(null), upstream);
      if (completedResponse) {
        rememberRoute(routeKey(null), upstream);
        rememberRoute(routeKey(completedResponse), upstream);
      }
    },
    async connections() {
      if (!delegatedCatalog || !delegatedCredential) return [];
      // Reuse native pins/enrollment even when login restored no live device session.
      // Discovery never opens a verification UI or changes the selected computer.
      const captured = getContext();
      const employees = roster().slice(0, 64);
      const rows: Array<{ id: string; name: string; kind: 'remote'; device_id: string; available: boolean;
        models: Array<{ id: string; name: string; provider: 'codex' }> } | undefined> = new Array(employees.length);
      const controller = new AbortController();
      // Each computer checks team membership with the account server before it answers, which can
      // take up to ~15 s; ask every computer at once and allow that before giving up on the pool.
      const timer = setTimeout(() => controller.abort(), 30000);
      let next = 0;
      const discover = async () => {
        while (!controller.signal.aborted && next < employees.length) {
          const index = next++;
          try {
            const models = await catalog(employees[index].id, controller.signal, false);
            // Only the owner's current published catalog establishes a model source.
            // Enrollment and pairing establish transport access, not proxy delegation.
            if (models.length) rows[index] = { id: 'remote:' + employees[index].id,
              name: 'Proxy through ' + employees[index].name, kind: 'remote',
              device_id: employees[index].id, available: true, models };
          } catch { /* Failed or revoked discovery cannot fabricate a model connection. */ }
        }
      };
      try { await Promise.all(employees.map(() => discover())); }
      finally { clearTimeout(timer); }
      const current = getContext();
      if (current.accountId !== captured.accountId || current.scopeId !== captured.scopeId)
        throw new Error('Shared model account changed');
      return rows.filter((row): row is NonNullable<typeof row> => Boolean(row &&
        current.deviceIds.includes(row.device_id) && roster().some(employee => employee.id === row.device_id)));
    },
    async tokens(deviceId: string, model: string, requestId: string, expected?: { ownerId: string; accountId: string; upstreamId: string }, signal?: AbortSignal) {
      if (!validId(model, 128) || !/^[a-f0-9-]{36}$/.test(requestId)) throw new Error('Invalid shared model selection');
      const result = await request(deviceId, 'credential', { model, request_id: requestId }, signal);
      if (result.provider !== 'codex' || result.baseUrl !== 'https://chatgpt.com/backend-api/codex' ||
          !validId(result.apiKey, 65536) || !validId(result.upstreamAccountId) || !validId(result.ownerId) || !validId(result.accountId) ||
          !Array.isArray(result.models) || !result.models.some((row: any) => row?.id === model && row.gatewayModel === model) ||
          result.expiresAt !== undefined && (typeof result.expiresAt !== 'number' || result.expiresAt <= Date.now()))
        throw new Error('Published shared Codex account unavailable');
      const identity = { ownerId: result.ownerId, accountId: result.accountId, upstreamId: result.upstreamAccountId };
      if (expected && Object.keys(identity).some(key => identity[key as keyof typeof identity] !== expected[key as keyof typeof identity]))
        throw new Error('Original shared model account changed');
      return { identity, tokens: { accessToken: result.apiKey, chatgptAccountId: result.upstreamAccountId } satisfies SharedCodexTokens };
    },
    requestId: () => Crypto.randomUUID(),
  };
  return api;
}
