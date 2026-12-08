import type { ModelAccountQuotaSnapshot, ModelDispatch } from '@aglit-ai/runtime-api/node/providers/model-connection-service';

export function unavailableModelAccount(quota?: ModelAccountQuotaSnapshot): ModelDispatch {
  const exhausted = quota?.windows.filter(window => window.usedPercent >= 100) ?? [];
  const resetAt = Math.max(0, ...exhausted.map(window => window.resetAt ?? 0));
  const delay = Math.ceil((resetAt - Date.now()) / 1000);
  const response = Response.json({ error: exhausted.length ? 'Model account quota exhausted' : 'Model account unavailable' }, {
    status: exhausted.length ? 429 : 503,
    headers: delay > 0 ? { 'retry-after': String(delay) } : {},
  });
  return { response, release: async () => { await response.body?.cancel().catch(() => undefined); } };
}
