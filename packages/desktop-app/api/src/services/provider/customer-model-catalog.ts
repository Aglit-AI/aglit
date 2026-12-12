import { resolveModelExecutionSelection } from '@aglit-ai/runtime-api/provider/account-model';
import { CLAUDE_CODE_CONNECTION_ID } from './claude-code-invocation';
import { isProviderDefaultModelSelection } from '@aglit-ai/types';
import { AGLIT_ACCOUNT_POOL_CONNECTION_ID } from './aglit-account-pool-connection';
import type { FileStorageManager } from '../core/file-storage-manager';
type Model = Readonly<{ id: string; name: string; provider: string }>;
export type CustomerModelCatalog = Readonly<{ models: readonly Model[]; defaultModel: string | null }>;
type Binding = {
  transport(): Record<string, string>;
  assertOwner(): Promise<void>;
  read(connectionId?: string, model?: string): Promise<CustomerModelCatalog>;
};
const globals = globalThis as typeof globalThis & { __aglitCustomerModelCatalogV1?: { binding?: Binding } };
const shared = globals.__aglitCustomerModelCatalogV1 ??= {};
const unavailable = () => new Error('Connected account model catalog unavailable');
export const isCustomerCatalogModelId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(value);
const object = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;

/** Installed only by the admitted native supervisor. Neither environment claims
 * nor an HTTP request can create a catalog binding. The token stays native. */
export function mountCustomerModelCatalog(deps: {
  environment: Readonly<Record<string, string>> | (() => Readonly<Record<string, string>>);
  signal: AbortSignal; assertOwner(): Promise<void>;
}) {
  if (shared.binding || deps.signal.aborted) throw unavailable();
  // Only native composition can supply a live private connection reader. Pin one
  // admitted connection per request; a replacement while reading invalidates its result.
  const connection = () => {
    const environment = typeof deps.environment === 'function' ? deps.environment() : deps.environment;
    const base = new URL(environment.AGLIT_LOCAL_MODEL_PROXY_BASE_URL);
    const token = environment.AGLIT_PROXY_DUMMY_TOKEN;
    if (base.protocol !== 'http:' || base.hostname !== '127.0.0.1' || !base.port || base.username || base.password ||
        base.search || base.hash || !['', '/', '/v1', '/backend-api/codex'].includes(base.pathname) ||
        typeof token !== 'string' || !token || token.length > 4096 || /[\x00-\x1f\x7f]/.test(token)) throw unavailable();
    const url = new URL(base.pathname === '/' || !base.pathname ? '/v1/models' : base.pathname + '/models', base.origin);
    return { url, token, baseUrl: base.href };
  };
  connection();
  const lifetime = new AbortController();
  const pending = new Map<string,Promise<CustomerModelCatalog>>();
  const current: Binding = { assertOwner: deps.assertOwner, transport: () => {
    if (deps.signal.aborted || lifetime.signal.aborted) throw unavailable();
    const { baseUrl, token } = connection();
    return { AGLIT_LOCAL_MODEL_PROXY_BASE_URL: baseUrl, AGLIT_PROXY_DUMMY_TOKEN: token };
  }, read: (connectionId, model) => { const key = JSON.stringify([connectionId, model]); const existing = pending.get(key); if (existing) return existing; const request = (async () => {
    const startedAt = Date.now();
    let phase = 'owner-before', timedOut = false, httpStatus: number | undefined;
    const requestLifetime = new AbortController(), stop = () => requestLifetime.abort();
    const timer = setTimeout(() => { timedOut = true; stop(); }, 15000);
    lifetime.signal.addEventListener('abort', stop, { once: true });
    if (lifetime.signal.aborted) stop();
    try {
      await deps.assertOwner();
      if (shared.binding !== current || lifetime.signal.aborted) throw unavailable();
      phase = 'connection-before';
      const admitted = connection();
      phase = 'fetch';
      const response = await fetch(admitted.url, { redirect: 'error', headers: { authorization: 'Bearer ' + admitted.token,
        ...(connectionId ? { 'x-aglit-model-connection-id': connectionId } : {}),
        ...(model ? { 'x-aglit-catalog-model': model } : {}) },
        signal: requestLifetime.signal });
      try {
        phase = 'response'; httpStatus = response.status;
        if (!response.ok || Number(response.headers.get('content-length') ?? 0) > 262144) throw unavailable();
        const reader = response.body?.getReader(); if (!reader) throw unavailable();
        const chunks: Uint8Array[] = []; let size = 0;
        try {
          phase = 'body';
          for (;;) { const next = await reader.read(); if (next.done) break;
            size += next.value.byteLength; if (size > 262144) { phase = 'body-limit'; throw unavailable(); } chunks.push(next.value); }
          phase = 'decode';
          const data = object(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          phase = 'validate';
          if (!data || data.object !== 'list' || !Array.isArray(data.data)) throw unavailable();
          const seen = new Set<string>();
          const models = data.data.map(value => {
            const model = object(value);
            if (!model || typeof model.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(model.id) ||
                seen.has(model.id) || typeof model.owned_by !== 'string' || !/^[a-z][a-z0-9._-]{0,63}$/.test(model.owned_by)) throw unavailable();
            seen.add(model.id);
            return Object.freeze({ id: model.id, provider: model.owned_by as string,
              name: typeof model.name === 'string' && model.name.trim() && model.name.length <= 200 ? model.name : model.id });
          });
          if (data.default_model !== null && (typeof data.default_model !== 'string' || !seen.has(data.default_model))) throw unavailable();
          phase = 'owner-after';
          await deps.assertOwner();
          if (shared.binding !== current || lifetime.signal.aborted) throw unavailable();
          phase = 'connection-after';
          const latest = connection();
          if (latest.url.href !== admitted.url.href || latest.token !== admitted.token) throw unavailable();
          return Object.freeze({ models: Object.freeze(models), defaultModel: data.default_model as string | null });
        } finally { await reader.cancel().catch(() => undefined); }
      } finally { await response.body?.cancel().catch(() => undefined); }
    } catch {
      // Only fixed categories and numeric metadata: never log raw errors,
      // URLs, credentials, connection/account IDs, or response bodies.
      const category = timedOut ? 'timeout' : lifetime.signal.aborted ? 'revoked'
        : phase.startsWith('owner-') ? 'ownership'
        : phase.startsWith('connection-') ? 'connection'
        : phase === 'response' && httpStatus !== undefined && (httpStatus < 200 || httpStatus >= 300) ? 'http'
        : ['response', 'body-limit', 'decode', 'validate'].includes(phase) ? 'invalid-response' : 'transport';
      try {
        console.warn('[CustomerModelCatalog] lookup failed', {
          phase, category, elapsedMs: Math.max(0, Date.now() - startedAt),
          ...(httpStatus !== undefined ? { httpStatus } : {}),
        });
      } catch { /* Diagnostics must not change failure or cancellation behavior. */ }
      throw unavailable();
    }
    finally { clearTimeout(timer); lifetime.signal.removeEventListener('abort', stop); stop(); }
  })().finally(() => { pending.delete(key); }); pending.set(key,request); return request; } };
  const close = () => {
    lifetime.abort();
    if (shared.binding === current) shared.binding = undefined;
    deps.signal.removeEventListener('abort', close);
  };
  shared.binding = current; deps.signal.addEventListener('abort', close, { once: true });
  if (deps.signal.aborted) close();
  return close;
}

export const hasCustomerModelCatalog = () => shared.binding !== undefined;
export const readCustomerModelCatalog = (connectionId?: string, model?: string | null): Promise<CustomerModelCatalog | null> =>
  shared.binding ? shared.binding.read(connectionId, connectionId && isCustomerCatalogModelId(model) ? model : undefined) : Promise.resolve(null);

// An enrolled guest can select its team's pool before it has a local provider.
export async function guestManagedPoolServesModel(storage: FileStorageManager, provider: string, model: string) {
  const binding = shared.binding;
  if (!binding || !isCustomerCatalogModelId(model)) return false;
  const { managedPoolServesGuestModel } = await import('./aglit-account-pool-connection');
  await binding.assertOwner();
  const available = await managedPoolServesGuestModel(storage.userDataPath, provider, model);
  await binding.assertOwner();
  return available && shared.binding === binding;
}

export async function guestPoolEnvironment(storage: FileStorageManager, model: string) {
  const binding = shared.binding;
  if (!binding || process.env.AGLIT_LOCAL_GUEST !== '1' || !isCustomerCatalogModelId(model)) throw unavailable();
  const { aglitAccountPoolConnections } = await import('./aglit-account-pool-connection');
  const [pool] = await aglitAccountPoolConnections({
    userDataPath: storage.userDataPath, assertOwner: binding.assertOwner,
  });
  const provider = pool?.models.find(entry => entry.id === model)?.provider;
  if (!provider || !await guestManagedPoolServesModel(storage, provider, model) ||
      shared.binding !== binding) throw unavailable();
  return { ...binding.transport(), AGLIT_MODEL_CONNECTION_ID: AGLIT_ACCOUNT_POOL_CONNECTION_ID };
}
export async function assertCustomerModelSelection(provider: unknown, model: unknown, useModelProxy?: boolean, connectionId?: string): Promise<void> {
  if (!shared.binding) return;
  if (process.env.AGLIT_LOCAL_GUEST === '1' && useModelProxy && connectionId === AGLIT_ACCOUNT_POOL_CONNECTION_ID) {
    const { container } = await import('tsyringe');
    if (typeof provider === 'string' && typeof model === 'string' &&
        await guestManagedPoolServesModel(container.resolve<FileStorageManager>('StorageManager'), provider, model)) return;
    throw new Error('Selected model is unavailable for the enrolled team');
  }
  let selectedConnectionId:string|undefined;
  const {hasUserModelConnectionBroker,resolveUserModelConnectionId}=await import('./model-connection-broker');
  if(hasUserModelConnectionBroker()&&typeof provider==='string'){
    const {container}=await import('tsyringe');
    const {FileStorageManager}=await import('../core/file-storage-manager');
    selectedConnectionId=await resolveUserModelConnectionId(container.resolve(FileStorageManager),provider,useModelProxy===true,connectionId);
  }
  const catalog=await readCustomerModelCatalog(selectedConnectionId, typeof model === 'string' ? model : undefined);
  if(typeof model!=='string'||!catalog?.models.some(value=>value.id===model&&value.provider===provider))
    throw new Error('Selected model is unavailable for the connected account');
}

/** Account labels select models; every execution uses the Codex harness. */
export async function resolveCustomerHarnessSelection(options: {
  provider: string;
  model?: string | null;
  connectionId?: string;
  /** For a connection served by another computer: the account's id on that computer. */
  sourceConnectionId?: string;
}): Promise<{ provider: 'codex' | 'claude' | 'gemini'; accountProvider:string; model: string } | null> {
  if (!hasCustomerModelCatalog()) {
    if (options.provider === 'codex') return null;
    throw new Error('Connect an account with a verified model catalog to use this provider through Codex');
  }
  // A pinned Codex model needs no discovery. Account routing and the actual
  // inference request still enforce ownership and model access.
  const pinnedModel = typeof options.model === 'string' ? options.model.trim() : '';
  if (options.provider === 'codex' && pinnedModel && !isProviderDefaultModelSelection(pinnedModel) &&
      /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(pinnedModel)) {
    return { provider: 'codex', accountProvider: 'codex', model: pinnedModel };
  }
  const explicitModel = isProviderDefaultModelSelection(options.model) ? null : options.model;
  const catalog = await readCustomerModelCatalog(options.connectionId, explicitModel);
  if(!catalog)throw new Error('Connected provider catalog unavailable');
  let selected: ReturnType<typeof resolveModelExecutionSelection>;
  try {
    selected=resolveModelExecutionSelection({provider:options.provider,model:explicitModel,catalog});
  } catch {
    // Name the model, the account provider and the connection: this text is the
    // failure note a person reads in the chat, the CLI and the chat summary.
    const served=[...new Set(catalog.models.filter(entry=>entry.provider===options.provider).map(entry=>entry.id))].sort();
    const owners=explicitModel?[...new Set(catalog.models.filter(entry=>entry.id===explicitModel).map(entry=>entry.provider))]:[];
    const where=options.connectionId?` (${options.connectionId})`:'';
    const listed=served.length?` It serves: ${served.slice(0,16).join(', ')}${served.length>16?', …':''}.`:` It serves no ${options.provider} models.`;
    throw new Error(explicitModel
      ? `${explicitModel} is not available from the ${options.provider} account on this chat's model connection${where}.`+
        (owners.length?` The connection lists it under ${owners.join(', ')}; select the model again to correct the chat.`:listed)
      : `This chat's model connection${where} has no ${options.provider} model to use. Select a model for this chat.`);
  }
  // Models of a Claude Code login run through the Claude Code CLI as their agent loop: on this
  // computer's own login, or through the computer that shares its login (full proxy).
  if (options.connectionId === CLAUDE_CODE_CONNECTION_ID ||
      options.sourceConnectionId === CLAUDE_CODE_CONNECTION_ID && selected.provider === 'claude')
    return {provider:'claude',accountProvider:selected.provider,model:selected.model};
  // The same through an account pool, when Claude Code logins in the pool serve the model.
  if (selected.provider === 'claude' && options.connectionId && (options.connectionId.startsWith('local:team-pool:') ||
      options.connectionId === 'local:aglit-account-pool')) {
    const [{container}, {FileStorageManager}, {userModelConnections}] = await Promise.all([
      import('tsyringe'), import('../core/file-storage-manager'), import('./user-model-connections')]);
    if (await (await userModelConnections(container.resolve(FileStorageManager))).poolRunsClaudeCode(options.connectionId, selected.model))
      return {provider:'claude',accountProvider:selected.provider,model:selected.model};
  }
  // Google models stay on the signed-in Antigravity account. The broker dispatches them;
  // rewriting the provider to Codex sends the request to an OpenAI connection that cannot serve it.
  if (selected.provider === 'gemini' || selected.harnessProvider === 'gemini') {
    if (!/^gemini-/i.test(selected.model)) throw new Error('Selected Gemini model is unavailable');
    return {provider:'gemini',accountProvider:'gemini',model:selected.model};
  }
  return {provider:selected.harnessProvider,accountProvider:selected.provider,model:selected.model};

}
