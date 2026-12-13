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

export async function pumpMobilePoolResponses(
  native: MobilePoolNativeModule,
  namespace: string,
  models: MobileSharedCodexModels,
  selection: MobilePoolSelection,
  signal: AbortSignal
) {
  const inFlight = new Set<Promise<void>>();
  try {
    while (!signal.aborted) {
      if (inFlight.size >= 4) await Promise.race(inFlight);
      if (signal.aborted) break;
      const next = await native.takePool(namespace);
      if (!next || signal.aborted) continue;
      const job = JSON.parse(next) as { id?: unknown; body?: unknown };
      const id = job.id;
      if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0 || !job.body) continue;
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
          });
          if (!request.signal.aborted) await native.sendPool(namespace, id, '', 1);
        } catch {
          if (!request.signal.aborted) await native.sendPool(namespace, id, '', 2).catch(() => false);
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
  write: (frame: string) => Promise<void>
) {
  if (signal.aborted) throw new Error('Model Account Pool request stopped');
  const body: unknown = JSON.parse(json);
  validateNativeInput(RUNTIME_API_ROUTE_DEFS.proxyModelResponses.requestBodySchema!, body);
  if (!body || typeof body !== 'object' || !('stream' in body) || body.stream !== true ||
      'team_id' in body || 'connection_id' in body || !('model' in body) || body.model !== selection.model) throw new Error('Invalid local account pool request');

  await models.streamPool(selection.connectionId, body as RuntimeApi.ModelResponseRequest, signal, async payload => {
    if (signal.aborted) throw new Error('Model Account Pool request stopped');
    if (!payload || typeof payload !== 'object' || !('_aglitSse' in payload) || payload._aglitSse !== 2)
      throw new Error('Invalid Model Account Pool stream event');
    const frame = formatRemoteSseEvent(payload);
    if (frame) await write(frame + '\n\n');
  }, selection.sessionId, selection.provider);
}
