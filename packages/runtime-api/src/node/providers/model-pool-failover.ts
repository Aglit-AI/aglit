import { createHash } from 'node:crypto';
import { NoEligiblePoolAccount } from './model-account-pool';
import { requestProtocol } from '../../../provider/provider-sharing.cjs';
import type { LocalModelConnection, ModelConnectionDependencies, ModelDispatch } from './model-connection-service';
import type { RuntimeApi } from '@aglit-ai/types';

export const managedId = 'local:aglit-account-pool';

// Only a routing hint. Each attempt still needs the current catalog, owner and
// grant. Never persist a failover over an employee's chosen default.
const winners = new Map<string, string>();

async function retryable(response: Response): Promise<boolean> {
  if (![429, 502, 503, 504].includes(response.status) || response.bodyUsed) return false;
  // Explicit gateway denials include team quota and membership failures.
  // Inspect only a bounded error, preserving the original for the caller.
  const contentType = response.headers.get('content-type') ?? '';
  if (contentType.includes('text/event-stream')) return false;
  if (!response.body) return true;
  const reader = response.clone().body?.getReader();
  if (!reader) return false;
  let timedOut = false;
  const deadline = setTimeout(() => { timedOut = true; void reader.cancel().catch(() => undefined); }, 2000);
  try {
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if ((size += value.byteLength) > 16384) return false;
      chunks.push(value);
    }
    if (timedOut) return false;
    const text = Buffer.concat(chunks).toString('utf8').trim();
    if (!contentType.includes('json') && !text.startsWith('{')) return true;
    const error = JSON.parse(text);
    return error?.fallback_allowed !== false && error?.error?.fallback_allowed !== false;
  } catch { return false; }
  finally { clearTimeout(deadline); void reader.cancel().catch(() => undefined); }
}

/** Local inference only. Hosted pool requests and remote clients cannot
 * re-export the device's managed grant or recursively route through it. */
export async function dispatchModelPool(
  deps: ModelConnectionDependencies, selected: string, body: RuntimeApi.ModelResponseRequest,
  signal: AbortSignal, managed: LocalModelConnection, initialTeam?: LocalModelConnection,
): Promise<ModelDispatch> {
  const { connection_id: _, ...request } = body;
  // The managed connection carries the team binding from signed discovery.
  // A saved team ID must never pick up the grant of a different team.
  const teamId = managed.teamPoolId;
  const unavailable = () => Object.assign(Error('Model pool unavailable'), { code: 'MODEL_CONNECTION_UNAVAILABLE' });
  if (!teamId || managed.id !== managedId || (selected !== managedId && selected !== teamId)) throw unavailable();
  const protocol = requestProtocol(body);
  const key = createHash('sha256').update(JSON.stringify([deps.ownerId, deps.scopeId, teamId,
    selected, body.model, protocol, body.prompt_cache_key ?? null])).digest('hex');
  // Never send a stateful continuation to an unrelated request's winner.
  const first = body.previous_response_id && !body.prompt_cache_key ? selected : winners.get(key) ?? selected;
  const routes = [first];
  if (!body.previous_response_id) routes.push(first === managedId ? teamId : managedId);
  let refused: ModelDispatch | undefined;
  const original = selected === managedId ? managed : initialTeam;
  let provider = original?.models.find(entry => entry.id === body.model)?.provider;
  try {
    for (const id of routes) {
      signal.throwIfAborted();
      await deps.assertOwner();
      const pool = id === managedId ? managed : initialTeam ?? await deps.teamPool?.(teamId, body.model);
      if (!pool?.available || pool.id !== id || (pool.expiresAt ?? Infinity) <= Date.now()) continue;
      const model = pool.models.find(entry => entry.id === body.model);
      if (!model || (provider && provider !== model.provider)) continue;
      if (Boolean(pool.claudeCodeModels?.includes(body.model)) !== (protocol === 'anthropic-messages')) continue;
      provider = model.provider;
      await deps.assertOwner();
      signal.throwIfAborted();
      // Never replay an ambiguous transport error, a continuation or an
      // already exposed stream. Keep the first refusal if no alternate exists.
      let result: ModelDispatch;
      try { result = await pool.dispatch(request, signal); }
      catch (error) {
        if (!(error instanceof NoEligiblePoolAccount)) throw error;
        if (winners.get(key) === id) winners.delete(key);
        continue;
      }
      if (result.response.ok) {
        if (winners.size >= 512 && !winners.has(key)) winners.delete(winners.keys().next().value!);
        winners.set(key, id);
        return result;
      }
      if (id !== first || routes.length === 1 || !await retryable(result.response)) return result;
      if (winners.get(key) === id) winners.delete(key);
      refused = result;
    }
    if (refused) {
      const result = refused;
      refused = undefined;
      return result;
    }
    throw unavailable();
  } finally { await refused?.release().catch(() => undefined); }
}
