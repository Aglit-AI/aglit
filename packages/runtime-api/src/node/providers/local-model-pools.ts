import { randomInt } from 'node:crypto';
import { createModelAccountPool, createModelAccountPoolPolicyState, type ModelAccountPoolPolicyState } from './model-account-pool';
import type { LocalModelConnection } from './model-connection-service';
import type { ModelAccountPool } from './model-connection-store';

// Contains routing state only, never credentials or authorized transport handles.
const policies = new Map<string, ModelAccountPoolPolicyState>();
export const nativeVoiceAccountAvailable = (value: LocalModelConnection): boolean =>
  value.available && value.native_voice === true && Boolean(value.readCredential || value.readNativeVoice) &&
  (value.expiresAt ?? Infinity) > Date.now() && (Boolean(value.readNativeVoice) || value.models.some(model => ['codex', 'grok', 'gemini', 'claude'].includes(model.provider)));
export function localModelPools(deps: {
  ownerId: string; scopeId: string; pools: readonly ModelAccountPool[]; accounts: readonly LocalModelConnection[];
  assertOwner(): Promise<unknown>;
  readPool(id: string): Promise<ModelAccountPool | undefined>;
  readAccounts(): Promise<LocalModelConnection[]>;
  pinAccount(poolId: string, sessionId: string, candidate?: string): Promise<string | undefined>;
}): LocalModelConnection[] {
  return deps.pools.map(config => {
    const signature = JSON.stringify(config);
    const key = JSON.stringify([deps.ownerId, deps.scopeId, config]);
    let policy = policies.get(key);
    if (!policy) { if (policies.size >= 128) policies.delete(policies.keys().next().value!);
      policy = createModelAccountPoolPolicyState(); policies.set(key, policy); }
    const members = deps.accounts.filter(value => config.connection_ids.includes(value.id));
    const models = new Map(members.filter(value => value.available && (value.expiresAt ?? Infinity) > Date.now()).flatMap(value => value.models.map(model => [model.id, model] as const)));
    if (models.size > 512) models.clear(); // A changed provider catalog must still satisfy the public contract.
    const assertPool = async () => {
      await deps.assertOwner();
      if (JSON.stringify(await deps.readPool(config.id)) !== signature) throw Error('Model account pool changed');
    };
    return { id: config.id, name: config.name, kind: 'local', available: models.size > 0, models: [...models.values()],
      native_voice: members.some(nativeVoiceAccountAvailable),
      async readCredential(model, sessionId) {
        await assertPool();
        const eligible = (await deps.readAccounts()).filter(value =>
          config.connection_ids.includes(value.id) && value.available && value.readCredential &&
          (value.expiresAt ?? Infinity) > Date.now() && value.models.some(item => item.id === model));
        if (!eligible.length) throw Error('Model account pool unavailable');
        const candidate = eligible[randomInt(eligible.length)];
        const id = sessionId ? await deps.pinAccount(config.id, sessionId, candidate.id) : candidate.id;
        const account = eligible.find(value => value.id === id);
        if (!account?.readCredential) throw Error('This chat’s model account is unavailable');
        const credential = await account.readCredential(model, sessionId);
        await assertPool();
        return credential;
      },
      async dispatch(request, signal) {
        const lifetime = new AbortController();
        const combined = AbortSignal.any([signal, lifetime.signal]);
        const pool = createModelAccountPool({ ownerId: deps.ownerId, poolId: config.id, signal: combined,
          assertOwner: assertPool, policyState: policy,
          readAccounts: async () => (await deps.readAccounts()).filter(value => config.connection_ids.includes(value.id)).map(value => ({
            ownerId: deps.ownerId, id: value.id, revision: value.accountRevision ?? value.id, available: value.available,
            expiresAt: value.expiresAt, models: value.models.map(model => model.id),
          })),
          transport: account => ({ close() {}, async dispatch(bytes, abort) {
            await assertPool();
            const value = (await deps.readAccounts()).find(value => value.id === account.id);
            if (!value?.available || (value.accountRevision ?? value.id) !== account.revision) throw Error('Model account changed');
            return value.dispatch(JSON.parse(bytes.toString('utf8')), AbortSignal.any([combined, ...(abort ? [abort] : [])]));
          } }),
        });
        let checking = false;
        const timer = setInterval(() => { if (!checking) { checking = true;
          void assertPool().catch(() => lifetime.abort()).finally(() => { checking = false; }); } }, 1000);
        const cleanup = () => { clearInterval(timer); lifetime.abort(); };
        try {
          const result = await pool.dispatch(Buffer.from(JSON.stringify(request)), combined);
          return { response: result.response, release: async () => { cleanup(); await result.release(); } };
        } catch (error) { cleanup(); throw error; }
      } };
  });
}
