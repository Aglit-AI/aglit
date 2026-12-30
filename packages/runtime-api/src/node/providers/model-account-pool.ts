import { createHash, randomUUID } from 'node:crypto';
import { createPoolLoad, selectAccountIndex, accountRetryAt, accountAffinity } from '../../../provider/account-pool.cjs';
import type { LiteLLMAccountTransport } from './litellm-account-transport';

// Only bounded identifiers and counters cross the diagnostic boundary.
export type PoolRequestEvent = {
  request: string; pool: string; chat?: string; account: string; model: string;
  attempt: number; eligible: number; pinned: boolean; balanced: boolean;
  event: 'accepted' | 'rejected' | 'transport_error' | 'usage';
  status?: number; retry?: boolean;
  input?: number; cached?: number; output?: number; reasoning?: number;
};
const fingerprint = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 16);
const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;

export type ModelPoolAccount = Readonly<{
  ownerId: string;
  id: string;
  /** Same provider login can be reachable through more than one device. */
  accountIdentity?: string;
  /** Changes on re-login/credential replacement, never contains the credential. */
  revision: string;
  available: boolean;
  expiresAt?: number;
  models: readonly string[];
}>;
const unavailable = () => new Error('Model account pool unavailable');
/** Selection exhausted the eligible members before submitting anything upstream. */
export class NoEligiblePoolAccount extends Error {
  constructor() { super('Model account pool unavailable'); }
}
export type ModelAccountPoolPolicyState = {
  failures: Map<string, { revision: string; retryAt: number }>;
  sticky: Map<string, string>;
  responses: Map<string, string>;
  cursor: number;
  load?: ReturnType<typeof createPoolLoad>;
  quotaUntil?: Map<string, number>;
};
export const createModelAccountPoolPolicyState = (): ModelAccountPoolPolicyState => ({ failures: new Map(), sticky: new Map(), responses: new Map(), cursor: 0 });

function routingFields(body: Buffer): { model: unknown; previousResponseId: unknown; affinity: string | undefined } {
  const request = JSON.parse(body.toString('utf8'));
  return { model: request?.model, previousResponseId: request?.previous_response_id, affinity: accountAffinity(request) ?? undefined };
}

/** A pool is an explicit native-owned set of accounts for one owner. It never
 * falls back to another model, owner, pool or ambient credential. */
export function createModelAccountPool(deps: {
  ownerId: string;
  poolId: string;
  signal: AbortSignal;
  assertOwner(): Promise<unknown>;
  readAccounts(): Promise<readonly ModelPoolAccount[]>;
  transport(account: ModelPoolAccount): LiteLLMAccountTransport;
  now?(): number;
  policyState?: ModelAccountPoolPolicyState;
  balanceResponses?: boolean;
  onRequest?(event: PoolRequestEvent): void;
}) {
  const policy = deps.policyState ?? createModelAccountPoolPolicyState();
  const { failures, sticky, responses } = policy;
  const load = deps.balanceResponses ? (policy.load ??= createPoolLoad()) : undefined;
  const quotaUntil = policy.quotaUntil ??= new Map<string, number>();
  let closed = false;
  const now = deps.now ?? Date.now;
  const live = async () => { deps.signal.throwIfAborted(); if (closed) throw unavailable(); await deps.assertOwner(); deps.signal.throwIfAborted(); if (closed) throw unavailable(); };
  const read = async () => {
    await live(); const accounts = await deps.readAccounts(); await live();
    if (accounts.length > 128 || new Set(accounts.map(value => value.id)).size !== accounts.length ||
        accounts.some(value => value.ownerId !== deps.ownerId || !value.id || !value.revision || value.models.length > 512 ||
          value.expiresAt !== undefined && !Number.isFinite(value.expiresAt))) throw unavailable();
    const ids = new Set(accounts.map(value => value.id));
    for (const [id, until] of quotaUntil) if (until <= now()) quotaUntil.delete(id);
    for (const id of failures.keys()) if (!ids.has(id)) failures.delete(id);
    for (const [key, id] of sticky) if (!ids.has(id)) sticky.delete(key);
    for (const [key, id] of responses) if (!ids.has(id)) responses.delete(key);
    return accounts;
  };
  return {
    close() { closed = true; quotaUntil.clear(); sticky.clear(); failures.clear(); responses.clear(); },
    async models() {
      return [...new Set((await read()).filter(value => value.available && (value.expiresAt ?? Infinity) > now()).flatMap(value => [...value.models]))];
    },
    async dispatch(body: Buffer, signal: AbortSignal, affinityKey?: string) {
      if (!Buffer.isBuffer(body) || !body.length) throw unavailable();
      body = Buffer.from(body);
      // Keep only the routing fields. The stream closures below share this scope,
      // so holding the parsed request kept a full conversation copy alive per stream.
      const { model: requestedModel, previousResponseId, affinity: requestAffinity } = routingFields(body);
      affinityKey ??= requestAffinity;
      if (typeof requestedModel !== 'string' || !requestedModel || affinityKey !== undefined && (!affinityKey || affinityKey.length > 512)) throw unavailable();
      const request = deps.onRequest ? randomUUID() : undefined;
      const attempted = new Set<string>();
      const affinity = affinityKey ? createHash('sha256').update(deps.poolId + '\n' + affinityKey).digest('hex') : undefined;
      // Stateful Responses continuations cannot migrate between accounts. Full
      // input/tool-result histories can be retried before the stream is exposed.
      const priorAccount = typeof previousResponseId === 'string' ? responses.get(previousResponseId) : undefined;
      const affinityAccount = affinity ? sticky.get(affinity) : undefined;
      if (priorAccount && affinityAccount && priorAccount !== affinityAccount) throw unavailable();
      const initial = await read();
      const pinned = priorAccount ?? affinityAccount ?? (previousResponseId && initial.length === 1 ? initial[0].id : undefined);
      if (previousResponseId && !pinned) throw unavailable();
      const hash = affinity ? Number.parseInt(affinity.slice(0, 8), 16) : policy.cursor++ >>> 0;
      for (let attempt = 0; attempt < 128; attempt++) {
        signal.throwIfAborted();
        const accounts = await read();
        // Transient 5xx failures can be retried as a last resort. A quota refusal
        // applies to the login across routes, even if its local revision changes.
        const login = (index: number) => accounts[index].accountIdentity ?? accounts[index].id;
        const rank = load?.rank(affinityKey, now());
        const available = (candidate: number, afterCoolDown: boolean): boolean => {
          const account = accounts[candidate], failure = failures.get(account.id);
          return (quotaUntil.get(login(candidate)) ?? 0) <= now() &&
            account.available && account.models.includes(requestedModel) && (account.expiresAt ?? Infinity) > now() &&
            !attempted.has(account.id) && (!previousResponseId || account.id === pinned) &&
            (!failure || failure.revision !== account.revision || failure.retryAt <= now() ||
              afterCoolDown && failure.retryAt !== Infinity);
        };
        const preferred = pinned ?? (affinity && sticky.get(affinity));
        const pick = (afterCoolDown: boolean): number => selectAccountIndex({ count: accounts.length, hash,
          chatKey: affinityKey, identity: login, load: rank,
          sticky: accounts.findIndex(value => value.id === preferred),
          available: candidate => available(candidate, afterCoolDown),
        });
        let index = pick(false);
        const lastResort = index < 0;
        if (lastResort) index = pick(true);
        if (index < 0 && !previousResponseId && !attempted.size) throw new NoEligiblePoolAccount();
        if (index < 0) throw unavailable();
        const account = accounts[index];
        const meta = request && {
          request, pool: fingerprint(deps.poolId), chat: affinity?.slice(0, 16),
          account: fingerprint(login(index)), attempt: attempt + 1,
          model: /^[a-z0-9._-]{1,80}$/i.test(requestedModel) ? requestedModel : 'custom',
          eligible: accounts.filter((_, i) => available(i, lastResort)).length,
          pinned: account.id === preferred, balanced: !!rank,
        };
        const record = (event: PoolRequestEvent['event'], details: Partial<PoolRequestEvent> = {}) => {
          if (!meta) return;
          try { deps.onRequest?.({ ...meta, event, ...details }); } catch { /* Diagnostics must never break dispatch. */ }
        };
        attempted.add(account.id);
        const transport = deps.transport(account);
        load?.reserve(affinityKey, login(index), now());
        let result: Awaited<ReturnType<LiteLLMAccountTransport['dispatch']>>;
        try { result = await transport.dispatch(body, signal); }
        catch (error) { record('transport_error'); transport.close(); throw error; } // Unknown failures/owner revocation never authorize a retry.
        try {
          const current = (await read()).find(value => value.id === account.id);
          if (!current || current.revision !== account.revision || !current.models.includes(requestedModel) ||
              (current.expiresAt ?? Infinity) <= now() || signal.aborted) throw unavailable();
          const status = result.response.status;
          if (status === 429) {
            const until = accountRetryAt(result.response.headers.get('retry-after'), now(), 60000, true);
            quotaUntil.set(login(index), Math.max(until, quotaUntil.get(login(index)) ?? 0));
          }
          if ([401, 403, 429, 500, 502, 503, 504].includes(status) && !previousResponseId) {
            failures.set(account.id, { revision: account.revision,
              retryAt: status === 401 || status === 403 ? Infinity : accountRetryAt(result.response.headers.get('retry-after'), now(), 60000, status === 429) });
            const another = pick(false) >= 0 || pick(true) >= 0;
            record('rejected', { status, retry: another });
            const retryAfter = result.response.headers.get('retry-after');
            console.warn(`[ModelAccountPool] The model provider answered ${status}${retryAfter ? ` (retry-after ${retryAfter.slice(0, 32)})` : ''} for ${requestedModel}; ` +
              (another ? 'trying another account' : `no other account of ${accounts.length} can take it, so the provider's answer goes to the chat`));
            if (another) { await result.release(); transport.close(); continue; }
            // The last account's answer is the provider's own (rate limit, outage). Hand it
            // to the chat as it is instead of replacing it with "pool unavailable".
            let handedBack = false;
            const refused = result;
            return { response: refused.response, release: async () => {
              if (handedBack) return; handedBack = true;
              try { await refused.release(); } finally { transport.close(); }
            } };
          }
          record(result.response.ok ? 'accepted' : 'rejected', { status });
          if (!current.available) throw unavailable();
          if (result.response.ok) load?.accepted(affinityKey, login(index), now());
          if (result.response.ok && affinity) {
            if (sticky.size >= 4096 && !sticky.has(affinity)) sticky.delete(sticky.keys().next().value!);
            sticky.set(affinity, account.id);
          }
          // No retry is possible after returning a response body to the harness.
          // Nor is the request needed again; release its copy before the stream drains.
          body = Buffer.alloc(0);
          let released = false;
          const release = async () => { if (released) return; released = true; try { await result.release(); } finally { transport.close(); } };
          if (!result.response.ok || !result.response.body) return { response: result.response, release };
          // Remember the actual account for Responses continuations, including
          // clients without an explicit native session affinity key. Inspect a
          // bounded copy while preserving the original stream and backpressure.
          const reader = result.response.body.getReader(), decoder = new TextDecoder();
          let pending = '', tracking = true;
          const streaming = result.response.headers.get('content-type')?.includes('text/event-stream');
          let rememberedId = false;
          const remember = (value: any) => {
            const usage = value?.response?.usage ?? value?.usage;
            if (meta && usage && (value?.object === 'response' || value?.type === 'response.completed' ||
                value?.type === 'response.incomplete' || value?.type === 'response.failed')) {
              record('usage', { input: count(usage.input_tokens), output: count(usage.output_tokens),
                cached: count(usage.input_tokens_details?.cached_tokens),
                reasoning: count(usage.output_tokens_details?.reasoning_tokens) });
              tracking = false;
            }
            if (rememberedId) return;
            const id = value?.response?.id ?? (value?.object === 'response' ? value.id : undefined);
            if (typeof id !== 'string' || !id || id.length > 4096) return;
            if (responses.size >= 4096 && !responses.has(id)) responses.delete(responses.keys().next().value!);
            responses.set(id, account.id);
            rememberedId = true;
            if (!meta) tracking = false;
          };
          const inspect = (text: string, final = false) => {
            if (!tracking) return;
            pending = (pending + text).replace(/\r\n/g, '\n');
            if (pending.length > 4 * 1048576) { pending = ''; tracking = false; return; }
            if (streaming) {
              let end: number;
              while ((end = pending.indexOf('\n\n')) >= 0) {
                const event = pending.slice(0, end); pending = pending.slice(end + 2);
                for (const line of event.split('\n')) if (line.startsWith('data: ') && line !== 'data: [DONE]') {
                  // Skip high-volume deltas once the continuation is bound.
                  if (!tracking || (rememberedId && !line.includes('"usage"'))) continue;
                  try { remember(JSON.parse(line.slice(6))); } catch { /* Provider errors remain visible to the harness. */ }
                }
              }
            } else if (final) { try { remember(JSON.parse(pending)); } catch {} pending = ''; }
          };
          const response = new Response(new ReadableStream<Uint8Array>({
            async pull(controller) {
              try {
                const next = await reader.read();
                inspect(next.done ? decoder.decode() : decoder.decode(next.value, { stream: true }), next.done);
                if (next.done) { controller.close(); await release(); } else controller.enqueue(next.value);
              } catch (error) { controller.error(error); await reader.cancel().catch(() => undefined); await release(); }
            },
            async cancel() { try { await reader.cancel(); } finally { await release(); } },
          }), { status: result.response.status, headers: result.response.headers });
          return { response, release };
        } catch (error) { await result.release(); transport.close(); throw error; }
      }
      throw unavailable();
    },
  };
}
