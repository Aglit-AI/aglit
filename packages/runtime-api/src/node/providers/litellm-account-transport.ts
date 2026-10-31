/** Native/backend composition supplies this binding after account authorization.
 * Renderer claims, environment variables and model prefixes are never admission.
 */
export type LiteLLMAccountBinding = Readonly<{
  ownerId: string;
  accountId: string;
  provider: string;
  baseUrl: string;
  apiKey: string;
  models: readonly Readonly<{ id: string; gatewayModel: string }>[];
}>;

export type LiteLLMAccountTransport = {
  dispatch(body: Buffer, signal?: AbortSignal): Promise<{ response: Response; release(): Promise<void> }>;
  close(): void;
};

const denied = () => new Error('Connected account inference unavailable');
const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
// Never let a Responses body configure LiteLLM credentials, routing, callbacks or
// fallback providers. Those are exclusively backend-owned gateway configuration.
const responseFields = new Set([
  'model', 'input', 'instructions', 'tools', 'tool_choice', 'parallel_tool_calls',
  'stream', 'stream_options', 'temperature', 'top_p', 'max_output_tokens',
  'reasoning', 'text', 'include', 'store', 'metadata', 'previous_response_id',
  'truncation', 'service_tier', 'prompt_cache_key', 'prompt_cache_retention',
  'context_management', 'safety_identifier', 'background', 'client_metadata',
]);
const validId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 256 && !/[\x00-\x1f\x7f]/.test(value);

function connection(binding: LiteLLMAccountBinding, scope: { ownerId: string; accountId: string; provider: string }) {
  if (!binding || binding.ownerId !== scope.ownerId || binding.accountId !== scope.accountId ||
      binding.provider !== scope.provider || typeof binding.apiKey !== 'string' || !binding.apiKey.trim() ||
      binding.apiKey.length > 4096 || /[\x00-\x1f\x7f]/.test(binding.apiKey) ||
      !Array.isArray(binding.models) || binding.models.length > 512) throw denied();
  const url = new URL(binding.baseUrl);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && url.hostname === '127.0.0.1')) ||
      url.username || url.password || url.search || url.hash || !url.pathname.endsWith('/v1')) throw denied();
  const models = new Map<string, string>();
  for (const model of binding.models) {
    if (!validId(model.id) || !validId(model.gatewayModel) || models.has(model.id)) throw denied();
    models.set(model.id, model.gatewayModel);
  }
  return { url: new URL(url.href + '/responses'), apiKey: binding.apiKey, models };
}

/** One transport per admitted owner/account. OAuth and protected storage remain
 * with the platform. LiteLLM owns provider translation; Codex owns the tool loop.
 * The caller must release in finally after consuming or abandoning the stream.
 */
export function createLiteLLMAccountTransport(deps: {
  ownerId: string;
  accountId: string;
  provider: string;
  signal: AbortSignal;
  assertOwner(): Promise<unknown>;
  /** Fresh protected account catalog + account-scoped LiteLLM virtual key. */
  readBinding(): Promise<LiteLLMAccountBinding>;
}): LiteLLMAccountTransport {
  if (![deps.ownerId, deps.accountId, deps.provider].every(validId) || deps.signal.aborted) throw denied();
  const lifetime = new AbortController();
  const stop = () => lifetime.abort();
  deps.signal.addEventListener('abort', stop, { once: true });
  if (deps.signal.aborted) stop();
  const live = async () => {
    lifetime.signal.throwIfAborted();
    await deps.assertOwner();
    lifetime.signal.throwIfAborted();
  };
  return {
    close() { stop(); deps.signal.removeEventListener('abort', stop); },
    async dispatch(body, signal) {
      let release: (() => Promise<void>) | undefined;
      try {
        if (!Buffer.isBuffer(body) || body.length === 0 || body.length > 4 * 1048576) throw denied();
        // Snapshot before the first await: callers cannot change the admitted model.
        const payload = record(JSON.parse(body.toString('utf8')));
        if (!payload || !validId(payload.model) || Object.keys(payload).some(key => !responseFields.has(key))) throw denied();
        if (signal?.aborted) throw denied();
        await live();
        const admitted = connection(await deps.readBinding(), deps);
        const model = admitted.models.get(payload.model);
        if (!model) throw denied();
        await live();
        const controller = new AbortController();
        const abort = () => controller.abort();
        lifetime.signal.addEventListener('abort', abort, { once: true });
        signal?.addEventListener('abort', abort, { once: true });
        if (lifetime.signal.aborted || signal?.aborted) abort();
        const timeout = setTimeout(abort, 300000);
        let response: Response | undefined;
        let released = false;
        release = async () => {
          if (released) return;
          released = true;
          abort(); clearTimeout(timeout);
          lifetime.signal.removeEventListener('abort', abort);
          signal?.removeEventListener('abort', abort);
          await response?.body?.cancel().catch(() => undefined);
        };
        response = await fetch(admitted.url, {
          method: 'POST', redirect: 'error', signal: controller.signal,
          headers: { authorization: 'Bearer ' + admitted.apiKey, 'content-type': 'application/json' },
          body: JSON.stringify({ ...payload, model }),
        });
        await live();
        // Revocation, endpoint replacement or model removal during connection
        // establishment must not publish an already-stale successful stream.
        const latest = connection(await deps.readBinding(), deps);
        await live();
        if (latest.url.href !== admitted.url.href || latest.apiKey !== admitted.apiKey ||
            latest.models.get(payload.model) !== model || controller.signal.aborted) throw denied();
        return { response, release };
      } catch {
        await release?.();
        throw denied();
      }
    },
  };
}
