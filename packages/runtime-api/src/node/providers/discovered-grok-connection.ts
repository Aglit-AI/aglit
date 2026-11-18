import { createHash } from 'node:crypto';
import { modelAccountKey } from '../../../provider/model-account-identity.cjs';
import type { LocalModelConnection, ModelAccessCredential } from './model-connection-service';
import { createLiteLLMAccountTransport } from './litellm-account-transport';
import { grokVoiceAccess } from './voice-bridge/voice-access';

/** Native composition supplies an original private account reader. Discovery
 * never imports credentials, signs in, enrolls a device or starts text inference. */
export function discoveredGrokConnection(deps: {
  ownerId: string; id: string; accountId: string; credentialLocation: string;
  assertOwner(): Promise<unknown>; readBinding(): Promise<ModelAccessCredential>;
  readEmail?(accessToken: string): Promise<string | null>;
  signal: AbortSignal; python: string; prepare(): Promise<unknown>;
}): () => Promise<LocalModelConnection> {
  let models: { id: string; name: string; provider: 'grok' }[] = [];
  let cached: { revision: string; until: number } | undefined;
  const live = async () => { deps.signal.throwIfAborted(); await deps.assertOwner(); deps.signal.throwIfAborted(); };
  const binding = async () => {
    await live(); const value = await deps.readBinding(); await live();
    if (value.ownerId !== deps.ownerId || value.accountId !== deps.accountId || value.provider !== 'xai' ||
        !['https://cli-chat-proxy.grok.com/v1', 'https://api.x.ai/v1'].includes(value.baseUrl) || (value.expiresAt ?? Infinity) <= Date.now()) throw Error('Original Grok account unavailable');
    return { ...value, models: models.map(value => ({ id: value.id, gatewayModel: value.id })) };
  };
  const transport = createLiteLLMAccountTransport({ ownerId: deps.ownerId, accountId: deps.accountId,
    provider: 'xai', python: deps.python, prepare: deps.prepare, signal: deps.signal,
    assertOwner: live, readBinding: binding });
  return async () => {
    const account = await binding();
    const revision = createHash('sha256').update(account.apiKey).digest('hex');
    if (!cached || cached.revision !== revision || cached.until <= Date.now()) {
      const headers: Record<string, string> = { authorization: 'Bearer ' + account.apiKey };
      if (account.credentialKind === 'grok-cli-oauth') headers['X-XAI-Token-Auth'] = 'xai-grok-cli';
      const response = await fetch(account.baseUrl + '/models', { headers, redirect: 'error',
        signal: AbortSignal.any([deps.signal, AbortSignal.timeout(10000)]) });
      try {
        if (!response.ok || Number(response.headers.get('content-length') ?? 0) > 1048576) throw Error('Grok account catalog unavailable');
        const reader = response.body?.getReader(); if (!reader) throw Error('Grok account catalog unavailable');
        const chunks: Uint8Array[] = []; let size = 0;
        try { for (;;) { const next = await reader.read(); if (next.done) break;
          size += next.value.length; if (size > 1048576) throw Error('Grok account catalog too large'); chunks.push(next.value); }
        } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!Array.isArray(body.data) || body.data.length > 512) throw Error('Invalid Grok account catalog');
        models = body.data.map((value: any) => {
          const id = value.model ?? value.id;
          if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(id)) throw Error('Invalid Grok account model');
          return { id, name: id, provider: 'grok' as const };
        });
        if (new Set(models.map(value => value.id)).size !== models.length) throw Error('Duplicate Grok account model');
        await live(); cached = { revision, until: Date.now() + 30000 };
      } finally { await response.body?.cancel().catch(() => {}); }
    }
    const [nativeVoice, email] = await Promise.all([
      grokVoiceAccess(account, revision),
      deps.readEmail?.(account.apiKey) ?? null,
    ]);
    await live();
    return { account_key:modelAccountKey(deps.ownerId,'grok',{key:account.apiKey}), id: deps.id, name: 'Grok account', kind: 'local', available: models.length > 0 && (account.expiresAt ?? Infinity) > Date.now(),
      credentialInfo: { email, location: deps.credentialLocation }, accountRevision: revision,
      expiresAt: account.expiresAt, models, native_voice: nativeVoice,
      async readCredential(model) { if (!models.some(value => value.id === model)) throw Error('Grok model unavailable'); return binding(); },
      async dispatch(request, signal) {
        await live(); if (!models.some(value => value.id === request.model)) throw Error('Grok model unavailable');
        const result = await transport.dispatch(Buffer.from(JSON.stringify(request)), signal);
        await live(); return result;
      },
    };
  };
}
