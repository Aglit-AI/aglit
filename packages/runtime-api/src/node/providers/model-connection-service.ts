import { createHash, randomUUID } from 'node:crypto';
import type { LiteLLMAccountBinding } from './litellm-account-transport';
import type { RuntimeApi } from '@aglit-ai/types';
type ModelConnection = RuntimeApi.ModelConnection;
type ModelConnectionSnapshot = RuntimeApi.ModelConnectionSnapshot;
type ModelEndpointCatalog = RuntimeApi.ModelEndpointCatalog;
type ModelResponseRequest = RuntimeApi.ModelResponseRequest;
import type { ModelConnectionState, RegisteredModelEndpoint } from './model-connection-store';
import { selectModelConnection } from '../../../provider/model-connections.cjs';
import { localModelPools, nativeVoiceAccountAvailable } from './local-model-pools';
export type ModelDispatch = { response: Response; release(): Promise<void> };
export type ModelAccessCredential = LiteLLMAccountBinding & { expiresAt?: number };
/** Backend-only original-device capability; never serialized into a catalogue. */
export type NativeVoiceAccount = {
  connectionId: string;
  namespace: string;
  assertCurrent(): Promise<void>;
  headers(): Promise<Record<string, string>>;
};
export type LocalModelConnection = ModelConnection & { readCredential?(model: string, requestId?: string): Promise<ModelAccessCredential>; accountRevision?: string; expiresAt?: number; dispatch(body: ModelResponseRequest, signal: AbortSignal): Promise<ModelDispatch> };
export type ModelConnectionDependencies = {
  ownerId: string;
  scopeId: string;
  assertOwner(): Promise<unknown>;
  state(action: string, payload: Record<string, unknown>): Promise<ModelConnectionState>;
  local(): Promise<LocalModelConnection[]>;
  dispatchCredential(read: () => Promise<ModelAccessCredential>, body: ModelResponseRequest, signal: AbortSignal): Promise<ModelDispatch>;
  remote(endpoint: RegisteredModelEndpoint, path: 'catalog' | 'credentials' | 'responses', body: unknown, signal?: AbortSignal, authentication?: { challenge_id?: string; code?: string }): Promise<Response>;
};
const unavailable = () => Object.assign(Error('Model connection unavailable'), { code: 'MODEL_CONNECTION_UNAVAILABLE' });
export class ModelConnectionService {
  constructor(private readonly deps: ModelConnectionDependencies) {
    if (!deps.ownerId || !deps.scopeId) throw unavailable();
  }
  async assertCurrentOwner() { await this.deps.assertOwner(); }
  async acquireNativeVoiceAccount(connectionId?: string): Promise<NativeVoiceAccount> {
    const state = await this.state();
    const local = await this.local();
    const selected = selectModelConnection(local, connectionId ?? state.preferred_connection_id);
    if (selected.status !== 'selected') throw unavailable();
    connectionId = selected.connection_id!;
    const pool = state.pools?.find(value => value.id === connectionId);
    // Select only a currently eligible member of this authorized pool. A call
    // retains that account; token refresh may not switch its upstream identity.
    const accountId = pool ? pool.connection_ids.find(id => local.some(value =>
      value.id === id && !id.startsWith('local:pool:') && nativeVoiceAccountAvailable(value))) : connectionId;
    const own = local.find(value => value.id === accountId);
    const model = own?.models.find(value => value.provider === 'codex');
    if (!own || !nativeVoiceAccountAvailable(own) || !model ||
        connectionId.startsWith('local:pool:') && !pool) throw unavailable();
    const read = async () => {
      await this.deps.assertOwner();
      const currentState = await this.state();
      if (currentState.preferred_connection_id !== state.preferred_connection_id || pool &&
          JSON.stringify(currentState.pools?.find(value => value.id === connectionId)) !== JSON.stringify(pool)) throw unavailable();
      const current = (await this.local()).find(value => value.id === accountId);
      if (!current || !nativeVoiceAccountAvailable(current) || !current.readCredential ||
          !current.models.some(value => value.id === model.id && value.provider === 'codex')) throw unavailable();
      const binding = await current.readCredential(model.id);
      await this.deps.assertOwner();
      if (binding.ownerId !== this.deps.ownerId || binding.provider !== 'codex' ||
          binding.baseUrl !== 'https://chatgpt.com/backend-api/codex' || !binding.accountId ||
          typeof binding.upstreamAccountId !== 'string' || !binding.upstreamAccountId ||
          binding.upstreamAccountId.length > 256 || /[\x00-\x1f\x7f]/.test(binding.upstreamAccountId) ||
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
    return { namespace, connectionId,
      assertCurrent: async () => { await current(); },
      headers: async () => { const binding = await current(); return {
        authorization: 'Bearer ' + binding.apiKey, 'chatgpt-account-id': binding.upstreamAccountId!,
      }; },
    };
  }
  private async state() { await this.deps.assertOwner(); return this.deps.state('read', { ownerId: this.deps.ownerId }); }
  private async local() {
    await this.deps.assertOwner(); const values = await this.deps.local(); await this.deps.assertOwner();
    if (new Set(values.map(value => value.id)).size !== values.length ||
        values.some(value => value.kind !== 'local' || !value.id.startsWith('local:'))) throw unavailable();
    const state = await this.state();
    return [...values, ...localModelPools({ ownerId: this.deps.ownerId, scopeId: this.deps.scopeId, pools: state.pools ?? [], accounts: values,
      assertOwner: this.deps.assertOwner, readAccounts: this.deps.local,
      readPool: async id => (await this.state()).pools?.find(value => value.id === id),
    })];
  }
  async snapshot(model?: string): Promise<ModelConnectionSnapshot> {
    const state = await this.state(), local = await this.local();
    const remote = await Promise.all(state.endpoints.map(async endpoint => {
      let models: ModelEndpointCatalog['data'] = [];
      try {
        const response = await this.deps.remote(endpoint, 'catalog', {});
        if (!response.ok) throw unavailable();
        const data = await this.readCatalog(response); models = data.data;
      } catch { /* Offline, revoked and failed identity checks remain unavailable. */ }
      return { ...endpoint, kind: 'remote' as const, available: models.length > 0, models };
    }));
    await this.deps.assertOwner();
    const connections = [...local.map(({ dispatch: _, readCredential: credential, accountRevision: _revision, expiresAt: _expiry, ...view }) => ({ ...view, models: view.models.map(model => ({ ...model, transport: credential ? 'provider-credential' as const : 'private-endpoint' as const })) })), ...remote];
    return { revision: state.revision, proxying_enabled: state.proxying_enabled, serving_enabled: state.serving_enabled,
      preferred_connection_id: state.preferred_connection_id, published_models: state.published_models, pools: state.pools ?? [], connections,
      selection: selectModelConnection(connections, state.preferred_connection_id, model) };
  }
  private async readCatalog(response: Response): Promise<ModelEndpointCatalog> {
    const reader = response.body?.getReader(); if (!reader) throw unavailable();
    const chunks: Uint8Array[] = []; let size = 0;
    try { for (;;) { const next = await reader.read(); if (next.done) break;
      size += next.value.byteLength; if (size > 262144) throw unavailable(); chunks.push(next.value); }
      const data = JSON.parse(Buffer.concat(chunks).toString('utf8')) as ModelEndpointCatalog;
      if (data.object !== 'list' || !Array.isArray(data.data) ||
          data.data.some(value => !value || typeof value.id !== 'string' || !value.id || value.id.length > 256 ||
            typeof value.name !== 'string' || value.name.length > 200 || typeof value.provider !== 'string' || value.provider.length > 200 ||
            !['provider-credential','private-endpoint'].includes(value.transport ?? '')) ||
          new Set(data.data.map(value => value.id)).size !== data.data.length) throw unavailable();
      return data;
    } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
  }
  async register(input: { device_id: string; name: string; identity_fingerprint: string; expected_revision: number; challenge_id?: string; code?: string }) {
    await this.deps.assertOwner();
    const endpoint = { id: 'remote:' + input.device_id, name: input.name, device_id: input.device_id, identity_fingerprint: input.identity_fingerprint };
    // Prove the pinned encrypted owner channel and live serving opt-in before persisting.
    const response = await this.deps.remote(endpoint, 'catalog', {}, undefined, { challenge_id: input.challenge_id, code: input.code });
    if (!response.ok) throw unavailable();
    if (!(await this.readCatalog(response)).data.length) throw unavailable();
    await this.deps.assertOwner();
    await this.deps.state('register', { ownerId: this.deps.ownerId, endpoint, expected_revision: input.expected_revision });
    return this.snapshot();
  }
  async setProxying(enabled: boolean, expected_revision: number) {
    await this.deps.assertOwner();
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
    if (input.published) {
      const connection = (await this.local()).find(value => value.id === input.connection_id);
      if (!connection?.available || !connection.models.some(model => model.id === input.model_id)) throw unavailable();
    }
    await this.deps.state('publish', { ownerId: this.deps.ownerId, ...input }); return this.snapshot();
  }
  async unpublishAll(expected_revision: number) {
    await this.deps.assertOwner(); await this.deps.state('unpublish-all',{ownerId:this.deps.ownerId,expected_revision});return this.snapshot();
  }
  async assertPublished(modelId?: string, connectionId?: string) {
    const state = await this.state();
    if (!state.proxying_enabled || !state.serving_enabled || modelId && !state.published_models.some(value => value.model_id === modelId && (!connectionId || value.connection_id === connectionId))) throw unavailable();
    return state;
  }
  async catalog(): Promise<ModelEndpointCatalog> {
    await this.assertPublished();
    const local = await this.local();
    // Account discovery may refresh asynchronously. Read publication after it so
    // an opt-out while accounts load cannot leak a stale serving catalog.
    const state = await this.assertPublished();
    const data = new Map<string, ModelEndpointCatalog['data'][number]>();
    for (const connection of local) if (connection.available) for (const model of connection.models)
      if (state.published_models.some(value => value.connection_id === connection.id && value.model_id === model.id)) data.set(model.id,{ ...model, transport: connection.readCredential ? 'provider-credential' : 'private-endpoint' });
    return { object:'list', data:[...data.values()] };
  }
  async dispatch(body: ModelResponseRequest, signal: AbortSignal, serving = false): Promise<ModelDispatch> {
    const state = await this.state();
    const publication = serving ? state.published_models.find(value => value.model_id === body.model) : undefined;
    if (serving && (!state.proxying_enabled || !state.serving_enabled || !publication || body.connection_id && body.connection_id !== publication.connection_id)) throw unavailable();
    const local = await this.local();
    const chosen = publication?.connection_id ?? body.connection_id ?? state.preferred_connection_id;
    const candidates = serving ? local : (await this.snapshot(body.model)).connections;
    const selection = selectModelConnection(candidates, chosen, body.model);
    if (selection.status !== 'selected') throw Object.assign(Error(selection.status), { code: selection.status === 'choice-required' ? 'MODEL_CONNECTION_CHOICE' : 'MODEL_CONNECTION_UNAVAILABLE' });
    const { connection_id: _, ...request } = body;
    await this.deps.assertOwner(); if (signal.aborted) throw unavailable();
    const own = local.find(value => value.id === selection.connection_id);
    if (own) {
      if (serving) {
        if (own.readCredential) throw unavailable();
        await this.assertPublished(body.model, own.id);
      }
      return own.dispatch(request as ModelResponseRequest, signal);
    }
    const endpoint = state.endpoints.find(value => value.id === selection.connection_id); if (!endpoint) throw unavailable();
    const assertRegistered = async () => {
      const current = await this.state();
      if (!current.endpoints.some(value => value.id === endpoint.id &&
          value.device_id === endpoint.device_id && value.identity_fingerprint === endpoint.identity_fingerprint)) throw unavailable();
    };
    const selectedModel = candidates.find(value => value.id === selection.connection_id)?.models.find(value => value.id === request.model);
    if (selectedModel?.transport === 'private-endpoint') {
      await assertRegistered();
      const response = await this.deps.remote(endpoint, 'responses', request, signal);
      try { await assertRegistered(); } catch (error) { await response.body?.cancel(); throw error; }
      return { response, release: async () => { await response.body?.cancel().catch(() => undefined); } };
    }
    if (selectedModel?.transport !== 'provider-credential') throw unavailable();
    const credentialRequestId = randomUUID();
    return this.deps.dispatchCredential(async () => {
      await assertRegistered();
      const response = await this.deps.remote(endpoint, 'credentials', { model: request.model, request_id: credentialRequestId }, signal);
      if (!response.ok || Number(response.headers.get('content-length') ?? 0) > 262144) throw unavailable();
      const reader = response.body?.getReader(); if (!reader) throw unavailable();
      const chunks: Uint8Array[] = []; let size = 0;
      try { for (;;) { const next = await reader.read(); if (next.done) break;
        size += next.value.byteLength; if (size > 262144) throw unavailable(); chunks.push(next.value); }
        const credential = JSON.parse(Buffer.concat(chunks).toString('utf8')) as ModelAccessCredential;
        await assertRegistered();
        if (credential.ownerId !== this.deps.ownerId || !credential.accountId || !credential.apiKey ||
            !Array.isArray(credential.models) || !credential.models.some(value => value.id === request.model) ||
            credential.expiresAt !== undefined && (!Number.isFinite(credential.expiresAt) || credential.expiresAt <= Date.now())) throw unavailable();
        return credential;
      } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
    }, request as ModelResponseRequest, signal);
  }
  async credential(model: string, requestId?: string): Promise<ModelAccessCredential> {
    const state = await this.assertPublished(model);
    const publication = state.published_models.find(value => value.model_id === model);
    const connection = (await this.local()).find(value => value.id === publication?.connection_id);
    if (!connection?.available || !connection.readCredential || !connection.models.some(value => value.id === model)) throw unavailable();
    await this.assertPublished(model, connection.id);
    const credential = await connection.readCredential(model, requestId);
    await this.assertPublished(model, connection.id);
    await this.deps.assertOwner();
    if (credential.ownerId !== this.deps.ownerId || credential.expiresAt !== undefined && credential.expiresAt <= Date.now()) throw unavailable();
    return { ...credential, models: credential.models.filter(value => value.id === model) };
  }
}
