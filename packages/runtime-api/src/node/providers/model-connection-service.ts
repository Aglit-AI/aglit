import type { VoiceUpstream, VoiceUpstreamHandlers } from './voice-bridge/providers/types';
import { createHash } from 'node:crypto';
import type { LiteLLMAccountBinding } from './litellm-account-transport';
import type { RuntimeApi } from '@aglit-ai/types';
type ModelConnection = RuntimeApi.ModelConnection;
type ModelConnectionSnapshot = RuntimeApi.ModelConnectionSnapshot;
type ModelEndpointCatalog = RuntimeApi.ModelEndpointCatalog;
type ModelResponseRequest = RuntimeApi.ModelResponseRequest;
import type { ModelConnectionState, RegisteredModelEndpoint } from './model-connection-store';
import { selectModelConnection, flattenModelConnections } from '../../../provider/model-connections.cjs';
import { dispatchModelPool, managedId } from './model-pool-failover';
import { sharedAccountHandling } from '../../../provider/provider-sharing.cjs';
export const nativeVoiceAccountAvailable = (value: LocalModelConnection): boolean =>
  value.available && value.native_voice === true && Boolean(value.readCredential || value.readNativeVoice) &&
  (value.expiresAt ?? Infinity) > Date.now() && (Boolean(value.readNativeVoice) || value.models.some(model => ['codex', 'grok', 'gemini', 'claude'].includes(model.provider)));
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
export type ModelAccountQuotaSnapshot = {
  windows: { usedPercent: number; windowSeconds: number; resetAt?: number }[];
  checkedAt: number;
};
export type LocalModelConnection = ModelConnection & {
  /** Local team pool paired with this device grant. Never serialized in the catalog. */
  teamPoolId?: string;
  /** False while this computer cannot serve the account to other computers (a full-proxy account whose host has no sharing credential). */ shareable?: boolean; /** On an account pool: models served by Claude Code logins, which run through the Claude Code harness. */ claudeCodeModels?: readonly string[]; acquireNativeVoice?(): Promise<NativeVoiceAccount>; credentialInfo?: ModelCredentialInfo; quota?: ModelAccountQuotaSnapshot; readNativeVoice?(): Promise<NativeConsumerVoiceBinding>; readCredential?(model: string, requestId?: string): Promise<ModelAccessCredential>; accountRevision?: string; expiresAt?: number; dispatch(body: ModelResponseRequest, signal: AbortSignal): Promise<ModelDispatch> };
export type ModelConnectionDependencies = {
  ownerId: string;
  nativeVoiceConnection?(): Promise<string | null>;
  prepareNativeVoice?(connectionId: string): Promise<void>;
  employee?: {name: string; email: string};
  scopeId: string;
  assertOwner(): Promise<unknown>;
  state(action: string, payload: Record<string, unknown>): Promise<ModelConnectionState>;
  local(connectionIds?: readonly string[], codexModel?: string, options?: { deviceOnly?: boolean }): Promise<LocalModelConnection[]>;
  dispatchCredential?(body: ModelResponseRequest, signal: AbortSignal, readBinding: () => Promise<ModelAccessCredential>): Promise<ModelDispatch>;
  catalogFolder: {
    peers(): Promise<RegisteredModelEndpoint[]>;
    writePeers(peers: RegisteredModelEndpoint[]): Promise<void>;
    read(endpoint: RegisteredModelEndpoint): Promise<ModelEndpointCatalog | undefined>;
    write(endpoint: RegisteredModelEndpoint, catalog: ModelEndpointCatalog): Promise<void>;
  };
  syncTeamCatalogs?(): Promise<void>;
  originalEndpoint?(): Promise<RegisteredModelEndpoint>;
  syncGrants(endpoint: RegisteredModelEndpoint, onEmptyLease?: (expiresAt: number) => void): Promise<ModelEndpointCatalog | undefined>;
  grantModels(endpoint: RegisteredModelEndpoint): Promise<Map<string,string[]>>;
  readGrant(endpoint: RegisteredModelEndpoint, account: string, model: string): Promise<ModelAccessCredential>;
  endpoints?(): Promise<RegisteredModelEndpoint[]>;
  teamPool?(connectionId?: string, model?: string): Promise<LocalModelConnection | undefined>;
  remote(endpoint: RegisteredModelEndpoint, path: 'catalog' | 'responses', body: unknown, signal?: AbortSignal, authentication?: { challenge_id?: string; code?: string }): Promise<Response>;
};
const unavailable = () => Object.assign(Error('Model connection unavailable'), { code: 'MODEL_CONNECTION_UNAVAILABLE' });
/** Accounts that just refused a model (pool host down, out of usage). Services are built
 * per request, so this lives here. Selection skips a cooling account while another can
 * serve the model, so later requests go straight to a working account. */
const refusedUntil = new Map<string, number>();
const refusalKey = (owner: string, id: string, model: string) => owner + '\n' + id + '\n' + model;
function coolDown(owner: string, id: string, model: string, retryAfter: string | null | undefined) {
  const seconds = Number(retryAfter);
  const ms = Math.min(600_000, Math.max(15_000, Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 60_000));
  if (refusedUntil.size >= 512) refusedUntil.delete(refusedUntil.keys().next().value!);
  refusedUntil.set(refusalKey(owner, id, model), Date.now() + ms);
}
function coolingDown(owner: string, id: string, model: string) {
  const key = refusalKey(owner, id, model), until = refusedUntil.get(key);
  if (until === undefined) return false;
  if (until > Date.now()) return true;
  refusedUntil.delete(key);
  return false;
}
/** How another computer uses this account: the declared provider row (provider/provider-sharing.cjs),
 * applied to what the account can issue. The catalog transport and publication derive from it. */
export const localAccountHandling = (connection: Pick<LocalModelConnection, 'id' | 'models' | 'readCredential' | 'shareable'>) =>
  sharedAccountHandling({ id: connection.id, models: connection.models, issuesCredential: Boolean(connection.readCredential), shareable: connection.shareable });
export async function readModelCatalog(response: Response): Promise<ModelEndpointCatalog> {
    const reader = response.body?.getReader(); if (!reader) throw unavailable();
    const chunks: Uint8Array[] = []; let size = 0;
    try { for (;;) { const next = await reader.read(); if (next.done) break;
      size += next.value.byteLength; if (size > 262144) throw unavailable(); chunks.push(next.value); }
      return projectCatalog(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
  }
export function projectCatalog(data: ModelEndpointCatalog): ModelEndpointCatalog {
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
          ...(typeof account.native_voice==='boolean'?{native_voice:account.native_voice}:{}),
          models:account.models.map(model=>({...data.data.find(value=>value.id===model.id&&value.provider===model.provider)!}))}))}:{})};
  }

export class ModelConnectionService {
  constructor(private readonly deps: ModelConnectionDependencies) {
    if (!deps.ownerId || !deps.scopeId) throw unavailable();
  }
  async assertCurrentOwner() { await this.deps.assertOwner(); }
  /** Direct provider choices never inherit a proxy endpoint or account pool. */
  async directConnection(provider: string, model?: string): Promise<ModelConnection> {
    const accounts = await this.readLocalAccounts(undefined, provider === 'codex' ? model : undefined);
    const account = accounts.find(value => value.available && (value.expiresAt ?? Infinity) > Date.now() && value.readCredential &&
      value.models.some(entry => entry.provider === provider && (!model || entry.id === model)));
    if (!account) throw unavailable();
    return this.accountView(account);
  }
  async acquireNativeVoiceAccount(connectionId?: string): Promise<NativeVoiceAccount> {
    await this.deps.assertOwner();
    const voicePreference = await this.deps.nativeVoiceConnection?.() ?? null;
    if (voicePreference && !connectionId) connectionId = voicePreference;
    if (connectionId?.startsWith('local:voice:')) { await this.deps.prepareNativeVoice?.(connectionId); await this.deps.assertOwner(); }
    const assertVoicePreference = async () => { if ((await this.deps.nativeVoiceConnection?.() ?? null) !== voicePreference) throw unavailable(); };
    const state = await this.state();
    const requested = connectionId ?? state.preferred_connection_id;
    // An explicitly selected team pool resolves its own local members. Avoid
    // probing unrelated providers on the realtime connection deadline.
    const teamOnly = requested?.startsWith('local:team-pool:') && this.deps.teamPool !== undefined;
    if (teamOnly) await this.deps.assertOwner();
    const selectedPool = teamOnly ? await this.deps.teamPool?.(requested ?? undefined) : undefined;
    if (teamOnly) await this.deps.assertOwner();
    const resolved = teamOnly ? undefined : await this.local(requested?.startsWith('local:') ? requested : undefined);
    const pool = (resolved ?? [selectedPool]).find(value => value?.id === requested && value?.acquireNativeVoice);
    if (pool?.available && pool.native_voice === true) {
      const account = await pool.acquireNativeVoice!();
      const assertSelection = async () => {
        await this.deps.assertOwner();
        await assertVoicePreference();
        if ((await this.state()).preferred_connection_id !== state.preferred_connection_id) throw unavailable();
      };
      // The pool validates its member at acquisition and again when issuing
      // headers. Validate the outer selection once at each boundary.
      await assertSelection();
      return {
        ...account,
        assertCurrent: async () => { await assertSelection(); await account.assertCurrent(); },
        headers: async () => { await assertSelection(); return account.headers(); },
      };
    }
    // Preserve local rotation when the selected pool cannot provide Voice.
    const local = resolved ?? await this.readLocalAccounts();
    if (requested?.startsWith('account:')) {
      const account = flattenModelConnections(local.map(value => this.accountView(value))).find(value => value.id === requested);
      if (!account?.available || !account.routing_connection_id) throw unavailable();
      connectionId = account.routing_connection_id;
    }
    const nativeOnly = connectionId && local.find(value => value.id === connectionId && value.readNativeVoice && nativeVoiceAccountAvailable(value));
    const voiceCandidates = requested?.startsWith('local:team-pool:') ? local.filter(nativeVoiceAccountAvailable) : local;
    const selected = nativeOnly ? { status: 'selected', connection_id: nativeOnly.id } : selectModelConnection(voiceCandidates, connectionId ?? state.preferred_connection_id);
    if (selected.status !== 'selected') throw unavailable();
    connectionId = selected.connection_id!;
    const accountId = connectionId;
    const own = local.find(value => value.id === accountId);
    const model = own?.models.find(value => ['codex', 'grok', 'gemini', 'claude'].includes(value.provider));
    if (!own || !nativeVoiceAccountAvailable(own) || !model && !own.readNativeVoice) throw unavailable();
    if (own.readNativeVoice) {
      const first = await own.readNativeVoice();
      if (!['claude', 'gemini'].includes(first.provider) || first.ownerId !== this.deps.ownerId || model && first.provider !== model.provider || !first.accountId || !first.revision) throw unavailable();
      const original = { provider: first.provider, accountId: first.accountId, revision: first.revision, voice: first.voice };
      const read = async () => {
        await this.deps.assertOwner();
        await assertVoicePreference();
        const currentState = await this.state();
        if (currentState.preferred_connection_id !== state.preferred_connection_id) throw unavailable();
        const current = (await this.local(accountId)).find(value => value.id === accountId);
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
      if (currentState.preferred_connection_id !== state.preferred_connection_id) throw unavailable();
      const current = (await this.local(accountId)).find(value => value.id === accountId);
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
  private async local(connectionId?: string, codexModel?: string, model?: string, scopedProvider?: string) {
    await this.deps.assertOwner();
    const teamOnly = connectionId?.startsWith('local:team-pool:');
    // A model-specific lookup for one named team pool does not need to
    // discover every unrelated provider. Unscoped discovery, rotation and broad
    // catalog reads still resolve all of their candidates.
    const scoped = !!(teamOnly && model && scopedProvider);
    const exact = scoped ? await this.deps.teamPool?.(connectionId, model) : undefined;
    if (exact && exact.id === connectionId && exact.available && (exact.expiresAt ?? Infinity) > Date.now() &&
        exact.models.some(entry => entry.id === model && entry.provider === scopedProvider)) {
      await this.deps.assertOwner();
      return [exact];
    }
    const readLocal = this.readLocalAccounts(connectionId && !teamOnly ? [connectionId] : undefined, codexModel);
    const [values, teamPool] = await Promise.all([
      !connectionId || teamOnly ? readLocal.catch(async () => { await this.deps.assertOwner(); return []; }) : readLocal,
      scoped ? exact : (!connectionId || teamOnly ? this.deps.teamPool?.(connectionId, model) : undefined),
    ]);
    await this.deps.assertOwner();
    return teamPool ? [...values, teamPool] : values;
  }
  private async dispatchAccounts(id: string | undefined, model: string) {
    if (!id?.startsWith('local:team-pool:') || !this.deps.teamPool ||
        coolingDown(this.deps.ownerId, id, model)) return this.local(id, undefined, model);
    // Keep both independent grants for failover. Other providers matter only
    // when the selected pool cannot serve this request or refuses it.
    await this.deps.assertOwner();
    const started = performance.now();
    const [team, managed] = await Promise.all([
      this.deps.teamPool(id, model),
      this.readLocalAccounts([managedId]).catch(async () => { await this.deps.assertOwner(); return []; }),
    ]);
    await this.deps.assertOwner();
    const elapsed = Math.round(performance.now() - started);
    if (elapsed > 500 && (process.env.NODE_ENV === 'development' || process.env.AGLIT_DEV_SOURCE_API === '1'))
      console.warn('[ModelPoolTiming]', 'resolveMs=' + elapsed);
    if (team?.id === id && team.available && (team.expiresAt ?? Infinity) > Date.now() &&
        team.models.some(m => m.id === model) && !coolingDown(this.deps.ownerId, id, model))
      return [...managed.filter(account => account.id === managedId), team];
    // A miss already exhausted the scoped lookup's retry budget. Reuse
    // that result, including an absent pool, when expanding the candidates.
    const alternatives = await this.readLocalAccounts().catch(async () => {
      await this.deps.assertOwner();
      return [];
    });
    await this.deps.assertOwner();
    return team ? [...alternatives, team] : alternatives;
  }
  private async readLocalAccounts(connectionIds?: readonly string[], codexModel?: string, options?: { deviceOnly?: boolean }) {
    await this.deps.assertOwner();
    const values = await this.deps.local(connectionIds, codexModel, options);
    await this.deps.assertOwner();
    if (new Set(values.map(value => value.id)).size !== values.length ||
        values.some(value => value.kind !== 'local' || !value.id.startsWith('local:'))) throw unavailable();
    return options?.deviceOnly ? values.filter(value => value.id !== 'local:aglit-account-pool' &&
      !value.id.startsWith('local:team-pool:')) : values;
  }
  private async endpoints(state: ModelConnectionState, fromFolder = false) {
    await this.deps.assertOwner();
    const enrolled = fromFolder ? await this.deps.catalogFolder.peers() : await this.deps.endpoints?.() ?? [];
    await this.deps.assertOwner();
    // A saved identity pin is never silently replaced by inventory changes.
    return [...new Map([...enrolled,...state.endpoints].map(value => [value.id,value])).values()];
  }
  private accountLabel(connection?: LocalModelConnection) {
    if (connection?.id === 'local:aglit-account-pool') return connection.name;
    if (connection?.account_key) return connection.credentialInfo?.email ?? connection.name;
    if (!this.deps.employee) return connection?.name;
    if (connection?.readNativeVoice && !connection.models.length) return this.deps.employee.name + "'s " + connection.name;
    const email = connection?.credentialInfo?.email ?? this.deps.employee.email;
    const label = this.deps.employee.name + "'s (" + email + ")";
    return connection?.credentialInfo?.kind === 'api_key' ? label + ' · ' + connection.name + ' API key' : label;
  }
  private accountView(connection: LocalModelConnection): ModelConnection {
    return {id:connection.id,name:connection.id.startsWith('local:team-pool:') ? connection.name : this.accountLabel(connection)??connection.name,kind:'local',
      ...(connection.account_key ? {account_key:connection.account_key} : {}),
      available:connection.available && (connection.expiresAt??Infinity)>Date.now(),
      ...(connection.native_voice!==undefined?{native_voice:connection.native_voice}:{}),
      models:connection.models.map(model=>({id:model.id,name:model.name,provider:model.provider,transport:localAccountHandling(connection).transport}))};
  }
  // A preference can be a pool even when the device has no explicit endpoint.
  // Resolve the named model against current membership, never an inferred model.
  async preferredTeamModel(id: string, model: string, provider: string): Promise<ModelConnectionSnapshot | undefined> {
    if (!id.startsWith('local:team-pool:')) return;
    try {
      const view = await this.snapshot(model, { connectionId: id, provider });
      if (view.preferred_connection_id !== id || view.selection.status !== 'selected' ||
          view.selection.connection_id !== id || !view.connections.some(c => c.id === id && c.available &&
            c.models.some(m => m.id === model && m.provider === provider))) return;
      if ((await this.state()).preferred_connection_id === id) return view;
    } catch { await this.deps.assertOwner(); }
  }
  async snapshot(model?: string, routing?: { connectionId?: string; provider?: string; configuredCodexModel?: boolean }, options?: { localOnly?: boolean; preferRequestedModel?: boolean }): Promise<ModelConnectionSnapshot> {
    const state = await this.state();
    const explicitConnection = routing?.connectionId;
    const preferRequestedModel = options?.preferRequestedModel && !explicitConnection;
    const savedId = state.preferred_connection_id;
    if (preferRequestedModel && !options?.localOnly && routing?.provider === 'codex' && model && savedId?.startsWith('local:team-pool:')) {
      const selected = await this.preferredTeamModel(savedId, model, routing.provider);
      if (selected) return selected;
    }
    if (preferRequestedModel && routing?.configuredCodexModel && model &&
        (savedId?.startsWith('account:') || savedId === 'local:codex' || savedId?.startsWith('local:codex:'))) {
      // Resolve the saved native account before discovering alternatives. A
      // failure reading an unrelated connection must not route its chat to a pool.
      try {
        const saved = await this.snapshot(model, { ...routing, connectionId: savedId }, { localOnly: options?.localOnly });
        const eligible = saved.connections.find(connection => connection.id === savedId && connection.available &&
          connection.models.some(entry => entry.id === model && entry.provider === 'codex' && entry.transport === 'provider-credential'));
        if (eligible && (await this.state()).preferred_connection_id === savedId) return saved;
      } catch {
        await this.deps.assertOwner();
      }
    }
    const onDeviceOnly = options?.localOnly || Boolean(explicitConnection && (explicitConnection.startsWith('account:') ||
      explicitConnection.startsWith('local:') && explicitConnection !== 'local:aglit-account-pool' &&
      !explicitConnection.startsWith('local:team-pool:')));
    const chosen = explicitConnection || (preferRequestedModel ? undefined : state.preferred_connection_id);
    const codexModel = routing?.configuredCodexModel && routing.provider === 'codex' ? model : undefined;
    const requestedRemote = routing && chosen?.startsWith('remote:') ? chosen : undefined;
    const original = !onDeviceOnly && !routing && this.deps.originalEndpoint
      ? await this.deps.originalEndpoint().then(endpoint => this.deps.catalogFolder.read(endpoint)).catch(() => undefined)
      : undefined;
    let localViews: ModelConnection[];
    if (onDeviceOnly) {
      localViews = (await this.readLocalAccounts(explicitConnection?.startsWith('local:') ? [explicitConnection] : undefined, codexModel, { deviceOnly: true }))
        .map(connection => this.accountView(connection));
    } else if (original?.accounts) {
      const [managed, pool] = await Promise.all([
        this.readLocalAccounts(['local:aglit-account-pool']), this.deps.teamPool?.(),
      ]);
      localViews = [...original.accounts.filter(account => account.id !== 'local:aglit-account-pool'),
        ...managed.filter(account => account.id === 'local:aglit-account-pool').map(account => this.accountView(account))];
      if (pool) localViews.push(this.accountView(pool));
    } else {
      const local = requestedRemote ? [] : await this.local(routing && chosen?.startsWith('local:') ? chosen : undefined, codexModel,
        model ?? (routing && chosen?.startsWith('local:team-pool:') ? '' : undefined),
        explicitConnection ? routing?.provider : undefined);
      localViews = local.map(connection => this.accountView(connection));
    }
    const localAccount = routing && chosen?.startsWith('account:') &&
      flattenModelConnections(localViews, model).some(connection =>
        connection.id === chosen && connection.available && connection.models.some(entry =>
          (!model || entry.id === model) && (!routing.provider || entry.provider === routing.provider) &&
          (!codexModel || entry.transport === 'provider-credential')));
    const implicitTeamPool = !explicitConnection && chosen?.startsWith('local:team-pool:');
    const localOnly = !preferRequestedModel && routing && (chosen && !implicitTeamPool ? chosen.startsWith('local:') || localAccount : localViews.some(connection =>
      connection.available && connection.models.some(entry =>
        (!model || entry.id === model) && (!routing.provider || entry.provider === routing.provider))));
    const endpoints = onDeviceOnly || localOnly ? [] : (await this.endpoints(state, true)).filter(endpoint =>
      !requestedRemote || requestedRemote === endpoint.id || requestedRemote.startsWith(endpoint.id + ':'),
    );
    const remote = await Promise.all(endpoints.map(async endpoint => {
      let models: ModelEndpointCatalog['data'] = [];let name=endpoint.name;let accounts: ModelConnection[]|undefined;
      try {
        const data = await this.deps.catalogFolder.read(endpoint);
        if (data) { models = data.data; name = data.name ?? name; accounts = data.accounts; }
      } catch { /* Offline, revoked and failed identity checks remain unavailable. */ }
      if (accounts?.some(account => account.id === 'local:aglit-account-pool')) {
        accounts = accounts.filter(account => account.id !== 'local:aglit-account-pool');
        const remaining = new Set(accounts.flatMap(account => account.models.map(model => model.id)));
        models = models.filter(model => remaining.has(model.id));
        if (!accounts.length) return [];
      }
      const grants = accounts?.length ? await this.deps.grantModels(endpoint).catch(()=>new Map<string,string[]>()) : new Map<string,string[]>();
      const views = (accounts ?? []).map(account => {
        const usable = account.models.filter(model => model.transport === 'private-endpoint' || grants.get(account.id)?.includes(model.id));
        return {...endpoint, id:endpoint.id+':'+createHash('sha256').update(account.id).digest('hex').slice(0,16),
          name:account.name,
          kind:'remote' as const,available:account.available && usable.length>0,models:usable,
          source_connection_id:account.id,...(account.account_key?{account_key:account.account_key}:{}),
          ...(account.native_voice!==undefined?{native_voice:false}:{} )};
      });
      const hostModels = models.filter(model=>model.transport==='private-endpoint' ||
        views.filter(account=>account.available && account.models.some(entry=>entry.id===model.id)).length===1);
      const host={ ...endpoint, name, kind: 'remote' as const, available: hostModels.length>0, models:hostModels };
      if (!views.length) return [host];
      // A prior host-default preference remains valid; new selectors show each account.
      return state.preferred_connection_id===host.id || requestedRemote===host.id ? [host,...views] : views;
    }));
    await this.deps.assertOwner();
    const raw = [...localViews, ...remote.flat()];
    const connections: ModelConnection[] = routing?.connectionId && /^(local|remote):/.test(routing.connectionId)
      ? raw : flattenModelConnections(raw, model);
    const preferred = connections.find(value => value.id === chosen ||
      value.connection_ids?.includes(chosen ?? ''))?.id ?? chosen;
    const published = this.publications(localViews.filter(connection => !connection.id.startsWith('local:team-pool:')));
    return { revision: state.revision, proxying_enabled: true, serving_enabled: published.length > 0,
      preferred_connection_id: state.preferred_connection_id, published_models: published, connections,
      selection: selectModelConnection(connections, preferred ?? null, model) };
  }
  private publications(local: Array<Pick<LocalModelConnection, 'id' | 'models' | 'available' | 'expiresAt' | 'readCredential' | 'shareable'>>) {
    return local.filter(value => localAccountHandling(value).publish && value.available && (value.expiresAt ?? Infinity) > Date.now()).flatMap(value =>
      value.models.map(model => ({ connection_id: value.id, model_id: model.id })));
  }
  /** Explicit projection: never serialize native callbacks, bindings or tokens. */
  async credentials() {
    const local = await this.readLocalAccounts();
    return local.filter(value => value.credentialInfo || value.readCredential).map(value => ({
      connection_id: value.id, name: this.accountLabel(value)??value.name, available: value.available,
      providers: [...new Set(value.models.map(model => model.provider))],
      email: value.credentialInfo?.email ?? null, location: value.credentialInfo?.location ?? null,kind:value.credentialInfo?.kind??'oauth',
    }));
  }
  async syncPeerCatalogs(emptyLeases?: Map<string, number>) {
    const results = await Promise.allSettled([this.syncOwnerCatalogs(emptyLeases), this.deps.syncTeamCatalogs?.(),
      this.deps.originalEndpoint && this.deps.originalEndpoint().then(async endpoint => {
        const catalog = await this.catalog(undefined, true);
        await this.deps.assertOwner();
        await this.deps.catalogFolder.write(endpoint, catalog);
      })]);
    const failed = results.find(result => result.status === 'rejected');
    if (failed?.status === 'rejected') throw failed.reason;
  }
  private async syncOwnerCatalogs(emptyLeases?: Map<string, number>) {
    const state = await this.state();
    const enrolled = await this.deps.endpoints?.() ?? [];
    await this.deps.assertOwner();
    await this.deps.catalogFolder.writePeers(enrolled);
    const endpoints = [...new Map([...enrolled, ...state.endpoints].map(endpoint => [endpoint.id, endpoint])).values()];
    const leaseKey = (endpoint: RegisteredModelEndpoint) => JSON.stringify([
      this.deps.ownerId, this.deps.scopeId, endpoint.device_id, endpoint.identity_fingerprint,
    ]);
    if (emptyLeases) {
      const currentKeys = new Set(endpoints.map(leaseKey));
      for (const key of emptyLeases.keys()) if (!currentKeys.has(key)) emptyLeases.delete(key);
    }
    // Bound background traffic. One offline peer must not prevent the next peer from syncing.
    for (const endpoint of endpoints) {
      try {
        const key = leaseKey(endpoint);
        if ((emptyLeases?.get(key) ?? 0) > Date.now()) continue;
        emptyLeases?.delete(key);
        let emptyUntil = 0;
        const catalog = await this.deps.syncGrants(endpoint, expiresAt => {
          emptyUntil = Math.min(expiresAt, Date.now() + 4 * 60_000);
        });
        await this.deps.assertOwner();
        if (catalog) await this.deps.catalogFolder.write(endpoint,catalog);
        if (catalog && emptyUntil) emptyLeases?.set(key, emptyUntil);
      } catch { await this.deps.assertOwner(); }
    }
  }
  async register(input: { device_id: string; name: string; identity_fingerprint: string; expected_revision: number; challenge_id?: string; code?: string }) {
    await this.deps.assertOwner();
    const endpoint = { id: 'remote:' + input.device_id, name: input.name, device_id: input.device_id, identity_fingerprint: input.identity_fingerprint };
    // Prove the pinned encrypted owner channel and live catalog before persisting.
    const response = await this.deps.remote(endpoint, 'catalog', {}, undefined, { challenge_id: input.challenge_id, code: input.code });
    if (!response.ok) throw unavailable();
    const catalog = await readModelCatalog(response);
    if (!catalog.data.length) throw unavailable();
    await this.deps.assertOwner();
    await this.deps.state('register', { ownerId: this.deps.ownerId, endpoint, expected_revision: input.expected_revision });
    await this.deps.catalogFolder.write(endpoint, catalog);
    return this.snapshot();
  }
  async setProxying(enabled: boolean, expected_revision: number) {
    await this.deps.assertOwner();
    if (!enabled) throw Error('Detected accounts are proxyable automatically. Disconnect the provider account to stop serving it.');
    await this.deps.state('set-proxying',{ownerId:this.deps.ownerId,enabled,expected_revision});return this.snapshot();
  }
  async prefer(connection_id: string | null, expected_revision: number) {
    const localOnly = Boolean(connection_id && (connection_id.startsWith('account:') ||
      connection_id.startsWith('local:') && connection_id !== 'local:aglit-account-pool' &&
      !connection_id.startsWith('local:team-pool:')));
    const routing = localOnly && connection_id ? { connectionId: connection_id } : undefined;
    const snapshot = await this.snapshot(undefined, routing, { localOnly });
    if (connection_id !== null && !snapshot.connections.some(value => value.id === connection_id && value.available && value.models.length)) throw unavailable();
    await this.deps.assertOwner();
    await this.deps.state('prefer', { ownerId: this.deps.ownerId, connection_id, expected_revision }); return this.snapshot(undefined, routing, { localOnly });
  }
  async remove(connection_id: string, expected_revision: number) {
    await this.deps.assertOwner();
    await this.deps.state('remove', { ownerId: this.deps.ownerId, connection_id, expected_revision }); return this.snapshot();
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
    const published_models = this.publications(await this.readLocalAccounts(connectionId ? [connectionId] : undefined));
    if (modelId && !published_models.some(value => value.model_id === modelId && (!connectionId || value.connection_id === connectionId))) throw unavailable();
    return { ...state, proxying_enabled: true, serving_enabled: published_models.length > 0, published_models };
  }
  /** Whether this model on an account pool is served by Claude Code logins (Claude Code harness, full proxy). */
  async poolRunsClaudeCode(connectionId: string, model: string): Promise<boolean> {
    await this.deps.assertOwner();
    const pool = connectionId === 'local:aglit-account-pool'
      ? (await this.readLocalAccounts([connectionId])).find(connection => connection.id === connectionId)
      : connectionId.startsWith('local:team-pool:') ? await this.deps.teamPool?.(connectionId, model) : undefined;
    await this.deps.assertOwner();
    return pool?.available === true && pool.claudeCodeModels?.includes(model) === true;
  }
  async hostedPool(connectionId: string, model?: string): Promise<LocalModelConnection> {
    await this.deps.assertOwner();
    if (!connectionId.startsWith('local:team-pool:')) throw unavailable();
    const pool = await this.deps.teamPool?.(connectionId);
    await this.deps.assertOwner();
    if (!pool?.available || pool.id !== connectionId || (model && !pool.models.some(entry => entry.id === model))) throw unavailable();
    return pool;
  }
  async detectedAccounts(connectionIds?: readonly string[]): Promise<LocalModelConnection[]> {
    return this.readLocalAccounts(connectionIds);
  }
  async catalog(accounts?: LocalModelConnection[], includeUnavailable = false): Promise<ModelEndpointCatalog> {
    const local = (accounts ?? await this.readLocalAccounts(undefined, undefined, { deviceOnly: true }))
      .filter(account => account.id !== 'local:aglit-account-pool');
    await this.deps.assertOwner();
    // Other computers see only accounts this computer can serve them; its own folder keeps every account.
    const serving = includeUnavailable ? local : local.filter(connection => connection.available && connection.models.length &&
      (connection.expiresAt ?? Infinity) > Date.now() && connection.shareable !== false);
    const data = new Map<string, ModelEndpointCatalog['data'][number]>();
    for (const connection of serving) for (const model of connection.models)
      data.set(model.id, { ...model, transport: localAccountHandling(connection).transport });
    return { object:'list', ...(this.accountLabel()?{name:this.accountLabel()}:{}),
      accounts:serving.map(connection=>this.accountView(connection)), data:[...data.values()] };
  }
  async dispatch(body: ModelResponseRequest, signal: AbortSignal, serving = false, rotations = 0,
    avoid: ReadonlySet<string> = new Set(), poolChatKey?: string): Promise<ModelDispatch> {
    if (body.connection_id?.startsWith('account:')) {
      // Resolve before dispatch, never replay a request after inference starts.
      const account = (await this.snapshot(body.model, { connectionId: body.connection_id })).connections.find(value => value.id === body.connection_id);
      if (serving) throw unavailable();
      // An unavailable account rotates through the normal selection for this model.
      if (!account?.available || !account.routing_connection_id) {
        const { connection_id: _unavailable, ...rotated } = body;
        if (rotations >= 3) throw unavailable();
        return this.dispatch(rotated as ModelResponseRequest, signal, false, rotations + 1, new Set([...avoid, body.connection_id]), poolChatKey);
      }
      return this.dispatch({...body,connection_id:account.routing_connection_id},signal,false,rotations,avoid,poolChatKey);
    }
    const state = await this.state();
    const preferred = state.preferred_connection_id;
    const chosen = body.connection_id ?? (serving && (!preferred?.startsWith('local:') || preferred.startsWith('local:team-pool:')) ? null : preferred);
    const managedPool = chosen === managedId;
    // Both the managed gateway and local host carry prompt_cache_key in
    // their validated request body. Scope the cache to this chat on both
    // sides of failover, before the device signs the hosted request.
    const pooled = (request: ModelResponseRequest) => poolChatKey && !serving
      ? { ...request, prompt_cache_key: poolChatKey } : request;
    if (serving && (managedPool || chosen?.startsWith('local:team-pool:'))) throw unavailable();
    if (chosen?.startsWith('remote:') && chosen.endsWith(':' + createHash('sha256').update('local:aglit-account-pool').digest('hex').slice(0,16))) throw unavailable();
    if (chosen?.startsWith('account:')) return this.dispatch({...body,connection_id:chosen},signal,serving,rotations,avoid,poolChatKey);
    const local = serving ? await this.readLocalAccounts(chosen ? [chosen] : undefined, undefined, { deviceOnly: true })
      : chosen?.startsWith('remote:') ? [] : await this.dispatchAccounts(chosen?.startsWith('local:') ? chosen : undefined, body.model);
    const localCandidates = local.filter(value => (value.expiresAt ?? Infinity) > Date.now());
    const managed = localCandidates.find(value => value.id === managedId && value.available);
    const team = localCandidates.find(value => value.id === managed?.teamPoolId);
    const cooled = <T extends ModelConnection>(list: readonly T[]): T[] => serving ? [...list] :
      list.map(value => coolingDown(this.deps.ownerId, value.id, body.model) ? { ...value, available: false } : value);
    const localSelection = selectModelConnection(cooled(localCandidates), chosen, body.model);
    // Pair only an independently authorized managed grant and its own team's pool.
    // Discovery, publication and device-only requests retain their original rules.
    if (!serving && managed?.teamPoolId && !body.team_id) {
      const automaticTeam = !chosen && team &&
        (localSelection.connection_id === team.id ||
          (localSelection.status !== 'selected' && managed.models.some(model => model.id === body.model)));
      if (managedPool || chosen === managed.teamPoolId || automaticTeam)
        return dispatchModelPool(this.deps, chosen ?? managed.teamPoolId, pooled(body), signal, managed, team);
    }
    // An unavailable local choice can rotate to an account another device shares.
    const candidates = serving || localSelection.status === 'selected'
      ? localCandidates : (await this.snapshot(body.model,{connectionId:chosen ?? undefined})).connections;
    const warm = selectModelConnection(cooled(candidates), chosen, body.model);
    // Every account cooling down: try the normal choice rather than fail outright.
    const selection = warm.status === 'selected' ? warm : selectModelConnection(candidates, chosen, body.model);
    if (selection.status !== 'selected' && chosen && !managedPool && !serving && rotations < 3) {
      // Candidates above are scoped to the chosen connection. When it cannot serve the
      // model at all, look across every account for one that can, skipping those tried.
      const tried = new Set([...avoid, chosen]);
      const broad = (await this.snapshot(body.model).catch(() => undefined))?.connections.filter(value =>
        !tried.has(value.id) && !value.connection_ids?.some(id => tried.has(id))) ?? [];
      const alternative = selectModelConnection(cooled(broad), null, body.model);
      if (alternative.status === 'selected' && alternative.connection_id && !signal.aborted) {
        coolDown(this.deps.ownerId, chosen, body.model, null);
        console.warn('[ModelConnections] Account cannot serve the model; rotating',
          { from: chosen, to: alternative.connection_id, model: body.model });
        return this.dispatch({ ...body, connection_id: alternative.connection_id }, signal, false, rotations + 1, tried, poolChatKey);
      }
    }
    if (selection.status !== 'selected') throw Object.assign(Error(selection.status), { code: selection.status === 'choice-required' ? 'MODEL_CONNECTION_CHOICE' : 'MODEL_CONNECTION_UNAVAILABLE' });
    const { connection_id: _, ...request } = body;
    await this.deps.assertOwner(); if (signal.aborted) throw unavailable();
    // An account that refuses before inference starts (pool host down, out of usage,
    // overloaded) rotates to another account serving the same model. Nothing was
    // generated, so the request is not replayed. Up to three accounts per request.
    const rotateOnRefusal = async (failedId: string, attempt: () => Promise<ModelDispatch>): Promise<ModelDispatch> => {
      let result: ModelDispatch | undefined; let failure: unknown;
      try { result = await attempt(); } catch (error) { failure = error; }
      const refused = !result || [429, 502, 503, 504].includes(result.response.status);
      const give = () => { if (result) return result; throw failure; };
      if (serving || managedPool || signal.aborted || !refused) return give();
      coolDown(this.deps.ownerId, failedId, body.model, result?.response.headers.get('retry-after'));
      if (rotations >= 3) return give();
      const tried = new Set([...avoid, failedId, ...(chosen ? [chosen] : [])]);
      const others = (await this.snapshot(body.model).catch(() => undefined))?.connections.filter(value =>
        !tried.has(value.id) && !value.connection_ids?.some(id => tried.has(id))) ?? [];
      const next = selectModelConnection(others, null, body.model);
      if (next.status !== 'selected' || !next.connection_id || signal.aborted) return give();
      await result?.release().catch(() => undefined);
      console.warn('[ModelConnections] Account refused the request; rotating',
        { from: failedId, to: next.connection_id, status: result?.response.status ?? null, model: body.model });
      try { return await this.dispatch({ ...body, connection_id: next.connection_id }, signal, false, rotations + 1, tried, poolChatKey); }
      catch (error) { if (result || signal.aborted) return give(); throw error; }
    };
    const own = local.find(value => value.id === selection.connection_id);
    // Rotated to another account on this computer: dispatch it through its own route.
    if (!own && rotations < 3 && selection.connection_id !== chosen && /^(?:local|account):/.test(selection.connection_id ?? ''))
      return this.dispatch({ ...body, connection_id: selection.connection_id! }, signal, serving, rotations + 1, avoid, poolChatKey);
    if (own) {
      if (serving) {
        await this.assertPublished(body.model, own.id);
      }
      const payload = own.id === managedId || own.id.startsWith('local:team-pool:')
        ? pooled(request as ModelResponseRequest) : request as ModelResponseRequest;
      return rotateOnRefusal(own.id, () => own.dispatch(payload, signal));
    }
    const selectedConnection=candidates.find(value=>value.id===selection.connection_id);
    if (!selectedConnection?.device_id) throw unavailable();
    const endpoint = (await this.endpoints(state,true)).find(value => value.device_id === selectedConnection?.device_id && value.identity_fingerprint===selectedConnection.identity_fingerprint); if (!endpoint) throw unavailable();
    if (selectedConnection.models.some(model => model.id === request.model && model.transport === 'private-endpoint')) {
      return rotateOnRefusal(selectedConnection.id, async () => {
        const response = await this.deps.remote(endpoint, 'responses', {...request, connection_id:selectedConnection.source_connection_id},signal);
        return {response,release:async()=>{await response.body?.cancel().catch(()=>undefined);}};
      });
    }
    if (!this.deps.dispatchCredential) throw unavailable();
    const matchesEndpoint = (value: RegisteredModelEndpoint) => value.id === endpoint.id &&
      value.device_id === endpoint.device_id && value.identity_fingerprint === endpoint.identity_fingerprint;
    const savedEndpoint = state.endpoints.some(matchesEndpoint);
    const account = selectedConnection.source_connection_id ?? await this.grantedDefault(endpoint,request.model);
    return this.deps.dispatchCredential(request as ModelResponseRequest, signal, async () => {
      const current = await this.state();
      if (signal.aborted || savedEndpoint && !current.endpoints.some(matchesEndpoint) ||
          !body.connection_id && current.preferred_connection_id !== preferred) throw unavailable();
      return this.deps.readGrant(endpoint, account, request.model);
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
    const endpoint = (await this.endpoints(state,true)).find(value => value.device_id === selected?.device_id &&
      value.identity_fingerprint === selected?.identity_fingerprint);
    if (!endpoint || !selected) throw unavailable();
    return this.deps.readGrant(endpoint, selected.source_connection_id ?? await this.grantedDefault(endpoint,model), model);
  }

  private async grantedDefault(endpoint: RegisteredModelEndpoint, model: string) {
    const matches = [...await this.deps.grantModels(endpoint)].filter(([,models])=>models.includes(model));
    if (matches.length !== 1) throw unavailable();
    return matches[0][0];
  }
  private async readLocalCredential(model: string, requestId: string | undefined, connectionId: string | undefined, configuredLocalCodex: boolean) {
    // Only local native execution can use an exact-model read. Remote credential
    // requests still pass through the original device's publication checks.
    const preferred = connectionId ?? (await this.state()).preferred_connection_id;
    const local = await this.local(connectionId, configuredLocalCodex ? model : undefined, model);
    const selection = selectModelConnection(local.filter(value => (value.expiresAt ?? Infinity) > Date.now()),
      connectionId ?? (preferred?.startsWith('local:') ? preferred : null), model);
    if (selection.status !== 'selected') throw unavailable();
    const connection = local.find(value => value.id === selection.connection_id);
    if (!connection?.available || !connection.readCredential || !connection.models.some(value => value.id === model)) throw unavailable();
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
