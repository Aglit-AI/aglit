import { ensureModelPythonRuntime } from '../api/src/utils/model-python-runtime';
import { createExpiringCredentialCache } from '@aglit-ai/runtime-api/provider/expiring-credentials';
import { createHash } from 'node:crypto';
import { accountModelDefault } from '../../host-setup-shared/src/contracts/account-model-default';
import { createLiteLLMAccountTransport } from '@aglit-ai/runtime-api/node/providers/litellm-account-transport';
import type { LocalModelConnection } from '@aglit-ai/runtime-api/node/providers/model-connection-service';

const unavailable = () => Error('Native Copilot account unavailable');
const endpoints = new Set(['api.githubcopilot.com', 'api.individual.githubcopilot.com', 'api.business.githubcopilot.com', 'api.enterprise.githubcopilot.com']);
type Credential = { token: string; baseUrl: string; expiresAt: number };
type Model = { id: string; name: string; supportedEndpoints: readonly string[]; available: boolean; legacyChat: boolean };
const tokenValid = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 65536 && !/[\x00-\x20\x7f]/.test(value);
const headers = {
  accept: 'application/json', 'editor-version': 'vscode/1.95.0',
  'editor-plugin-version': 'copilot-chat/0.26.7', 'user-agent': 'GitHubCopilotChat/0.26.7',
};

async function json(response: Response): Promise<Record<string, any>> {
  if (!response.ok || !response.body) { await response.body?.cancel(); throw unavailable(); }
  const reader = response.body.getReader(), chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) { const part = await reader.read(); if (part.done) break;
      size += part.value.byteLength; if (size > 1048576) throw unavailable(); chunks.push(part.value); }
    const bytes = Buffer.concat(chunks);
    let value; try { value = JSON.parse(bytes.toString('utf8')); } finally { bytes.fill(0); }
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw unavailable();
    return value;
  } finally { for (const chunk of chunks) chunk.fill(0); await reader.cancel().catch(() => undefined); reader.releaseLock(); }
}

/** Native composition supplies the original owner, account and OAuth reader.
 * GitHub's long-lived credential never enters LiteLLM or a model response. Only
 * the expiring Copilot inference token leaves this in-memory native broker. */
export function createNativeCopilotAccount(deps: {
  ownerId: string; accountId: string; sessionId: string; signal: AbortSignal;
  assertOwner(): Promise<unknown>;
  readGitHubToken(): Promise<string>;
}) {
  if (![deps.ownerId, deps.accountId, deps.sessionId].every(v => typeof v === 'string' && v.length > 0 && v.length <= 512) || deps.signal.aborted) throw unavailable();
  const cache = createExpiringCredentialCache<Credential>();
  let closed = false;
  const close = () => { closed = true; cache.clear(); deps.signal.removeEventListener('abort', close); };
  deps.signal.addEventListener('abort', close, { once: true });
  const live = async () => { if (closed || deps.signal.aborted) throw unavailable(); await deps.assertOwner(); if (closed || deps.signal.aborted) throw unavailable(); };
  const credential = async (force = false): Promise<Credential> => {
    try {
      await live();
      const key = JSON.stringify([deps.ownerId, deps.accountId, deps.sessionId]);
      const value = await cache.read(key, async () => {
        await live();
        const githubToken = await deps.readGitHubToken(); await live();
        if (!tokenValid(githubToken)) throw unavailable();
        const response = await fetch('https://api.github.com/copilot_internal/v2/token', {
          redirect: 'error', signal: AbortSignal.any([deps.signal, AbortSignal.timeout(15000)]),
          headers: { ...headers, authorization: 'token ' + githubToken },
        });
        const data = await json(response); await live();
        if (!tokenValid(data.token) || typeof data.expires_at !== 'number' || !Number.isFinite(data.expires_at)) throw unavailable();
        const base = new URL(data.endpoints?.api ?? 'https://api.githubcopilot.com');
        if (base.protocol !== 'https:' || !endpoints.has(base.hostname) || base.port || base.username || base.password || base.search || base.hash || base.pathname !== '/') throw unavailable();
        const expiresAt = data.expires_at * 1000;
        return { value: { token: data.token, baseUrl: base.origin, expiresAt }, expiresAt };
      }, { force });
      await live(); return value;
    } catch { cache.clear(); throw unavailable(); }
  };
  return {
    credential,
    async models(): Promise<readonly Model[]> {
      await live(); const auth = await credential();
      const response = await fetch(new URL('/models', auth.baseUrl), {
        redirect: 'error', signal: AbortSignal.any([deps.signal, AbortSignal.timeout(15000)]),
        headers: { ...headers, authorization: 'Bearer ' + auth.token, 'copilot-integration-id': 'vscode-chat', 'x-github-api-version': '2025-04-01' },
      });
      const data = await json(response); await live();
      if (!Array.isArray(data.data) || data.data.length > 512) throw unavailable();
      const seen = new Set<string>();
      return Object.freeze(data.data.map((item: any) => {
        if (!item || typeof item.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(item.id) || seen.has(item.id)) throw unavailable();
        seen.add(item.id);
        const supported = item.supported_endpoints;
        if (supported !== undefined && (!Array.isArray(supported) || supported.length > 16 || supported.some((v: unknown) => typeof v !== 'string' || v.length > 128))) throw unavailable();
        return Object.freeze({ id: item.id, name: typeof item.name === 'string' && item.name.length <= 200 ? item.name : item.id,
          supportedEndpoints: Object.freeze(supported ?? []), legacyChat: supported === undefined && item.policy?.state === 'enabled' && item.capabilities?.type === 'chat' && item.capabilities?.supports?.tool_calls === true, available: (item.policy === undefined || item.policy?.state === 'enabled') && (item.capabilities?.type === undefined || item.capabilities.type === 'chat') && item.capabilities?.supports?.tool_calls !== false });
      }));
    },
    close,
  };
}

/** The production local-connection composition. OAuth custody is supplied by
 * the native owner; inference shares the same transport and registry contract
 * as other Aglit providers. Construction never starts a login or a listener. */
export function createNativeCopilotModelConnection(deps: {
  ownerId: string; accountId: string; sessionId: string; name?: string;
  signal: AbortSignal; python: string; assertOwner(): Promise<unknown>;
  readGitHubToken(): Promise<string>;
}) {
  const { ownerId, accountId, sessionId, python } = deps;
  if (!/^[A-Za-z0-9._-]{1,128}$/.test(accountId)) throw unavailable();
  const lifetime = new AbortController(), stop = () => lifetime.abort();
  deps.signal.addEventListener('abort', stop, { once: true }); if (deps.signal.aborted) stop();
  const live = async () => { deps.signal.throwIfAborted(); lifetime.signal.throwIfAborted(); await deps.assertOwner(); deps.signal.throwIfAborted(); lifetime.signal.throwIfAborted(); };
  const broker = createNativeCopilotAccount({ ownerId, accountId, sessionId, signal: lifetime.signal, assertOwner: live, readGitHubToken: deps.readGitHubToken });
  type AdmittedModel = Model & { gatewayModel: string };
  let cached: { until: number; models: readonly AdmittedModel[] } | undefined;
  let pending: Promise<readonly AdmittedModel[]> | undefined;
  const catalog = async () => {
    await live(); if (cached && cached.until > Date.now()) return cached.models;
    return pending ??= (async () => {
      const values = await broker.models(); await live();
      const models = values.flatMap(model => {
        if (!model.available) return [];
        const responses = model.supportedEndpoints.some(p => p === '/responses' || p === '/v1/responses');
        const chat = model.legacyChat || model.supportedEndpoints.some(p => p === '/chat/completions' || p === '/v1/chat/completions');
        return responses || chat ? [Object.freeze({ ...model, gatewayModel: responses ? model.id : 'chat_completions/' + model.id })] : [];
      });
      const preferred = accountModelDefault('copilot', models);
      models.sort((a, b) => Number(b.id === preferred) - Number(a.id === preferred));
      cached = { until: Date.now() + 60000, models: Object.freeze(models) }; return cached.models;
    })().finally(() => { pending = undefined; });
  };
  return {
    async read(): Promise<LocalModelConnection> {
      await live(); const models = await catalog(), auth = await broker.credential(); await live();
      return {
        id: 'local:copilot:' + accountId, name: deps.name ?? 'GitHub Copilot', kind: 'local', available: models.length > 0,
        accountRevision: createHash('sha256').update(auth.token).digest('hex'), expiresAt: auth.expiresAt,
        models: models.map(model => ({ id: model.id, name: model.name, provider: 'copilot' })),
        async readCredential(model) {
          await live(); const models = await catalog(), auth = await broker.credential(); await live();
          if (!models.some(value => value.id === model)) throw Error('Copilot model unavailable');
          return { ownerId, accountId, provider: 'openai', credentialKind: 'github-copilot', baseUrl: auth.baseUrl, apiKey: auth.token, expiresAt: auth.expiresAt,
            models: models.map(value => ({ id: value.id, gatewayModel: value.gatewayModel })) };
        },
        async dispatch(request, signal) {
          const bytes = Buffer.from(JSON.stringify(request));
          await live();
          let issuedToken: string | undefined;
          const transport = createLiteLLMAccountTransport({ ownerId, accountId, provider: 'openai', python, prepare: ensureModelPythonRuntime,
            signal: lifetime.signal, assertOwner: live, readBinding: async () => {
              await live(); const models = await catalog(), auth = await broker.credential(); issuedToken ??= auth.token;
              return { ownerId, accountId, provider: 'openai', credentialKind: 'github-copilot', baseUrl: auth.baseUrl, apiKey: auth.token,
                models: models.map(model => ({ id: model.id, gatewayModel: model.gatewayModel })) };
            } });
          let result: Awaited<ReturnType<typeof transport.dispatch>> | undefined, released = false;
          const release = async () => { if (released) return; released = true;
            try { await result?.release(); } finally { transport.close(); issuedToken = undefined; } };
          try {
            result = await transport.dispatch(bytes, signal);
            if (result.response.status === 401 || result.response.status === 403) {
              await result.response.body?.cancel(); await result.release(); await live();
              const latest = await broker.credential();
              if (latest.token === issuedToken) await broker.credential(true);
              await live(); issuedToken = undefined; result = await transport.dispatch(bytes, signal);
            }
            await live(); return { response: result.response, release };
          } catch (error) { await release().catch(() => undefined); throw error; }
        },
      };
    },
    close() { cached = undefined; stop(); broker.close(); deps.signal.removeEventListener('abort', stop); },
  };
}
