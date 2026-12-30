import { logPoolRequest } from './pool-request-log';
import { teamPoolId } from './team-pool-id';
import { providerCatalogFolder } from './provider-catalog-folder';
import { unavailableModelAccount } from './model-account-unavailable';
import { createHash, createPublicKey } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { createModelAccountPool, createModelAccountPoolPolicyState } from '@aglit-ai/runtime-api/node/providers/model-account-pool';
import type { ModelConnectionState } from '@aglit-ai/runtime-api/node/providers/model-connection-store';
import { readModelCatalog, nativeVoiceAccountAvailable, type LocalModelConnection, type ModelAccessCredential, type NativeVoiceAccount } from '@aglit-ai/runtime-api/node/providers/model-connection-service';
import type { RuntimeApi } from '@aglit-ai/types';
import { poolMemberProtocol, requestProtocol } from '@aglit-ai/runtime-api/provider/provider-sharing';
import type { FileStorageManager } from '../core/file-storage-manager';
import { currentEnrollmentTeam } from '../remote/team-enrollment-trust';
import { approvedEnrollmentTeam } from '../remote/team-enrollment-state';
import { getPublicApiBaseUrl } from '../../config/remote-config';
import { createBearerAuthHeaders } from '../../utils/public-api-client';
import { privateAccountDeviceChannel } from '../remote/private-account-device-channel';
import { requestPrivateDevice, requestRemoteModel } from './remote-model-connection-client';
import { localGrantedCredential, localTeamGrantAccounts, readProviderProjectionPolicy, setProviderProjectionPolicy, syncProviderGrants } from './provider-account-grants';

type RouteNote = (reason: string, member?: string) => void;
type AccountRef = { deviceId: string; connectionId: string };
type PoolSnapshot = { revision: number; canManage: boolean; accounts: AccountRef[] };
type Owner = { ownerId: string; token: string; sessionId: string; email: string };
type LocalAccounts = (ids?: readonly string[]) => Promise<LocalModelConnection[]>;
type CredentialDispatch = (request: RuntimeApi.ModelResponseRequest, signal: AbortSignal,
  readBinding: () => Promise<ModelAccessCredential>) => ReturnType<LocalModelConnection['dispatch']>;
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

export { teamPoolId };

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
    if (!account.available || account.shareable === false || (account.expiresAt ?? Infinity) <= Date.now() || !account.models.length) continue;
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


// Qualified login IDs are provider-scoped. A bare local default (e.g.
// local:codex) has no cross-device identity and must remain device-specific.
function loginIdentity(connectionId: string, route: string) {
  return /^local:[a-z0-9-]+:[a-f0-9]{24,64}$/.test(connectionId) ? connectionId : route;
}

const policies = new Map<string, ReturnType<typeof createModelAccountPoolPolicyState>>();
// Each router prunes missing members on read. A Responses-only snapshot must
// never evict Claude login cooldowns or vice versa.
function poolPolicy(owner: Owner, id: string, protocol: ReturnType<typeof requestProtocol>) {
  const scope = JSON.stringify([owner.ownerId, owner.sessionId, id, protocol]);
  const policy = policies.get(scope) ?? createModelAccountPoolPolicyState();
  if (!policies.has(scope) && policies.size >= 128) policies.delete(policies.keys().next().value!);
  policies.set(scope, policy);
  return policy;
}

async function projectedTeamPool(storage: FileStorageManager, owner: Owner, deviceId: string, connectionId: string | undefined,
  requestedModel: string, assertOwner: () => Promise<void>, dispatchCredential: CredentialDispatch,
  local: LocalAccounts, note?: RouteNote): Promise<LocalModelConnection | undefined> {
  const approved = await approvedEnrollmentTeam(storage);
  if (approved && !approved.computers.some(computer => computer.deviceId === deviceId)) { note?.('projection-device-not-enrolled'); return; }
  const projectionPolicy = await readProviderProjectionPolicy(storage, owner);
  const teamId = projectionPolicy?.teamId;
  if (!teamId || (approved && approved.teamId !== teamId)) { note?.('projection-policy-missing-or-mismatched'); return; }
  const id = teamPoolId(teamId);
  if (connectionId && connectionId !== id) { note?.('projection-pool-id-mismatch'); return; }
  const folder = providerCatalogFolder(storage, owner.ownerId, owner.sessionId, teamId);
  const sources = await folder.peers();
  if (!sources.length) note?.('projection-no-peers');
  const copied = (await Promise.all(sources.map(async peer => {
    try {
      return (await localTeamGrantAccounts(storage, owner, peer, teamId, reason => note?.(reason, peer.device_id)))
        .map(account => ({ ...account, peer, key: JSON.stringify([peer.device_id, account.id]) }));
    } catch { await assertOwner(); note?.('grant-read-failed', peer.device_id); return []; }
  }))).flat();
  // The projection policy is the same accepted membership used for copied grants.
  // Include this computer's members without requiring any live peer catalog read.
  const localIds = approved?.teamId === teamId ? projectionPolicy!.accounts
    .filter(ref => ref.deviceId === deviceId).map(ref => ref.connectionId) : [];
  const own = localIds.length ? await local(localIds) : [];
  // Claude Code logins stay on their hosts. A partial credential projection
  // cannot advertise the Claude harness or discover the other login hosts.
  // Resolve Claude through the full, protocol-aware membership below.
  const accounts = [
    ...own.filter(account => localIds.includes(account.id) && poolMemberProtocol(account.id) === 'responses').flatMap(account => {
      if (!account.available || account.shareable === false) { note?.('pool-member-unavailable', deviceId + '/' + account.id); return []; }
      if ((account.expiresAt ?? Infinity) <= Date.now()) { note?.('pool-member-expired', deviceId + '/' + account.id); return []; }
      return [{ id: account.id, key: JSON.stringify([deviceId, account.id]), models: account.models,
        expiresAt: account.expiresAt, revision: account.accountRevision ?? account.id,
        run: async (payload: RuntimeApi.ModelResponseRequest, signal: AbortSignal) => {
          await assertOwner();
          const current = await readProviderProjectionPolicy(storage, owner);
          const enrollment = await approvedEnrollmentTeam(storage);
          if (getLocalSessionDeviceId() !== deviceId || enrollment?.requestId !== approved?.requestId ||
              current?.teamId !== teamId || !current.accounts.some(ref => ref.deviceId === deviceId && ref.connectionId === account.id))
            throw Error('Model Account Pool membership changed');
          const live = await teamPoolHost(storage, owner.token, teamId);
          if (!live.pool.accounts.some(ref => ref.deviceId === deviceId && ref.connectionId === account.id))
            throw Error('Model Account Pool membership changed');
          return account.dispatch(payload, signal);
        } }];
    }),
    ...copied.map(account => ({ ...account, run: (payload: RuntimeApi.ModelResponseRequest, signal: AbortSignal) =>
      dispatchCredential(payload, signal, () => localGrantedCredential(storage, owner, account.peer,
        account.id, payload.model, assertOwner, teamId)) })),
  ];
  const catalog = new Map<string, RuntimeApi.ModelEndpointCatalog['data'][number]>();
  const conflicts = new Set<string>();
  for (const account of accounts) for (const model of account.models) {
    const previous = catalog.get(model.id);
    if (previous && previous.provider !== model.provider) conflicts.add(model.id);
    catalog.set(model.id, model);
  }
  for (const conflict of conflicts) catalog.delete(conflict);
  if ((!requestedModel || catalog.get(requestedModel)?.provider === 'claude') &&
      projectionPolicy?.accounts.some(ref => poolMemberProtocol(ref.connectionId) === 'anthropic-messages')) return;
  if (!catalog.size || catalog.size > 512 || accounts.length > 128 || (requestedModel && !catalog.has(requestedModel))) {
    note?.(catalog.size > 512 || accounts.length > 128 ? 'projection-catalog-limit' : conflicts.has(requestedModel)
      ? 'projection-model-provider-conflict' : catalog.size ? 'projection-model-missing' : 'projection-catalog-empty');
    return;
  }
  await assertOwner();
  const byKey = new Map(accounts.map(account => [account.key, account]));

  return {
    id, name: 'Model Account Pool', kind: 'local', available: true, models: [...catalog.values()],
    async dispatch(request, signal) {
      if (requestProtocol(request) !== 'responses' || !catalog.has(request.model) || deviceId !== getLocalSessionDeviceId()) throw Error('Model Account Pool model unavailable');
      const router = createModelAccountPool({
        onRequest: logPoolRequest,
        ownerId: owner.ownerId, poolId: id, signal, assertOwner, policyState: poolPolicy(owner, id, 'responses'), balanceResponses: true,
        readAccounts: async () => accounts.map(account => ({ ownerId: owner.ownerId, id: account.key,
          accountIdentity: loginIdentity(account.id, account.key),
          revision: account.revision, available: true, expiresAt: account.expiresAt, models: account.models.map(model => model.id) })),
        transport: account => ({ close() {}, async dispatch(body) {
          const source = byKey.get(account.id)!;
          const payload = JSON.parse(body.toString('utf8')) as RuntimeApi.ModelResponseRequest;
          return source.run(payload, signal);
        } }),
      });
      return router.dispatch(Buffer.from(JSON.stringify(request)), signal);
    },
  };
}

// A confirmed membership can bridge a short control-plane outage for accounts
// whose provider credential is already on this computer.
const LOCAL_POOL_FRESH_MS = 5_000;
const LOCAL_POOL_OUTAGE_GRACE_MS = 60_000;
const TEAM_LEASE_REFRESH_MS = 120_000;
// A cold private channel can spend 15s on bootstrap before the host checks
// its roster (10s). Bound the background exchange separately from the
// foreground wait in demandProviderSync. This never extends a grant.
const TEAM_SYNC_TIMEOUT_MS = 30_000;
const SCOPED_POOL_RETRY_DELAYS_MS = [1_000, LOCAL_POOL_FRESH_MS];
const routeIncidents = new Map<string, true>();
const renewalWarnings = new Map<string, number>();
type ConfirmedPool = { snapshot: PoolSnapshot; confirmedAt: number };
const confirmedPools = new WeakMap<FileStorageManager, {
  scope: string;
  teamId: string;
  confirmed?: ConfirmedPool;
  pending?: Promise<ConfirmedPool>;
  retry?: { at: number; error: unknown };
  leaseRefresh?: Map<string, { at: number; revision: number }>;
}>();

export function transientPoolFailure(error: unknown): boolean {
  const status = (error as { status?: number } | null)?.status;
  return status !== undefined ? status >= 500 && status <= 599
    : error instanceof Error && (error.name === 'TimeoutError' ||
      error.message === 'fetch failed' || /^Managed-device Realtime request timed out after \d+ms$/.test(error.message));
}


type TeamPoolConnectionDependencies = {
  storage: FileStorageManager;
  owner: Owner;
  assertOwner(): Promise<void>;
  readOwnerToken?(): Promise<string>;
  syncCatalogs?: boolean;
  local: LocalAccounts;
  acquireNativeVoice(connectionId: string): Promise<NativeVoiceAccount>;
  connectionId?: string;
  requestedModel?: string;
  dispatchCredential?: CredentialDispatch;
};

export async function createTeamPoolConnection(deps: TeamPoolConnectionDependencies): Promise<LocalModelConnection | undefined> {
  if (deps.syncCatalogs || deps.requestedModel === undefined || !/^local:team-pool:[a-f0-9]{32}$/.test(deps.connectionId ?? '')) {
    return resolveTeamPoolConnection(deps);
  }
  const reasons = new Set<string>();
  const members = new Map<string, Set<string>>();
  const incident = JSON.stringify([deps.owner.ownerId, deps.owner.sessionId, deps.connectionId, deps.requestedModel]);
  const note: RouteNote = (reason, member) => {
    reasons.add(reason);
    if (member) { const entries = members.get(member) ?? new Set<string>(); entries.add(reason); members.set(member, entries); }
  };
  const report = () => {
    if (routeIncidents.has(incident)) return;
    if (routeIncidents.size >= 128) routeIncidents.delete(routeIncidents.keys().next().value!);
    routeIncidents.set(incident, true);
    console.error('[TeamModelAccountPool] Scoped route unavailable before inference', {
      connectionId: deps.connectionId, reasons: [...reasons].sort(),
      members: [...members].map(([member, entries]) => ({ member, reasons: [...entries].sort() })),
    });
  };
  for (let attempt = 0; ; attempt++) {
    reasons.clear();
    members.clear();
    const delay = SCOPED_POOL_RETRY_DELAYS_MS[attempt];
    try {
      const connection = await resolveTeamPoolConnection(deps, note);
      if (connection?.available && (deps.requestedModel === '' || connection.models.some(model => model.id === deps.requestedModel))) {
        routeIncidents.delete(incident);
        return connection;
      }
      note(!connection ? 'pool-candidate-missing' : !connection.available ? 'pool-catalog-unavailable' : 'pool-model-missing');
      const recovering = connection && !reasons.has('pool-model-provider-conflict') && [
        'local-pool-account-missing', 'member-catalog-missing', 'member-catalog-or-peer-read-failed',
        'pool-member-unavailable', 'pool-member-expired', 'pool-membership-local-only-fallback',
      ].some(reason => reasons.has(reason));
      if (delay === undefined || !recovering) {
        report();
        return connection;
      }
    } catch (error) {
      const status = (error as { status?: number } | null)?.status;
      const transient = transientPoolFailure(error);
      note(Number.isInteger(status) && status! >= 400 && status! <= 599 ? `pool-resolution-http-${status}` :
        transient ? 'pool-resolution-timeout-or-transport' : 'pool-resolution-failed');
      if (delay === undefined || !transient) {
        report();
        if (transient && error instanceof Error) Object.assign(error, { code: 'model_account_wait' });
        throw error;
      }
    }
    await wait(delay);
    await deps.assertOwner();
  }
}

async function resolveTeamPoolConnection(deps: TeamPoolConnectionDependencies, note?: RouteNote): Promise<LocalModelConnection | undefined> {
  const { storage, owner, assertOwner } = deps;
  const deviceId = getLocalSessionDeviceId();
  if (!deps.syncCatalogs && deps.requestedModel !== undefined && deps.dispatchCredential) {
    try {
      const projection = await projectedTeamPool(storage, owner, deviceId, deps.connectionId, deps.requestedModel, assertOwner, deps.dispatchCredential, deps.local, note);
      if (projection) return projection;
    } catch { await assertOwner(); note?.('projection-read-failed'); }
  }
  const cacheScope = JSON.stringify([owner.ownerId, owner.sessionId, deviceId]);
  const previous = confirmedPools.get(storage);
  let directoryUnavailable = false;
  let enrollment: Awaited<ReturnType<typeof currentEnrollmentTeam>>;
  try {
    enrollment = await currentEnrollmentTeam(storage, deviceId);
  } catch (error) {
    note?.('enrollment-directory-read-failed');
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
    note?.('pool-device-not-enrolled');
    confirmedPools.delete(storage);
    if (deps.syncCatalogs) { await assertOwner(); await setProviderProjectionPolicy(storage, owner, null); }
    return;
  }
  const { teamId, computers } = enrollment;
  const id = teamPoolId(teamId);
  const cache = previous?.scope === cacheScope && previous.teamId === teamId ? previous : { scope: cacheScope, teamId };
  if (deps.connectionId && deps.connectionId !== id) {
    note?.('pool-id-mismatch');
    if (cache !== previous) confirmedPools.delete(storage);
    return;
  }
  confirmedPools.set(storage, cache);

  const readPool = async (allowCachedLocal = false, allowFresh = allowCachedLocal) => {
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
    if (confirmedPools.get(storage) !== cache) throw Error('Model Account Pool enrollment changed');
    const retry = cache.retry && cache.retry.at > Date.now() ? cache.retry : undefined;
    if (directoryUnavailable || retry) {
      if (retry) note?.('pool-membership-retry-backoff');
      if (allowCachedLocal && cache.confirmed) {
        const cached = await cachedLocal();
        if (cached) { note?.('pool-membership-local-only-fallback'); return cached; }
      }
      if (retry) throw retry.error;
    } else if (allowFresh && cache.confirmed && Date.now() - cache.confirmed.confirmedAt < LOCAL_POOL_FRESH_MS) {
      return cache.confirmed.snapshot;
    }
    const pending = cache.pending ??= (async () => {
      // These reads use independent device and account authorization. Never
      // publish a pool before both finish, even if the account read wins.
      const [roster, pool] = await Promise.allSettled([
        currentEnrollmentTeam(storage, deviceId, 'required'),
        (async () => readTeamAccountPool(deps.readOwnerToken ? await deps.readOwnerToken() : owner.token, teamId))(),
      ]);
      if (roster.status === 'rejected') throw roster.reason;
      if (roster.value?.teamId !== teamId) throw Error('Model Account Pool enrollment changed');
      if (pool.status === 'rejected') throw pool.reason;
      const snapshot = pool.value;
      await assertOwner();
      if (confirmedPools.get(storage) !== cache || getLocalSessionDeviceId() !== deviceId)
        throw Error('Model Account Pool enrollment changed');
      cache.retry = undefined;
      return cache.confirmed = { snapshot, confirmedAt: Date.now() };
    })();
    try {
      return (await pending).snapshot;
    } catch (error) {
      note?.('pool-membership-read-failed');
      if (transientPoolFailure(error)) {
        cache.retry = { at: Date.now() + LOCAL_POOL_FRESH_MS, error };
        if (allowCachedLocal && cache.confirmed) {
          const cached = await cachedLocal();
          if (cached) { note?.('pool-membership-local-only-fallback'); return cached; }
        }
      } else {
        cache.confirmed = undefined;
        cache.retry = undefined;
        if (deps.syncCatalogs) { await assertOwner(); await setProviderProjectionPolicy(storage, owner, null); }
      }
      throw error;
    } finally {
      if (cache.pending === pending) cache.pending = undefined;
    }
  };
  let snapshot = await readPool(!deps.syncCatalogs);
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

  const catalogFolder = providerCatalogFolder(storage, owner.ownerId, owner.sessionId, teamId);
  if (deps.syncCatalogs) {
    if (snapshot.canManage) {
      try {
        const seenKey = JSON.stringify([owner.ownerId, teamId, deviceId]);
        const seen = new Set(await storage.get<string[]>('model-account-pool-discovery', seenKey) ?? []);
        const detected = (await deps.local()).filter(account => account.available &&
          (account.expiresAt ?? Infinity) > Date.now() && (account.credentialInfo || account.readCredential || account.readNativeVoice) &&
          account.shareable !== false && !seen.has(account.id));
        const newRefs = detected.filter(account => !snapshot.accounts.some(ref =>
          ref.deviceId === deviceId && ref.connectionId === account.id)).map(account => ({ deviceId, connectionId: account.id }));
        if (detected.length) {
          await assertOwner();
          if (newRefs.length) {
            snapshot = await readTeamAccountPool(await deps.readOwnerToken?.() ?? owner.token, teamId, {
              expectedRevision: snapshot.revision, accounts: [...snapshot.accounts, ...newRefs],
            });
            cache.confirmed = { snapshot, confirmedAt: Date.now() };
          }
          await assertOwner();
          for (const account of detected) seen.add(account.id);
          await storage.put('model-account-pool-discovery', seenKey, [...seen]);
        }
      } catch {
        // A concurrent pool edit or offline registry can be retried on the next catalog refresh.
        await assertOwner();
      }
    }
    await assertOwner();
    await setProviderProjectionPolicy(storage, owner, { teamId, accounts: snapshot.accounts.filter(ref =>
      computers.some(computer => computer.deviceId === ref.deviceId)) });
    const pooledDevices = new Set(snapshot.accounts.map(ref => ref.deviceId));
    const priorPeers = await catalogFolder.peers();
    const peers = new Map(priorPeers.filter(peer => computers.some(computer => computer.deviceId === peer.device_id))
      .map(peer => [peer.device_id, peer]));
    const refreshes = cache.leaseRefresh ??= new Map();
    for (const target of refreshes.keys()) if (!pooledDevices.has(target)) refreshes.delete(target);
    // Grants last 10 minutes and the periodic renewal runs about every 5. A swallowed
    // failure waited for the next tick, after the lease had expired, so every chat on
    // the pool failed with "Preferred model account is unavailable" until then.
    // Failing the refresh schedules the 30 second retry instead.
    let renewalFailed = false;
    for (const target of new Set([...pooledDevices, ...peers.keys()])) {
      if (target === deviceId) continue;
      try {
        const peer = channel(target);
        const endpoint = { ...peer.endpoint, id: 'remote:' + target, name: target };
        const last = refreshes.get(target);
        const reused = peers.get(target)?.identity_fingerprint === endpoint.identity_fingerprint &&
          last?.revision === snapshot.revision && Date.now() - last.at < TEAM_LEASE_REFRESH_MS;
        const projections = reused ? undefined : syncProviderGrants(storage, owner, endpoint, assertOwner, body =>
          requestPrivateDevice(peer, 'syncProviderAccountFolder', body, AbortSignal.timeout(TEAM_SYNC_TIMEOUT_MS)), teamId)
          .then(catalog => {
            if (!pooledDevices.has(target)) peers.delete(target);
            // An answered sync is fresh for this pool revision even when the peer
            // grants nothing. Re-syncing empty peers on every refresh fanned out
            // relay requests and roster reads; a revision change still resyncs.
            else if (catalog) refreshes.set(target, { at: Date.now(), revision: snapshot.revision });
          }).catch(error => {
            if (!pooledDevices.has(target)) return;
            renewalFailed = true;
            if (Date.now() - (renewalWarnings.get(target) ?? 0) < 10 * 60_000) return;
            renewalWarnings.set(target, Date.now());
            console.warn('[TeamModelAccountPool] Grant renewal failed for ' + target.slice(0, 8) + ': ' +
              (error instanceof Error ? error.message : 'unknown error'));
          });
        if (pooledDevices.has(target)) {
          peers.set(target, endpoint);
          const results = await Promise.allSettled([projections, (async () => {
            const reply = await requestRemoteModel(peer, 'catalog', { team_id: teamId }, AbortSignal.timeout(TEAM_SYNC_TIMEOUT_MS));
            if (!reply.ok) { await reply.body?.cancel(); return; }
            const catalog = await readModelCatalog(reply);
            await assertOwner();
            await catalogFolder.write(endpoint, catalog);
          })()]);
          if (results.some(result => result.status === 'rejected')) await assertOwner();
        } else {
          await projections;
        }
      } catch { await assertOwner(); }
    }
    await assertOwner();
    await catalogFolder.writePeers([...peers.values()]);
    if (renewalFailed) throw Error('Model Account Pool grant renewal failed');
    return undefined;
  }
  const members = await Promise.all([...new Set(snapshot.accounts.map(ref => ref.deviceId))].map(async target => {
    const refs = snapshot.accounts.filter(ref => ref.deviceId === target);
    const ids = new Set(refs.map(ref => ref.connectionId));
    if (target === deviceId) {
      const accounts = await deps.local([...ids]);
      if (!accounts.some(account => ids.has(account.id))) note?.('local-pool-account-missing', target);
      return accounts.filter(account => ids.has(account.id)).map(account => ({
        key: refKey({ deviceId: target, connectionId: account.id }), models: account.models, available: account.available && account.shareable !== false,
        protocol: poolMemberProtocol(account.id), expiresAt: account.expiresAt, revision: account.accountRevision ?? account.id, run: account.dispatch,
        nativeVoice: nativeVoiceAccountAvailable(account),
      }));
    }
    try {
      if (!computers.some(computer => computer.deviceId === target)) note?.('pool-member-device-not-in-directory', target);
      const { endpoint } = channel(target);
      const catalog = await catalogFolder.read({ ...endpoint, id: 'remote:' + target, name: target });
      if (!catalog) { note?.('member-catalog-missing', target); return []; }
      if (!catalog.accounts?.some(account => ids.has(account.id))) note?.('member-catalog-account-missing', target);
      return (catalog.accounts ?? []).filter(account => ids.has(account.id)).map(account => ({
        key: refKey({ deviceId: target, connectionId: account.id }), models: account.models, available: account.available, expiresAt: undefined,
        protocol: poolMemberProtocol(account.id), revision: account.id, nativeVoice: false, async run(request: RuntimeApi.ModelResponseRequest, signal: AbortSignal) {
          const response = await requestRemoteModel(channel(target), 'responses', {
            ...request, connection_id: account.id, team_id: teamId,
          }, signal);
          return { response, release: async () => { await response.body?.cancel().catch(() => undefined); } };
        },
      }));
    } catch {
      note?.('member-catalog-or-peer-read-failed', target);
      return [];
    }
  }));
  const accounts = new Map(members.flat().map(account => [account.key, account]));
  const catalog = new Map<string, RuntimeApi.ModelEndpointCatalog['data'][number]>();
  const conflicts = new Set<string>();
  for (const account of accounts.values()) {
    if (!account.available) { note?.('pool-member-unavailable', account.key); continue; }
    if ((account.expiresAt ?? Infinity) <= Date.now()) { note?.('pool-member-expired', account.key); continue; }
    if (deps.requestedModel && !account.models.some(model => model.id === deps.requestedModel))
      note?.('pool-member-model-missing', account.key);
    for (const model of account.models) {
      const previous = catalog.get(model.id);
      if (previous && previous.provider !== model.provider) conflicts.add(model.id);
      catalog.set(model.id, model);
    }
  }
  for (const id of conflicts) catalog.delete(id);
  if (!snapshot.accounts.length) note?.('pool-membership-empty');
  if (!accounts.size) note?.('pool-no-members-with-catalogs');
  if (deps.requestedModel && conflicts.has(deps.requestedModel)) note?.('pool-model-provider-conflict');
  const models = [...catalog.values()];
  // Models that Claude Code logins serve run through Claude Code on the requesting computer;
  // its Anthropic requests go only to those members (see dispatch).
  type PoolMember = { protocol: string; available: boolean; expiresAt?: number; models: readonly { id: string }[] };
  const claudeCodeModels: string[] = [...new Set(([...accounts.values()] as PoolMember[]).filter(account => account.protocol === 'anthropic-messages' &&
    account.available && (account.expiresAt ?? Infinity) > Date.now()).flatMap(account => account.models.map((model: { id: string }) => model.id)))]
    .filter(model => catalog.has(model));
  return {
    id, name: 'Model Account Pool', kind: 'local', available: models.length > 0 && models.length <= 512,
    models: models.length <= 512 ? models : [],
    claudeCodeModels,
    native_voice: snapshot.accounts.some(ref => accounts.get(refKey(ref))?.nativeVoice),
    async acquireNativeVoice() {
      // Saved membership order is addition order. Remote text transport does not
      // grant native voice access to another computer's account.
      // Inspect local capabilities while waiting for a fresh roster. Never
      // acquire a binding from the snapshot or use it if membership changed.
      const ids = snapshot.accounts.filter(ref => ref.deviceId === deviceId).map(ref => ref.connectionId);
      const [pool, candidates] = await Promise.all([
        readPool(), ids.length ? deps.local(ids) : Promise.resolve([]),
      ]);
      const localRefs = pool.accounts.filter(ref => ref.deviceId === deviceId);
      const current = localRefs.length === ids.length && localRefs.every((ref, i) => ref.connectionId === ids[i])
        ? candidates : await deps.local(localRefs.map(ref => ref.connectionId));
      const selected = localRefs.find(ref => current.some(account =>
        account.id === ref.connectionId && nativeVoiceAccountAvailable(account)));
      if (!selected) throw Error('Model Account Pool has no available native voice account');
      const voice = await deps.acquireNativeVoice(selected.connectionId);
      const assertMembership = async () => {
        if (!(await readPool()).accounts.some(ref => refKey(ref) === refKey(selected)))
          throw Error('Model Account Pool voice membership changed');
      };
      const validateVoice = async () => {
        await Promise.all([assertMembership(), voice.assertCurrent()]);
      };
      await validateVoice();
      return { ...voice,
        namespace: createHash('sha256').update(JSON.stringify([id, refKey(selected), voice.namespace])).digest('hex'),
        // Both member methods revalidate their own account. Do one fresh
        // membership read per operation, with no cached fallback for Voice.
        assertCurrent: validateVoice,
        headers: async () => { await assertMembership(); return voice.headers(); },
      };
    },
    async dispatch(request, signal) {
      if (models.length > 512 || !catalog.has(request.model)) throw Error('Model Account Pool model unavailable');
      // A member only receives requests in the protocol it serves: Anthropic envelopes go to
      // Claude Code logins, Responses requests to every other account.
      const protocol = requestProtocol(request);
      const cancellation = new AbortController();
      const combined = AbortSignal.any([signal, cancellation.signal]);
      const router = createModelAccountPool({
        onRequest: logPoolRequest,
        ownerId: owner.ownerId, poolId: id, signal: combined, assertOwner, policyState: poolPolicy(owner, id, protocol), balanceResponses: protocol === 'responses',
        readAccounts: async () => (await readPool(true)).accounts.flatMap(ref => {
          const account = accounts.get(refKey(ref));
          return account && (account as PoolMember).protocol === protocol ? [{ ownerId: owner.ownerId, id: account.key, revision: account.revision,
            accountIdentity: loginIdentity(ref.connectionId, account.key),
            available: account.available, expiresAt: account.expiresAt, models: account.models.map(model => model.id) }] : [];
        }),
        transport: account => ({ close() {}, async dispatch(body) {
          const local = snapshot.accounts.some(ref => ref.deviceId === deviceId && refKey(ref) === account.id);
          const ref = (await readPool(local, true)).accounts.find(value => refKey(value) === account.id);
          if (!ref) throw Error('Model Account Pool membership changed');
          const payload = JSON.parse(body.toString('utf8')) as RuntimeApi.ModelResponseRequest;
          // Pool membership is confirmed above, once per response, and the computer that
          // owns the account confirms it again before it runs. A response already in
          // flight finishes; re-reading the pool every 5 seconds while it streamed was
          // most of this computer's account-pool traffic.
          {
            const localAccount = ref.deviceId === deviceId ? (await deps.local([ref.connectionId]))
              .find(value => value.id === ref.connectionId && value.shareable !== false && (value.accountRevision ?? value.id) === account.revision) : undefined;
            if (ref.deviceId === deviceId && !localAccount) throw Error('Model account changed');
            if (localAccount && !localAccount.available) return unavailableModelAccount(localAccount.quota);
            return (localAccount?.dispatch ?? accounts.get(account.id)!.run)(payload, combined);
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
