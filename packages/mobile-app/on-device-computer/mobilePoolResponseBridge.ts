import { formatRemoteSseEvent } from '@aglit-ai/crypto/remote-http-channel';
import { RUNTIME_API_ROUTE_DEFS } from '@aglit-ai/types/generated/runtime-api-types';
import type { RuntimeApi } from '@aglit-ai/types';
import type { MobileSharedCodexModels } from './mobileSharedCodexModels';
import { validateNativeInput } from './schemaValidation';

export type MobilePoolSelection = {
  connectionId: string; sessionId: string; model: string; provider?: string;
};
export type MobilePoolNativeModule = {
  poolAvailable?: boolean;
  startPool(namespace: string): Promise<void>;
  takePool(namespace: string): Promise<string | null>;
  sendPool(namespace: string, id: number, chunk: string, status: 0 | 1 | 2): Promise<boolean>;
};

// The engine only sees loopback HTTP. Keep a local, bounded explanation for
// the owning turn without displaying response bodies, credentials or URLs.
function poolFailure(error: unknown) {
  const code = error instanceof Error ? error.message : '';
  const status = (error as { status?: unknown } | null)?.status;
  if (code === 'Model Account Pool unavailable') return 'The phone could not reach the team model pool. Check the sharing computer.';
  if (code === 'Choose an available model and provider in the Model Account Pool') return 'The selected model is missing from the current pool. Check Chat settings.';
  if (code === 'Invalid local account pool request') return 'The phone engine sent a different model or an invalid streaming request.';
  if (code === 'Original Model Account Pool response is unavailable') return 'The original model connection is no longer available. Check Chat settings.';
  if (code === 'Claude needs a complete Messages request from this phone') return 'The phone could not convert this turn to Claude Messages.';
  if (code === 'Claude needs the full conversation') return 'Claude needs the full conversation. The phone sent only a response reference.';
  if (code === 'Claude returned an invalid or failed event') return 'The Claude stream returned an error before the reply completed.';
  if (code === 'authenticated_device_stream_required') return 'The sharing computer did not return a verified stream.';
  if (code === 'native_device_read_transport_failed') return 'The phone lost its connection to the sharing computer.';
  if (typeof status === 'number' && Number.isInteger(status) && status >= 400 && status <= 599) {
    if (status === 429) {
      switch ((error as { diagnostic?: unknown }).diagnostic) {
        case 'claude_host_concurrency': return 'The sharing computer is busy with other Claude requests (HTTP 429). Try again when one finishes.';
        case 'provider_rate_limit': return 'The model provider rate-limited this request (HTTP 429). Try again later.';
        case 'team_quota_exhausted': return 'The team has used its daily Aglit pool allowance (HTTP 429).';
        case 'team_user_quota_exhausted': return 'You have used your daily Aglit pool allowance (HTTP 429).';
        case 'team_pool_model_exhausted': return 'No account in the team pool can serve this model right now (HTTP 429).';
        default: return 'The shared model declined this request (HTTP 429). Try later or choose another model in Chat settings.';
      }
    }
    if (status === 403 || status === 401 || status === 428) return 'The shared model denied access. Check pairing and the account on the sharing computer.';
    return 'The shared model request failed (HTTP ' + status + '). Check the account on the sharing computer.';
  }
  return 'The phone could not complete the verified model stream. Check the selected account in Chat settings.';
}

export async function pumpMobilePoolResponses(
  native: MobilePoolNativeModule,
  namespace: string,
  models: MobileSharedCodexModels,
  selection: MobilePoolSelection,
  signal: AbortSignal,
  reportFailure: (failure: string | undefined) => void
) {
  const inFlight = new Set<Promise<void>>();
  // This pump belongs to one native turn. The engine can issue new loopback
  // jobs after a refusal. Keep answering those jobs locally until the turn ends.
  let rateLimited: string | undefined;
  try {
    while (!signal.aborted) {
      if (inFlight.size >= 4) await Promise.race(inFlight);
      if (signal.aborted) break;
      const next = await native.takePool(namespace);
      if (!next || signal.aborted) continue;
      const job = JSON.parse(next) as { id?: unknown; body?: unknown; messages?: unknown };
      const id = job.id;
      if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0 || !job.body) continue;
      if (rateLimited) {
        await native.sendPool(namespace, id, 'refused', 2).catch(() => false);
        continue;
      }
      reportFailure(undefined);
      const request = new AbortController();
      const stop = () => request.abort();
      signal.addEventListener('abort', stop, { once: true });
      const task = (async () => {
        try {
          await dispatchMobilePoolResponse(models, selection, JSON.stringify(job.body), request.signal, async chunk => {
            if (request.signal.aborted || !await native.sendPool(namespace, id, chunk, 0)) {
              request.abort();
              throw new Error('Model Account Pool stream stopped');
            }
          }, job.messages);
          if (!request.signal.aborted) await native.sendPool(namespace, id, '', 1);
        } catch (error) {
          if (request.signal.aborted) return;
          // A failed dispatch may already have reached the account owner.
          // End this request once instead of retrying it as a loopback 502.
          const failure = poolFailure(error);
          if ((error as { status?: unknown } | null)?.status === 429) rateLimited ??= failure;
          reportFailure(rateLimited ?? failure);
          await native.sendPool(namespace, id, 'refused', 2).catch(() => false);
        } finally {
          signal.removeEventListener('abort', stop);
        }
      })();
      inFlight.add(task);
      void task.finally(() => inFlight.delete(task));
    }
  } finally {
    await Promise.all(inFlight);
  }
}

export async function dispatchMobilePoolResponse(
  models: MobileSharedCodexModels,
  selection: MobilePoolSelection,
  json: string,
  signal: AbortSignal,
  write: (frame: string) => Promise<void>,
  messages?: unknown
) {
  if (signal.aborted) throw new Error('Model Account Pool request stopped');
  const body: unknown = JSON.parse(json);
  validateNativeInput(RUNTIME_API_ROUTE_DEFS.proxyModelResponses.requestBodySchema!, body);
  if (!body || typeof body !== 'object' || !('stream' in body) || body.stream !== true ||
      'team_id' in body || 'connection_id' in body || !('model' in body) || body.model !== selection.model) throw new Error('Invalid local account pool request');

  await models.streamPool(selection.connectionId, body as RuntimeApi.ModelResponseRequest, signal, async (payload, protocol) => {
    if (signal.aborted) throw new Error('Model Account Pool request stopped');
    if (!payload || typeof payload !== 'object' || !('_aglitSse' in payload) || payload._aglitSse !== 2)
      throw new Error('Invalid Model Account Pool stream event');
    if (protocol === 'anthropic-messages') {
      if (!('data' in payload)) return;
      const event = payload.data;
      if (!event || typeof event !== 'object' || !('type' in event) || typeof event.type !== 'string' || event.type === 'error')
        throw Error('Claude returned an invalid or failed event');
      await write('anthropic-messages:' + JSON.stringify(event));
      return;
    }
    const frame = formatRemoteSseEvent(payload);
    if (frame) await write(frame + '\n\n');
  }, selection.sessionId, selection.provider, messages);
}
