import type { VoiceUpstream, VoiceUpstreamHandlers } from './voice-bridge/providers/types';
import { createHash, randomUUID } from 'node:crypto';
import type { LiteLLMAccountBinding } from './litellm-account-transport';
import type { RuntimeApi } from '@aglit-ai/types';
type ModelConnection = RuntimeApi.ModelConnection;
type ModelConnectionSnapshot = RuntimeApi.ModelConnectionSnapshot;
type ModelEndpointCatalog = RuntimeApi.ModelEndpointCatalog;
type ModelResponseRequest = RuntimeApi.ModelResponseRequest;
import type { ModelAccountPool, ModelConnectionState, RegisteredModelEndpoint } from './model-connection-store';
import { selectModelConnection, flattenModelConnections } from '../../../provider/model-connections.cjs';
import { localModelPools, nativeVoiceAccountAvailable } from './local-model-pools';
export type ModelDispatch = { response: Response; release(): Promise<void> };
export type ModelAccessCredential = LiteLLMAccountBinding & { expiresAt?: number };
/** Backend-only original-device capability; never serialized into a catalogue. */
export type NativeVoiceAccount = {
  provider?: 'codex' | 'grok' | 'gemini' | 'claude';
  voice?: string;
  openVoice?(options: { voice: string; signal: AbortSignal; handlers: VoiceUpstreamHandlers }): VoiceUpstream;
  connectionId: string;
  namespace: string;
  assertCurrent(): Promise<void>;
  headers(): Promise<Record<string, string>>;
};
export type NativeConsumerVoiceBinding = {
  provider: 'claude' | 'gemini'; ownerId: string; accountId: string; revision: string; voice?: string;
  open(options: { voice: string; signal: AbortSignal; handlers: VoiceUpstreamHandlers }): VoiceUpstream;
};
export type ModelCredentialInfo = { email: string | null; location: string; kind?: 'oauth' | 'api_key' };
export type LocalModelConnection = ModelConnection & { credentialInfo?: ModelCredentialInfo; readNativeVoice?(): Promise<NativeConsumerVoiceBinding>; readCredential?(model: string, requestId?: string): Promise<ModelAccessCredential>; accountRevision?: string; expiresAt?: number; dispatch(body: ModelResponseRequest, signal: AbortSignal): Promise<ModelDispatch> };
export type ModelConnectionDependencies = {
  ownerId: string;
  nativeVoiceConnection?(): Promise<string | null>;
  prepareNativeVoice?(connectionId: string): Promise<void>;
  employee?: {name: string; email: string};
  scopeId: string;
  assertOwner(): Promise<unknown>;
  state(action: string, payload: Record<string, unknown>): Promise<ModelConnectionState>;
  local(connectionIds?: readonly string[], codexModel?: string): Promise<LocalModelConnection[]>;
  dispatchCredential?(body: ModelResponseRequest, signal: AbortSignal, readBinding: () => Promise<ModelAccessCredential>): Promise<ModelDispatch>;
  endpoints?(): Promise<RegisteredModelEndpoint[]>;
  remote(endpoint: RegisteredModelEndpoint, path: 'catalog' | 'credentials' | 'responses', body: unknown, signal?: AbortSignal, authentication?: { challenge_id?: string; code?: string }): Promise<Response>;
};
const automaticPoolPrefix = 'local:pool:auto:';

function automaticModelPools(accounts: readonly LocalModelConnection[]): ModelAccountPool[] {
  const membersByProvider = new Map<string, Map<string, string>>();
  for (const account of [...accounts].sort((a, b) => a.id.localeCompare(b.id))) {
    if (!account.readCredential || account.id.startsWith('local:pool:') ||
        (account.expiresAt ?? Infinity) <= Date.now()) continue;
    const providers = new Set(account.models.map(model => model.provider));
    const provider = account.models[0]?.provider;
    if (providers.size !== 1 || !provider || !/^[a-z0-9._-]+$/.test(provider)) continue;
    const members = membersByProvider.get(provider) ?? new Map();
    const identity = account.account_key ?? account.id;
    if (!members.has(identity)) members.set(identity, account.id);
    membersByProvider.set(provider, members);
  }
  return [...membersByProvider].map(([provider, members]) => ({
    id: automaticPoolPrefix + provider,
    name: 'Pool (Rotate across accounts)',
    connection_ids: [...members.values()],
  }));
}

const unavailable = () => Object.assign(Error('Model connection unavailable'), { code: 'MODEL_CONNECTION_UNAVAILABLE' });
export class ModelConnectionService {
  constructor(private readonly deps: ModelConnectionDependencies) {
    if (!deps.ownerId || !deps.scopeId) throw unavailable();
  }
  async assertCurrentOwner() { await this.deps.assertOwner(); }
  async acquireNativeVoiceAccount(connectionId?: string): Promise<NativeVoiceAccount> {
    await this.deps.assertOwner();
    const voicePreference = await this.deps.nativeVoiceConnection?.() ?? null;
    if (voicePreference && !connectionId) connectionId = voicePreference;
    if (connectionId?.startsWith('local:voice:')) { await this.deps.prepareNativeVoice?.(connectionId); await this.deps.assertOwner(); }
    const assertVoicePreference = async () => { if ((await this.deps.nativeVoiceConnection?.() ?? null) !== voicePreference) throw unavailable(); };
    const state = await this.state();
    const local = await this.local();
    const requested = connectionId ?? state.preferred_connection_id;
    if (requested?.startsWith('account:')) {
      const account = flattenModelConnections(local.map(value => this.accountView(value))).find(value => value.id === requested);
      if (!account?.available || !account.routing_connection_id) throw unavailable();
      connectionId = account.routing_connection_id;
    }
    const nativeOnly = connectionId && local.find(value => value.id === connectionId && value.readNativeVoice && nativeVoiceAccountAvailable(value));
    const selected = nativeOnly ? { status: 'selected', connection_id: nativeOnly.id } : selectModelConnection(local, connectionId ?? state.preferred_connection_id);
    if (selected.status !== 'selected') throw unavailable();
    connectionId = selected.connection_id!;
    const pool = this.poolDefinition(state, local, connectionId);
    // Select only a currently eligible member of this authorized pool. A call
    // retains that account; token refresh may not switch its upstream identity.
    const accountId = pool ? pool.connection_ids.find(id => local.some(value =>
      value.id === id && !id.startsWith('local:pool:') && nativeVoiceAccountAvailable(value))) : connectionId;
    const own = local.find(value => value.id === accountId);
    const model = own?.models.find(value => ['codex', 'grok', 'gemini', 'claude'].includes(value.provider));
    if (!own || !nativeVoiceAccountAvailable(own) || !model && !own.readNativeVoice ||
        connectionId.startsWith('local:pool:') && !pool) throw unavailable();
    if (own.readNativeVoice) {
      const first = await own.readNativeVoice();
      if (!['claude', 'gemini'].includes(first.provider) || first.ownerId !== this.deps.ownerId || model && first.provider !== model.provider || !first.accountId || !first.revision) throw unavailable();
      const original = { provider: first.provider, accountId: first.accountId, revision: first.revision, voice: first.voice };
      const read = async () => {
        await this.deps.assertOwner();
        await assertVoicePreference();
        const currentState = await this.state();
        if (currentState.preferred_connection_id !== state.preferred_connection_id || pool &&
            JSON.stringify(this.poolDefinition(currentState, connectionId.startsWith(automaticPoolPrefix) ? await this.deps.local() : [], connectionId)) !== JSON.stringify(pool)) throw unavailable();
        const current = (await this.local()).find(value => value.id === accountId);
        if (!current || !nativeVoiceAccountAvailable(current) || !current.readNativeVoice ||
            model && !current.models.some(value => value.id === model.id && value.provider === model.provider)) throw unavailable();
        const binding = await current.readNativeVoice(); await this.deps.assertOwner();
        if (binding.ownerId !== this.deps.ownerId || binding.provider !== original.provider || binding.accountId !== original.accountId || binding.revision !== original.revision || binding.voice !== original.voice) throw unavailable();
        return binding;
      };
      await read();
      return { connectionId, provider: first.provider, voice: first.voice,
        namespace: createHash('sha256').update(JSON.stringify([this.deps.ownerId, this.deps.scopeId, connectionId, accountId, original])).digest('hex'),
        assertCurrent: async () => { await read(); }, headers: async () => { await read(); return {}; },
        openVoice: options => first.open(options),
      };
    }
    if (!model) throw unavailable();
    const read = async () => {
      await this.deps.assertOwner();
      const currentState = await this.state();
      if (currentState.preferred_connection_id !== state.preferred_connection_id || pool &&
          JSON.stringify(this.poolDefinition(currentState, connectionId.startsWith(automaticPoolPrefix) ? await this.deps.local() : [], connectionId)) !== JSON.stringify(pool)) throw unavailable();
      const current = (await this.local()).find(value => value.id === accountId);
      if (!current || !nativeVoiceAccountAvailable(current) || !current.readCredential ||
          !current.models.some(value => value.id === model.id && value.provider === model.provider)) throw unavailable();
      const binding = await current.readCredential(model.id);
      await this.deps.assertOwner();
      const providerMatches = model.provider === 'codex'
        ? binding.provider === 'codex' && binding.baseUrl === 'https://chatgpt.com/backend-api/codex' &&
          typeof binding.upstreamAccountId === 'string' && Boolean(binding.upstreamAccountId) &&
          binding.upstreamAccountId.length <= 256 && !/[\x00-\x1f\x7f]/.test(binding.upstreamAccountId)
        : model.provider === 'grok'
          ? binding.provider === 'xai' && ['https://api.x.ai/v1', 'https://cli-chat-proxy.grok.com/v1'].includes(binding.baseUrl)
          : binding.provider === 'gemini' && binding.baseUrl === 'https://generativelanguage.googleapis.com/v1beta';
      if (binding.ownerId !== this.deps.ownerId || !providerMatches || !binding.accountId ||
          typeof binding.apiKey !== 'string' || !binding.apiKey || binding.apiKey.length > 65536 ||
          /[\x00-\x1f\x7f]/.test(binding.apiKey) || binding.expiresAt !== undefined &&
          (!Number.isFinite(binding.expiresAt) || binding.expiresAt <= Date.now())) throw unavailable();
      return binding;
    };
    const first = await read();
    const original = { accountId: first.accountId, upstreamAccountId: first.upstreamAccountId };
    const namespace = createHash('sha256').update(JSON.stringify([
      this.deps.ownerId, this.deps.scopeId, connectionId, accountId, original.accountId, original.upstreamAccountId,
    ])).digest('hex');
    const current = async () => {
      const binding = await read();
      if (binding.accountId !== original.accountId || binding.upstreamAccountId !== original.upstreamAccountId)
        throw unavailable();
      return binding;
    };
    return { namespace, connectionId, provider: model.provider as 'codex' | 'grok' | 'gemini',
      assertCurrent: async () => { await current(); },
      headers: async () => { const binding = await current(); return {
        authorization: 'Bearer ' + binding.apiKey, ...(model.provider === 'codex' ? { 'chatgpt-account-id': binding.upstreamAccountId! } : {}),
      }; },
    };
  }
  private async state() { await this.deps.assertOwner(); return this.deps.state('read', { ownerId: this.deps.ownerId }); }
  private poolDefinition(
    state: ModelConnectionState, accounts: readonly LocalModelConnection[], connectionId: string,
  ): ModelAccountPool | undefined {
    return connectionId.startsWith(automaticPoolPrefix)
      ? automaticModelPools(accounts).find(pool => pool.id === connectionId)
      : state.pools?.find(pool => pool.id === connectionId);
  }
  private async local(connectionId?: string, codexModel?: string) {
    const state = await this.state();
    const configured = state.pools ?? [];
    const automatic = connectionId?.startsWith(automaticPoolPrefix);
    // A specific account or named pool can load only its members.
    const connectionIds = connectionId && !automatic
      ? configured.find(pool => pool.id === connectionId)?.connection_ids ?? [connectionId] : undefined;
    await this.deps.assertOwner();
    const values = await this.deps.local(connectionIds, codexModel);
    await this.deps.assertOwner();
    if (new Set(values.map(value => value.id)).size !== values.length ||
        values.some(value => value.kind !== 'local' || !value.id.startsWith('local:'))) throw unavailable();
    const pools = [...configured, ...automaticModelPools(values)].filter(pool => !connectionId || pool.id === connectionId);
    return [...values, ...localModelPools({ ownerId: this.deps.ownerId, scopeId: this.deps.scopeId, pools, accounts: values,
      assertOwner: this.deps.assertOwner, readAccounts: () => this.deps.local(connectionIds, codexModel),
      readPool: async id => this.poolDefinition(
        await this.state(), id.startsWith(automaticPoolPrefix) ? await this.deps.local(undefined, codexModel) : [], id,
      ),
    })];
  }
  private async endpoints(state: ModelConnectionState) {
    await this.deps.assertOwner();
    const enrolled = await this.deps.endpoints?.() ?? [];
    await this.deps.assertOwner();
    // A saved identity pin is never silently replaced by inventory changes.
    return [...new Map([...enrolled,...state.endpoints].map(value => [value.id,value])).values()];
  }
  private accountLabel(connection?: LocalModelConnection) {
    if (connection?.account_key) return connection.credentialInfo?.email ?? connection.name;
    if (!this.deps.employee) return connection?.name;
    if (connection?.readNativeVoice && !connection.models.length) return this.deps.employee.name + "'s " + connection.name;
    const email = connection?.credentialInfo?.email ?? this.deps.employee.email;
    const label = this.deps.employee.name + "'s (" + email + ")";
    return connection?.credentialInfo?.kind === 'api_key' ? label + ' · ' + connection.name + ' API key' : label;
  }
  private accountView(connection: LocalModelConnection): ModelConnection {
    return {id:connection.id,name:connection.id.startsWith('local:pool:') ? connection.name : this.accountLabel(connection)??connection.name,kind:'local',
      ...(connection.account_key ? {account_key:connection.account_key} : {}),
      available:connection.available && (connection.expiresAt??Infinity)>Date.now(),
      ...(connection.native_voice!==undefined?{native_voice:connection.native_voice}:{}),
      models:connection.models.map(model=>({id:model.id,name:model.name,provider:model.provider,transport:connection.readCredential?'provider-credential' as const:'private-endpoint' as const}))};
  }
  async snapshot(model?: string, routing?: { connectionId?: string; provider?: string; configuredCodexModel?: boolean }): Promise<ModelConnectionSnapshot> {
    const state = await this.state();
    const chosen = routing?.connectionId || state.preferred_connection_id;
    const codexModel = routing?.configuredCodexModel && routing.provider === 'codex' ? model : undefined;
    const requestedRemote = routing && chosen?.startsWith('remote:') ? chosen : undefined;
    const local = requestedRemote ? [] : await this.local(routing && chosen?.startsWith('local:') ? chosen : undefined, codexModel);
    const localViews = local.map(connection => this.accountView(connection));
    const localAccount = routing && chosen?.startsWith('account:') &&
      flattenModelConnections(localViews, model).some(connection =>
        connection.id === chosen && connection.available && connection.models.some(entry =>
          (!model || entry.id === model) && (!routing.provider || entry.provider === routing.provider) &&
          (!codexModel || entry.transport === 'provider-credential')));
    const localOnly = routing && (chosen ? chosen.startsWith('local:') || localAccount : localViews.some(connection =>
      connection.available && connection.models.some(entry =>
        (!model || entry.id === model) && (!routing.provider || entry.provider === routing.provider))));
    const endpoints = localOnly ? [] : (await this.endpoints(state)).filter(endpoint =>
      !requestedRemote || requestedRemote === endpoint.id || requestedRemote.startsWith(endpoint.id + ':'),
    );
    const remote = await Promise.all(endpoints.map(async endpoint => {
      let models: ModelEndpointCatalog['data'] = [];let name=endpoint.name;let accounts: ModelConnection[]|undefined;
      try {
        const response = await this.deps.remote(endpoint, 'catalog', {}, AbortSignal.timeout(10000));
        if (!response.ok) throw unavailable();
        const data = await this.readCatalog(response); models = data.data;name=data.name??name;accounts=data.accounts;
      } catch { /* Offline, revoked and failed identity checks remain unavailable. */ }
      const host={ ...endpoint, name, kind: 'remote' as const, available: models.length > 0, models };
      if (!accounts?.length) return [host];
      const views=accounts.map(account=>({...endpoint,
        id:endpoint.id+':'+createHash('sha256').update(account.id).digest('hex').slice(0,16),
        name:account.name,kind:'remote' as const,available:account.available,models:account.models,
        source_connection_id:account.id,...(account.account_key?{account_key:account.account_key}:{}),
        ...(account.native_voice!==undefined?{native_voice:false}:{} )}));
      // A prior host-default preference remains valid; new selectors show each account.
      return state.preferred_connection_id===host.id || requestedRemote===host.id ? [host,...views] : views;
    }));
    await this.deps.assertOwner();
    const raw = [...localViews, ...remote.flat()];
    const connections: ModelConnection[] = routing?.connectionId && /^(local|remote):/.test(routing.connectionId)
      ? raw : flattenModelConnections(raw, model);
    const requested = routing?.connectionId || state.preferred_connection_id;
    const preferred = connections.find(value => value.id === requested ||
      value.connection_ids?.includes(requested ?? ''))?.id ?? requested;
    const published = this.publications(local);
    return { revision: state.revision, proxying_enabled: true, serving_enabled: published.length > 0,
      preferred_connection_id: state.preferred_connection_id, published_models: published, pools: state.pools ?? [], connections,
      selection: selectModelConnection(connections, preferred, model) };
  }
  private publications(local: LocalModelConnection[]) {
    return local.filter(value => value.available && (value.expiresAt ?? Infinity) > Date.now()).flatMap(value =>
      value.models.map(model => ({ connection_id: value.id, model_id: model.id })));
  }
  /** Explicit projection: never serialize native callbacks, bindings or tokens. */
  async credentials() {
    const local = await this.local();
    await this.deps.assertOwner();
    return local.filter(value => !value.id.startsWith('local:pool:') && (value.credentialInfo || value.readCredential)).map(value => ({
      connection_id: value.id, name: this.accountLabel(value)??value.name, available: value.available,
      providers: [...new Set(value.models.map(model => model.provider))],
      email: value.credentialInfo?.email ?? null, location: value.credentialInfo?.location ?? null,kind:value.credentialInfo?.kind??'oauth',
    }));
  }
  private async readCatalog(response: Response): Promise<ModelEndpointCatalog> {
    const reader = response.body?.getReader(); if (!reader) throw unavailable();
    const chunks: Uint8Array[] = []; let size = 0;
    try { for (;;) { const next = await reader.read(); if (next.done) break;
      size += next.value.byteLength; if (size > 262144) throw unavailable(); chunks.push(next.value); }
      const data = JSON.parse(Buffer.concat(chunks).toString('utf8')) as ModelEndpointCatalog;
      if (data.object !== 'list' || data.name !== undefined && (typeof data.name !== 'string' || data.name.length > 400) || !Array.isArray(data.data) ||
          data.data.some(value => !value || typeof value.id !== 'string' || !value.id || value.id.length > 256 ||
            typeof value.name !== 'string' || value.name.length > 200 || typeof value.provider !== 'string' || value.provider.length > 200 ||
            !['provider-credential','private-endpoint'].includes(value.transport ?? '')) ||
          new Set(data.data.map(value => value.id)).size !== data.data.length) throw unavailable();
      if(data.accounts!==undefined){
        if(!Array.isArray(data.accounts)||data.accounts.length>128||new Set(data.accounts.map(value=>value.id)).size!==data.accounts.length)throw unavailable();
        for(const account of data.accounts)if(!account||typeof account.id!=='string'||!/^local:[A-Za-z0-9._:-]{1,180}$/.test(account.id)||
          account.kind!=='local'||typeof account.name!=='string'||account.name.length>400||typeof account.available!=='boolean'||
          account.account_key!==undefined&&!/^[a-f0-9]{64}$/.test(account.account_key)||
          !Array.isArray(account.models)||account.models.length>512||new Set(account.models.map(value=>value.id)).size!==account.models.length||
          account.models.some(model=>!model||!data.data.some(value=>value.id===model.id&&value.provider===model.provider)))throw unavailable();
      }
      // Only allowlisted model metadata can leave the verified private catalog.
      return {object:'list',...(data.name?{name:data.name}:{}),data:data.data.map(model=>({id:model.id,name:model.name,provider:model.provider,transport:model.transport})),
        ...(data.accounts?{accounts:data.accounts.map(account=>({id:account.id,name:account.name,kind:'local' as const,available:account.available,
          ...(account.account_key?{account_key:account.account_key}:{}),
          models:account.models.map(model=>({...data.data.find(value=>value.id===model.id&&value.provider===model.provider)!}))}))}:{})};
    } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
  }
  async register(input: { device_id: string; name: string; identity_fingerprint: string; expected_revision: number; challenge_id?: string; code?: string }) {
    await this.deps.assertOwner();
    const endpoint = { id: 'remote:' + input.device_id, name: input.name, device_id: input.device_id, identity_fingerprint: input.identity_fingerprint };
    // Prove the pinned encrypted owner channel and live catalog before persisting.
    const response = await this.deps.remote(endpoint, 'catalog', {}, undefined, { challenge_id: input.challenge_id, code: input.code });
    if (!response.ok) throw unavailable();
    if (!(await this.readCatalog(response)).data.length) throw unavailable();
    await this.deps.assertOwner();
    await this.deps.state('register', { ownerId: this.deps.ownerId, endpoint, expected_revision: input.expected_revision });
    return this.snapshot();
  }
  async setProxying(enabled: boolean, expected_revision: number) {
    await this.deps.assertOwner();
    if (!enabled) throw Error('Detected accounts are proxyable automatically. Disconnect the provider account to stop serving it.');
    await this.deps.state('set-proxying',{ownerId:this.deps.ownerId,enabled,expected_revision});return this.snapshot();
  }
  async prefer(connection_id: string | null, expected_revision: number) {
    const snapshot = await this.snapshot();
    if (connection_id !== null && !snapshot.connections.some(value => value.id === connection_id && value.available && value.models.length)) throw unavailable();
    await this.deps.assertOwner();
    await this.deps.state('prefer', { ownerId: this.deps.ownerId, connection_id, expected_revision }); return this.snapshot();
  }
  async remove(connection_id: string, expected_revision: number) {
    await this.deps.assertOwner();
    await this.deps.state('remove', { ownerId: this.deps.ownerId, connection_id, expected_revision }); return this.snapshot();
  }
  async savePool(input: { id: string; name: string; connection_ids: string[]; expected_revision: number }) {
    await this.deps.assertOwner();
    const accounts = await this.deps.local(); await this.deps.assertOwner();
    if (!Array.isArray(input.connection_ids) || input.connection_ids.some(id => id.startsWith('local:pool:') || !accounts.some(value => value.id === id && value.readCredential))) throw unavailable();
    if (new Set(accounts.filter(value => input.connection_ids.includes(value.id)).flatMap(value => value.models.map(model => model.id))).size > 512)
      throw Error('A model account pool supports at most 512 distinct models');
    const providers = new Set(accounts.filter(value => input.connection_ids.includes(value.id)).flatMap(value => value.models.map(model => model.provider)));
    if (providers.size !== 1) throw Error('Choose accounts from the same provider for a pool');
    const { expected_revision, ...pool } = input;
    await this.deps.state('save-pool', { ownerId: this.deps.ownerId, pool, expected_revision }); return this.snapshot();
  }
  async publish(input: { connection_id: string; model_id: string; published: boolean; expected_revision: number }) {
    await this.deps.assertOwner();
    if (!input.published) throw Error('Detected accounts are proxyable automatically. Disconnect the provider account to stop serving it.');
    if (input.published) {
      const connection = (await this.local()).find(value => value.id === input.connection_id);
      if (!connection?.available || !connection.models.some(model => model.id === input.model_id)) throw unavailable();
    }
    await this.deps.state('publish', { ownerId: this.deps.ownerId, ...input }); return this.snapshot();
  }
  async unpublishAll(expected_revision: number) {
    await this.deps.assertOwner();
    throw Error('Detected accounts are proxyable automatically. Disconnect provider accounts to stop serving them.');
  }
  async assertPublished(modelId?: string, connectionId?: string) {
    const state = await this.state();
    const published_models = this.publications(await this.local(connectionId));
    if (modelId && !published_models.some(value => value.model_id === modelId && (!connectionId || value.connection_id === connectionId))) throw unavailable();
    return { ...state, proxying_enabled: true, serving_enabled: published_models.length > 0, published_models };
  }
  async catalog(): Promise<ModelEndpointCatalog> {
    const local = await this.local();
    await this.deps.assertOwner();
    const serving = local.filter(connection => connection.available && connection.models.length &&
      (connection.expiresAt ?? Infinity) > Date.now());
    const data = new Map<string, ModelEndpointCatalog['data'][number]>();
    for (const connection of serving) for (const model of connection.models)
      data.set(model.id, { ...model, transport: connection.readCredential ? 'provider-credential' : 'private-endpoint' });
    return { object:'list', ...(this.accountLabel()?{name:this.accountLabel()}:{}),
      accounts:serving.map(connection=>this.accountView(connection)), data:[...data.values()] };
  }
  async dispatch(body: ModelResponseRequest, signal: AbortSignal, serving = false): Promise<ModelDispatch> {
    if (body.connection_id?.startsWith('account:')) {
      // Resolve before dispatch, never replay a request after inference starts.
      const account = (await this.snapshot(body.model, { connectionId: body.connection_id })).connections.find(value => value.id === body.connection_id);
      if (!account?.available || !account.routing_connection_id || serving) throw unavailable();
      return this.dispatch({...body,connection_id:account.routing_connection_id},signal);
    }
    const state = await this.state();
    const chosen = body.connection_id ?? (serving && !state.preferred_connection_id?.startsWith('local:') ? null : state.preferred_connection_id);
    if (chosen?.startsWith('account:')) return this.dispatch({...body,connection_id:chosen},signal,serving);
    const local = !serving && chosen?.startsWith('remote:') ? [] : await this.local(chosen?.startsWith('local:') ? chosen : undefined);
    if (serving && body.connection_id) await this.assertPublished(body.model, body.connection_id);
    const localCandidates = local.filter(value => (value.expiresAt ?? Infinity) > Date.now());
    const localSelection = selectModelConnection(localCandidates, chosen, body.model);
    const candidates = serving || chosen?.startsWith('local:') || localSelection.status === 'selected'
      ? localCandidates : (await this.snapshot(body.model,{connectionId:chosen ?? undefined})).connections;
    const selection = selectModelConnection(candidates, chosen, body.model);
    if (selection.status !== 'selected') throw Object.assign(Error(selection.status), { code: selection.status === 'choice-required' ? 'MODEL_CONNECTION_CHOICE' : 'MODEL_CONNECTION_UNAVAILABLE' });
    const { connection_id: _, ...request } = body;
    await this.deps.assertOwner(); if (signal.aborted) throw unavailable();
    const own = local.find(value => value.id === selection.connection_id);
    if (own) {
      if (serving) {
        await this.assertPublished(body.model, own.id);
      }
      return own.dispatch(request as ModelResponseRequest, signal);
    }
    const selectedConnection=candidates.find(value=>value.id===selection.connection_id);
    if (!selectedConnection?.device_id) throw unavailable();
    const endpoint = (await this.endpoints(state)).find(value => value.device_id === selectedConnection?.device_id && value.identity_fingerprint===selectedConnection.identity_fingerprint); if (!endpoint) throw unavailable();
    const assertRegistered = async () => {
      const current = await this.state();
      if (!(await this.endpoints(current)).some(value => value.id === endpoint.id &&
          value.device_id === endpoint.device_id && value.identity_fingerprint === endpoint.identity_fingerprint)) throw unavailable();
    };
    if (!this.deps.dispatchCredential) throw unavailable();
    const requestId = randomUUID();
    return this.deps.dispatchCredential(request as ModelResponseRequest, signal, async () => {
      await assertRegistered();
      return this.accessCredential(request.model, selection.connection_id!, requestId);
    });
  }

  /** Native access-token handoff. Inference stays on the requesting device. */
  async accessCredential(model: string, connectionId: string, requestId: string, configuredLocalCodex = false): Promise<ModelAccessCredential> {
    await this.deps.assertOwner();
    if (connectionId.startsWith('account:')) {
      const routing = configuredLocalCodex
        ? { connectionId, provider: 'codex', configuredCodexModel: true }
        : { connectionId };
      const account = (await this.snapshot(model, routing)).connections.find(value => value.id === connectionId);
      if (!account?.available || !account.routing_connection_id) throw unavailable();
      return this.accessCredential(model, account.routing_connection_id, requestId, configuredLocalCodex);
    }
    if (connectionId.startsWith('local:'))
      return this.readLocalCredential(model, requestId, connectionId, configuredLocalCodex);
    const snapshot = await this.snapshot(model, { connectionId });
    const selected = snapshot.connections.find(value => (value.id === connectionId || value.connection_ids?.includes(connectionId)) && value.available &&
      value.models.some(value => value.id === model));
    const state = await this.state();
    const endpoint = (await this.endpoints(state)).find(value => value.device_id === selected?.device_id &&
      value.identity_fingerprint === selected?.identity_fingerprint);
    if (!endpoint) throw unavailable();
    const response = await this.deps.remote(endpoint, 'credentials', { model, request_id: requestId,
      ...(selected?.source_connection_id ? { connection_id: selected.source_connection_id } : {}) }, AbortSignal.timeout(15000));
    const reader = response.body?.getReader();
    if (!response.ok || !reader) { await response.body?.cancel(); throw unavailable(); }
    const chunks: Uint8Array[] = []; let size = 0;
    try {
      for (;;) { const next = await reader.read(); if (next.done) break;
        size += next.value.length; if (size > 131072) { next.value.fill(0); throw unavailable(); } chunks.push(next.value); }
      const bytes = Buffer.concat(chunks);
      let credential: ModelAccessCredential;
      try { credential = JSON.parse(bytes.toString('utf8')); } finally { bytes.fill(0); }
      await this.deps.assertOwner();
      if (!(await this.endpoints(await this.state())).some(value => value.id === endpoint.id &&
          value.device_id === endpoint.device_id && value.identity_fingerprint === endpoint.identity_fingerprint) ||
          !credential || credential.ownerId !== this.deps.ownerId || typeof credential.accountId !== 'string' || !credential.accountId ||
          credential.expiresAt !== undefined && (!Number.isFinite(credential.expiresAt) || credential.expiresAt <= Date.now())) throw unavailable();
      return credential;
    } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); for (const bytes of chunks) bytes.fill(0); }
  }

  async credential(model: string, requestId?: string, connectionId?: string): Promise<ModelAccessCredential> {
    return this.readLocalCredential(model, requestId, connectionId, false);
  }

  private async readLocalCredential(model: string, requestId: string | undefined, connectionId: string | undefined, configuredLocalCodex: boolean) {
    // Only local native execution can use an exact-model read. Remote credential
    // requests still pass through the original device's publication checks.
    const state = configuredLocalCodex ? await this.state() : await this.assertPublished(model, connectionId);
    const local = await this.local(connectionId, configuredLocalCodex ? model : undefined);
    const selection = selectModelConnection(local.filter(value => (value.expiresAt ?? Infinity) > Date.now()),
      connectionId ?? (state.preferred_connection_id?.startsWith('local:') ? state.preferred_connection_id : null), model);
    if (selection.status !== 'selected') throw unavailable();
    const connection = local.find(value => value.id === selection.connection_id);
    if (!connection?.available || !connection.readCredential || !connection.models.some(value => value.id === model)) throw unavailable();
    if (!configuredLocalCodex) await this.assertPublished(model, connection.id);
    const credential = await connection.readCredential(model, requestId);
    if (configuredLocalCodex) {
      if (credential.provider !== 'codex' || credential.baseUrl !== 'https://chatgpt.com/backend-api/codex' ||
          !this.publications(await this.local(connectionId, model)).some(value =>
            value.connection_id === connection.id && value.model_id === model)) throw unavailable();
    } else {
      await this.assertPublished(model, connection.id);
    }
    await this.deps.assertOwner();
    if (credential.ownerId !== this.deps.ownerId || credential.expiresAt !== undefined && credential.expiresAt <= Date.now()) throw unavailable();
    return { ...credential, models: credential.models.filter(value => value.id === model) };
  }
}
