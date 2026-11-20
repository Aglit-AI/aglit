import { createHash, createPublicKey } from 'node:crypto';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { createModelAccountPool, createModelAccountPoolPolicyState } from '@aglit-ai/runtime-api/node/providers/model-account-pool';
import type { ModelConnectionState } from '@aglit-ai/runtime-api/node/providers/model-connection-store';
import { nativeVoiceAccountAvailable, type LocalModelConnection, type NativeVoiceAccount } from '@aglit-ai/runtime-api/node/providers/model-connection-service';
import type { RuntimeApi } from '@aglit-ai/types';
import type { FileStorageManager } from '../core/file-storage-manager';
import { currentEnrollmentTeam } from '../remote/team-enrollment-trust';
import { getPublicApiBaseUrl } from '../../config/remote-config';
import { createBearerAuthHeaders } from '../../utils/public-api-client';
import { privateAccountDeviceChannel } from '../remote/private-account-device-channel';
import { requestRemoteModel } from './remote-model-connection-client';

type AccountRef = { deviceId: string; connectionId: string };
type PoolSnapshot = { revision: number; canManage: boolean; accounts: AccountRef[] };
type Owner = { ownerId: string; token: string; sessionId: string; email: string };
type LocalAccounts = (ids?: readonly string[]) => Promise<LocalModelConnection[]>;
type PoolRequest = { expectedRevision: number; accounts: AccountRef[]; action?: 'import'; deviceId?: string; sourceRevision?: number };

export async function readTeamAccountPool(token: string, teamId: string, update?: PoolRequest): Promise<PoolSnapshot> {
  const url = new URL('/api/team/account-pool', getPublicApiBaseUrl());
  if (!update) url.searchParams.set('teamId', teamId);
  const headers = new Headers(createBearerAuthHeaders(token));
  if (update) {
    headers.set('Content-Type', 'application/json');
    headers.set('Origin', url.origin);
  }
  const response = await fetch(url, {
    method: update ? 'POST' : 'GET', redirect: 'error', cache: 'no-store', headers,
    ...(update ? { body: JSON.stringify({ teamId, ...update }) } : {}),
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw Object.assign(Error(response.status === 409 ? 'Model Account Pool changed. Refresh and try again.' : 'Model Account Pool unavailable (HTTP ' + response.status + ')'), { status: response.status });
  }
  const view = await response.json() as PoolSnapshot;
  if (!Number.isSafeInteger(view.revision) || typeof view.canManage !== 'boolean' ||
      !Array.isArray(view.accounts) || view.accounts.length > 128 ||
      view.accounts.some(account => typeof account.deviceId !== 'string' || typeof account.connectionId !== 'string'))
    throw Error('Invalid Model Account Pool response');
  return view;
}

export function teamPoolId(teamId: string) {
  return 'local:team-pool:' + createHash('sha256').update(teamId).digest('hex').slice(0, 32);
}

/** Confirm the original enrollment before any hosted pool catalog or dispatch. */
export async function teamPoolHost(storage: FileStorageManager, token: string, teamId: string) {
  const deviceId = getLocalSessionDeviceId();
  const enrollment = await currentEnrollmentTeam(storage, deviceId, true);
  if (enrollment?.teamId !== teamId || getLocalSessionDeviceId() !== deviceId)
    throw Error('Original team computer required');
  const pool = await readTeamAccountPool(token, teamId);
  return { deviceId, pool, enrollment };
}

export function teamPoolCatalog(accounts: readonly LocalModelConnection[]): RuntimeApi.ModelEndpointCatalog {
  const data = new Map<string, RuntimeApi.ModelEndpointCatalog['data'][number]>();
  const views: RuntimeApi.ModelConnection[] = [];
  for (const account of accounts) {
    if (!account.available || (account.expiresAt ?? Infinity) <= Date.now() || !account.models.length) continue;
    const models = account.models.map(model => ({ id: model.id, name: model.name, provider: model.provider, transport: 'private-endpoint' as const }));
    for (const model of models) data.set(model.id, model);
    views.push({ id: account.id, name: account.name, kind: 'local', available: true, models });
  }
  return { object: 'list', data: [...data.values()], accounts: views };
}

export async function migrateTeamAccountPool(storage: FileStorageManager, owner: Owner, assertOwner: () => Promise<void>,
  migrateSelections: (poolIds: string[], teamPoolId: string) => Promise<void>) {
  const previous = await storage.modelConnections<ModelConnectionState>('read', { ownerId: owner.ownerId });
  if (!previous.pools?.length) return;
  const deviceId = getLocalSessionDeviceId();
  const enrollment = await currentEnrollmentTeam(storage, deviceId, true);
  if (!enrollment) throw Error('Enroll this computer to migrate its model account pool');
  const { teamId } = enrollment;
  const snapshot = await readTeamAccountPool(owner.token, teamId);
  if (!snapshot.canManage) throw Error('A team administrator must migrate this account pool');
  const accounts = [...new Set(previous.pools.flatMap(pool => pool.connection_ids))].map(connectionId => ({ deviceId, connectionId }));
  await assertOwner();
  if ((await currentEnrollmentTeam(storage, deviceId, true))?.teamId !== teamId)
    throw Error('Team changed before pool migration');
  await readTeamAccountPool(owner.token, teamId, {
    action: 'import', deviceId, sourceRevision: previous.revision, expectedRevision: snapshot.revision, accounts,
  });
  await assertOwner();
  await migrateSelections(previous.pools.map(pool => pool.id), teamPoolId(teamId));
  await assertOwner();
  try {
    await storage.modelConnections('finish-team-pool-migration', {
      ownerId: owner.ownerId, expected_revision: previous.revision, teamPoolId: teamPoolId(teamId),
    });
  } catch (error) {
    // A concurrent migration may have already retired precisely this source.
    const current = await storage.modelConnections<ModelConnectionState>('read', { ownerId: owner.ownerId });
    if (current.pools?.length) throw error;
  }
}


const automaticMembership = new Map<string, Promise<void>>();

/** New local account identities join the existing team pool once. Native
 * credentials stay on this computer, and later explicit pool removals persist. */
export async function shareNewTeamModelAccounts(storage: FileStorageManager, owner: Owner,
  assertOwner: () => Promise<void>, accounts: readonly LocalModelConnection[]): Promise<void> {
  const deviceId = getLocalSessionDeviceId();
  const key = JSON.stringify([storage.userDataPath, owner.ownerId, owner.sessionId, deviceId]);
  const pending = automaticMembership.get(key);
  if (pending) {
    await pending;
    return shareNewTeamModelAccounts(storage, owner, assertOwner, accounts);
  }
  const work = async () => {
    await assertOwner();
    const enrollment = await currentEnrollmentTeam(storage, deviceId, true);
    if (!enrollment) return;
    const { teamId } = enrollment;
    const identityKey = JSON.stringify([owner.ownerId, teamId]);
    const known = new Set((await storage.entries<boolean>('team-model-account-membership', identityKey + ':'))
      .filter(([, shared]) => shared === true).map(([key]) => key));
    const detected = accounts.filter(account => account.kind === 'local' && account.available &&
      !account.id.startsWith('local:team-pool:') && account.models.length > 0 &&
      (account.expiresAt ?? Infinity) > Date.now()).map(account => ({
        connectionId: account.id,
        identity: createHash('sha256').update(JSON.stringify([account.id, account.account_key ?? account.id])).digest('hex'),
      })).filter(account => !known.has(identityKey + ':' + account.identity));
    if (!detected.length) return;
    const assertTeam = async () => {
      await assertOwner();
      if (getLocalSessionDeviceId() !== deviceId ||
          (await currentEnrollmentTeam(storage, deviceId, true))?.teamId !== teamId)
        throw Error('Team changed before sharing the connected model account');
    };
    for (let attempt = 0; attempt < 3; attempt++) {
      await assertTeam();
      const pool = await readTeamAccountPool(owner.token, teamId);
      if (!pool.canManage) return;
      const missing = detected.filter(account => !pool.accounts.some(ref =>
        ref.deviceId === deviceId && ref.connectionId === account.connectionId));
      try {
        await assertTeam();
        const shared = missing.length ? await readTeamAccountPool(owner.token, teamId, {
          expectedRevision: pool.revision,
          accounts: [...pool.accounts, ...missing.map(account => ({ deviceId, connectionId: account.connectionId }))],
        }) : pool;
        await assertTeam();
        if (!detected.every(account => shared.accounts.some(ref =>
          ref.deviceId === deviceId && ref.connectionId === account.connectionId)))
          throw Error('Connected model account sharing could not be verified');
        // Persist only after membership confirmation. Failed/offline enrollment
        // remains pending in the durable account registry for the next preparation.
        // Independent durable markers preserve concurrent app generations.
        for (const account of detected)
          await storage.put('team-model-account-membership', identityKey + ':' + account.identity, true);
        await assertOwner();
        return;
      } catch (error) {
        if ((error as { status?: number }).status !== 409 || attempt === 2) throw error;
      }
    }
  };
  const flight = work();
  automaticMembership.set(key, flight);
  try { await flight; } finally { if (automaticMembership.get(key) === flight) automaticMembership.delete(key); }
}

const policies = new Map<string, ReturnType<typeof createModelAccountPoolPolicyState>>();

// A confirmed membership can bridge a short control-plane outage for accounts
// whose provider credential is already on this computer.
const LOCAL_POOL_FRESH_MS = 5_000;
const LOCAL_POOL_OUTAGE_GRACE_MS = 60_000;
type ConfirmedPool = { snapshot: PoolSnapshot; confirmedAt: number };
const confirmedPools = new WeakMap<FileStorageManager, {
  scope: string;
  teamId: string;
  confirmed?: ConfirmedPool;
  pending?: Promise<ConfirmedPool>;
  retryAt?: number;
}>();

function transientPoolFailure(error: unknown): boolean {
  const status = (error as { status?: number } | null)?.status;
  return status !== undefined ? status >= 500 && status <= 599
    : error instanceof Error && (error.name === 'TimeoutError' ||
      error.message === 'fetch failed' || /^Managed-device Realtime request timed out after \d+ms$/.test(error.message));
}


export async function createTeamPoolConnection(deps: {
  storage: FileStorageManager;
  owner: Owner;
  assertOwner(): Promise<void>;
  readOwnerToken?(): Promise<string>;
  local: LocalAccounts;
  acquireNativeVoice(connectionId: string): Promise<NativeVoiceAccount>;
  connectionId?: string;
}): Promise<LocalModelConnection | undefined> {
  const { storage, owner, assertOwner } = deps;
  const deviceId = getLocalSessionDeviceId();
  const cacheScope = JSON.stringify([owner.ownerId, owner.sessionId, deviceId]);
  const previous = confirmedPools.get(storage);
  let directoryUnavailable = false;
  let enrollment: Awaited<ReturnType<typeof currentEnrollmentTeam>>;
  try {
    enrollment = await currentEnrollmentTeam(storage, deviceId);
  } catch (error) {
    if (!transientPoolFailure(error)) {
      confirmedPools.delete(storage);
      throw error;
    }
    if (!previous?.confirmed || previous.scope !== cacheScope || deps.connectionId !== teamPoolId(previous.teamId) ||
        Date.now() - previous.confirmed.confirmedAt >= LOCAL_POOL_OUTAGE_GRACE_MS) throw error;
    await assertOwner();
    directoryUnavailable = true;
    enrollment = { teamId: previous.teamId, computers: [] };
  }
  if (!enrollment) {
    confirmedPools.delete(storage);
    return;
  }
  const { teamId, computers } = enrollment;
  const id = teamPoolId(teamId);
  const cache = previous?.scope === cacheScope && previous.teamId === teamId ? previous : { scope: cacheScope, teamId };
  if (deps.connectionId && deps.connectionId !== id) {
    if (cache !== previous) confirmedPools.delete(storage);
    return;
  }
  confirmedPools.set(storage, cache);

  const readPool = async (allowCachedLocal = false) => {
    await assertOwner();
    if (deviceId !== getLocalSessionDeviceId()) throw Error('Model Account Pool enrollment changed');
    const localOnly = (confirmed: ConfirmedPool) => ({
      ...confirmed.snapshot, accounts: confirmed.snapshot.accounts.filter(ref => ref.deviceId === deviceId),
    });
    const cachedLocal = async () => {
      try {
        if ((await currentEnrollmentTeam(storage, deviceId))?.teamId !== teamId) {
          cache.confirmed = undefined;
          return;
        }
      } catch (error) {
        if (!transientPoolFailure(error)) {
          cache.confirmed = undefined;
          throw error;
        }
      }
      await assertOwner();
      if (confirmedPools.get(storage) !== cache || getLocalSessionDeviceId() !== deviceId) return;
      if (cache.confirmed && Date.now() - cache.confirmed.confirmedAt < LOCAL_POOL_OUTAGE_GRACE_MS)
        return localOnly(cache.confirmed);
    };
    if (allowCachedLocal && cache.confirmed) {
      if (directoryUnavailable || (cache.retryAt ?? 0) > Date.now()) {
        const cached = await cachedLocal();
        if (cached) return cached;
      } else if (Date.now() - cache.confirmed.confirmedAt < LOCAL_POOL_FRESH_MS) {
        return cache.confirmed.snapshot;
      }
    }
    const pending = cache.pending ??= (async () => {
      if ((await currentEnrollmentTeam(storage, deviceId, 'required'))?.teamId !== teamId)
        throw Error('Model Account Pool enrollment changed');
      const snapshot = await readTeamAccountPool(deps.readOwnerToken ? await deps.readOwnerToken() : owner.token, teamId);
      await assertOwner();
      cache.retryAt = undefined;
      return cache.confirmed = { snapshot, confirmedAt: Date.now() };
    })();
    try {
      return (await pending).snapshot;
    } catch (error) {
      if (transientPoolFailure(error)) {
        cache.retryAt = Date.now() + LOCAL_POOL_FRESH_MS;
        if (allowCachedLocal && cache.confirmed) {
          const cached = await cachedLocal();
          if (cached) return cached;
        }
      } else {
        cache.confirmed = undefined;
        cache.retryAt = undefined;
      }
      throw error;
    } finally {
      if (cache.pending === pending) cache.pending = undefined;
    }
  };
  const snapshot = await readPool(true);
  const refKey = (ref: AccountRef) => JSON.stringify([ref.deviceId, ref.connectionId]);
  const channel = (target: string) => {
    const peer = computers.find(computer => computer.deviceId === target);
    if (!peer) throw Error('Team computer is unavailable');
    const identity_fingerprint = createHash('sha256').update(createPublicKey(peer.publicKey).export({ type: 'spki', format: 'der' })).digest('hex');
    return privateAccountDeviceChannel(storage, { device_id: target, identity_fingerprint }, undefined, async () => {
      const current = await currentEnrollmentTeam(storage, deviceId, true);
      return current?.teamId === teamId ? current : null;
    });
  };

  const members = await Promise.all([...new Set(snapshot.accounts.map(ref => ref.deviceId))].map(async target => {
    const refs = snapshot.accounts.filter(ref => ref.deviceId === target);
    const ids = new Set(refs.map(ref => ref.connectionId));
    if (target === deviceId) {
      const accounts = await deps.local([...ids]);
      return accounts.filter(account => ids.has(account.id)).map(account => ({
        key: refKey({ deviceId: target, connectionId: account.id }), models: account.models, available: account.available,
        expiresAt: account.expiresAt, revision: account.accountRevision ?? account.id, run: account.dispatch,
        nativeVoice: nativeVoiceAccountAvailable(account),
      }));
    }
    try {
      const reply = await requestRemoteModel(channel(target), 'catalog', { team_id: teamId }, AbortSignal.timeout(8000));
      if (!reply.ok) { await reply.body?.cancel(); return []; }
      const reader = reply.body?.getReader();
      if (!reader) return [];
      const chunks: Uint8Array[] = [];
      let bytes = 0;
      try {
        for (;;) {
          const next = await reader.read();
          if (next.done) break;
          bytes += next.value.length;
          if (bytes > 262144) throw Error('Team model catalog is too large');
          chunks.push(next.value);
        }
      } finally {
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
      }
      const catalog = JSON.parse(Buffer.concat(chunks).toString('utf8')) as RuntimeApi.ModelEndpointCatalog;
      if (catalog.object !== 'list' || !Array.isArray(catalog.accounts) || catalog.accounts.length > 128) return [];
      return (catalog.accounts ?? []).filter(account => ids.has(account.id)).map(account => ({
        key: refKey({ deviceId: target, connectionId: account.id }), models: account.models, available: account.available, expiresAt: undefined,
        revision: account.id, nativeVoice: false, async run(request: RuntimeApi.ModelResponseRequest, signal: AbortSignal) {
          const response = await requestRemoteModel(channel(target), 'responses', {
            ...request, connection_id: account.id, team_id: teamId,
          }, signal);
          return { response, release: async () => { await response.body?.cancel().catch(() => undefined); } };
        },
      }));
    } catch {
      return [];
    }
  }));
  const accounts = new Map(members.flat().map(account => [account.key, account]));
  const catalog = new Map<string, RuntimeApi.ModelEndpointCatalog['data'][number]>();
  const conflicts = new Set<string>();
  for (const account of accounts.values()) {
    if (!account.available || (account.expiresAt ?? Infinity) <= Date.now()) continue;
    for (const model of account.models) {
      const previous = catalog.get(model.id);
      if (previous && previous.provider !== model.provider) conflicts.add(model.id);
      catalog.set(model.id, model);
    }
  }
  for (const id of conflicts) catalog.delete(id);
  const models = [...catalog.values()];
  const scope = JSON.stringify([owner.ownerId, owner.sessionId, id]);
  const policy = policies.get(scope) ?? createModelAccountPoolPolicyState();
  if (!policies.has(scope) && policies.size >= 128) policies.delete(policies.keys().next().value!);
  policies.set(scope, policy);
  return {
    id, name: 'Model Account Pool', kind: 'local', available: models.length > 0 && models.length <= 512,
    models: models.length <= 512 ? models : [],
    native_voice: snapshot.accounts.some(ref => accounts.get(refKey(ref))?.nativeVoice),
    async acquireNativeVoice() {
      // Saved membership order is addition order. Remote text transport does not
      // grant native voice access to another computer's account.
      const pool = await readPool();
      const localRefs = pool.accounts.filter(ref => ref.deviceId === deviceId);
      const current = await deps.local(localRefs.map(ref => ref.connectionId));
      const selected = localRefs.find(ref => current.some(account =>
        account.id === ref.connectionId && nativeVoiceAccountAvailable(account)));
      if (!selected) throw Error('Model Account Pool has no available native voice account');
      const voice = await deps.acquireNativeVoice(selected.connectionId);
      const assertCurrent = async () => {
        if (!(await readPool()).accounts.some(ref => refKey(ref) === refKey(selected)))
          throw Error('Model Account Pool voice membership changed');
        await voice.assertCurrent();
      };
      await assertCurrent();
      return { ...voice,
        namespace: createHash('sha256').update(JSON.stringify([id, refKey(selected), voice.namespace])).digest('hex'),
        assertCurrent,
        headers: async () => { await assertCurrent(); return voice.headers(); },
      };
    },
    async dispatch(request, signal) {
      if (models.length > 512 || !catalog.has(request.model)) throw Error('Model Account Pool model unavailable');
      const cancellation = new AbortController();
      const combined = AbortSignal.any([signal, cancellation.signal]);
      const router = createModelAccountPool({
        ownerId: owner.ownerId, poolId: id, signal: combined, assertOwner, policyState: policy,
        readAccounts: async () => (await readPool(true)).accounts.flatMap(ref => {
          const account = accounts.get(refKey(ref));
          return account ? [{ ownerId: owner.ownerId, id: account.key, revision: account.revision,
            available: account.available, expiresAt: account.expiresAt, models: account.models.map(model => model.id) }] : [];
        }),
        transport: account => ({ close() {}, async dispatch(body) {
          const local = snapshot.accounts.some(ref => ref.deviceId === deviceId && refKey(ref) === account.id);
          const ref = (await readPool(local)).accounts.find(value => refKey(value) === account.id);
          if (!ref) throw Error('Model Account Pool membership changed');
          const payload = JSON.parse(body.toString('utf8')) as RuntimeApi.ModelResponseRequest;
          let validating = false;
          const timer = setInterval(() => {
            if (validating) return;
            validating = true;
            void readPool(local).then(pool => {
              if (!pool.accounts.some(value => refKey(value) === account.id)) cancellation.abort();
            }, () => cancellation.abort()).finally(() => { validating = false; });
          }, 5000);
          try {
            const localAccount = ref.deviceId === deviceId ? (await deps.local([ref.connectionId]))
              .find(value => value.id === ref.connectionId && value.available && (value.accountRevision ?? value.id) === account.revision) : undefined;
            if (ref.deviceId === deviceId && !localAccount) throw Error('Model account changed');
            const result = await (localAccount?.dispatch ?? accounts.get(account.id)!.run)(payload, combined);
            return { response: result.response, release: async () => { clearInterval(timer); await result.release(); } };
          } catch (error) {
            clearInterval(timer);
            throw error;
          }
        } }),
      });
      try {
        const result = await router.dispatch(Buffer.from(JSON.stringify(request)), combined);
        return { response: result.response, release: async () => {
          cancellation.abort();
          await result.release();
        } };
      } catch (error) {
        cancellation.abort();
        throw error;
      }
    },
  };
}
