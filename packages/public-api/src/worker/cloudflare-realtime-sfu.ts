import { requestRealtimeDirectory } from './realtime-directory';
import { createHash } from 'node:crypto';
import {
  closeRealtimeSessionState,
  readRealtimeSessionState,
  writeRealtimeSessionState,
  type RealtimeSessionStateEnv,
  type RealtimeDataChannelMutation,
} from './realtime-session-state';

const CLOUDFLARE_REALTIME_API_ORIGIN = 'https://rtc.live.cloudflare.com/v1';
const REALTIME_SESSION_KEY_PREFIX = 'remote-desktop-realtime-session:';
const REALTIME_SCOPE_KEY_PREFIX = 'remote-desktop-realtime-scope:';
const REALTIME_SCOPE_STATE_KEY_PREFIX = 'remote-desktop-realtime-scope-state:';
const REALTIME_SOURCE_SCOPE_KEY_PREFIX = 'remote-desktop-realtime-source-scope:';
const REALTIME_SOURCE_ACTIVE_KEY_PREFIX = 'remote-desktop-realtime-source-active:';
const REALTIME_SESSION_TTL_SECONDS = 86_400;
const DEFAULT_REALTIME_STREAM_ID = 'display-1';
const CLOUDFLARE_REALTIME_REQUEST_TIMEOUT_MS = 15_000;
const REALTIME_KV_METRIC_SAMPLE_RATE = 0.01;
const REALTIME_READ_CACHE_TTL_SECONDS = 15;
const REALTIME_SCOPE_READ_LIMIT = 32;
const REALTIME_MEMBERSHIP_TIME_CEILING = 9_999_999_999_999;
// Suppress repeated legacy-index scans only. Always read the current snapshot
// first, so a newly published session is visible without waiting for this TTL.
const EMPTY_SCOPE_LIST_TTL_MS = 5_000;
const EMPTY_SCOPE_LIST_MAX_ENTRIES = 512;
const emptyScopeLists = new WeakMap<object, Map<string, number>>();
const getEmptyScopeLists = (env: CloudflareRealtimeEnv): Map<string, number> => {
  let cache = emptyScopeLists.get(env.USER_SESSIONS);
  if (!cache) {
    cache = new Map();
    emptyScopeLists.set(env.USER_SESSIONS, cache);
  }
  return cache;
};
const sourceScans = new WeakMap<object, Map<string, Promise<CloudflareRealtimeSessionRecord[]>>>();
const getSourceScans = (env: CloudflareRealtimeEnv) => {
  let scans = sourceScans.get(env.USER_SESSIONS);
  if (!scans) {
    scans = new Map();
    sourceScans.set(env.USER_SESSIONS, scans);
  }
  return scans;
};

type RealtimeReadCache = {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
  delete(request: Request): Promise<boolean>;
};

const getRealtimeReadCache = (): RealtimeReadCache | null => {
  const cacheStorage = (
    globalThis as typeof globalThis & {
      caches?: { default?: RealtimeReadCache };
    }
  ).caches;
  return cacheStorage?.default ?? null;
};

const realtimeReadCacheRequest = (realtimeSessionId: string): Request => {
  const digest = createHash('sha256').update(realtimeSessionId).digest('hex');
  return new Request(`https://realtime-session.internal/${digest}`);
};

const readCachedRealtimeSession = async (
  realtimeSessionId: string
): Promise<CloudflareRealtimeSessionRecord | null> => {
  const cache = getRealtimeReadCache();
  if (!cache) return null;
  try {
    const response = await cache.match(realtimeReadCacheRequest(realtimeSessionId));
    if (!response) return null;
    const record = (await response.json()) as CloudflareRealtimeSessionRecord;
    if (record.realtimeSessionId === realtimeSessionId) return record;
    await cache.delete(realtimeReadCacheRequest(realtimeSessionId));
  } catch (error) {
    console.warn('[CloudflareRealtime] Read cache lookup failed:', error);
  }
  return null;
};

const cacheRealtimeSession = async (record: CloudflareRealtimeSessionRecord): Promise<void> => {
  const cache = getRealtimeReadCache();
  if (!cache) return;
  try {
    await cache.put(
      realtimeReadCacheRequest(record.realtimeSessionId),
      new Response(JSON.stringify(record), {
        headers: {
          'Cache-Control': `public, max-age=${REALTIME_READ_CACHE_TTL_SECONDS}`,
          'Content-Type': 'application/json',
        },
      })
    );
  } catch (error) {
    console.warn('[CloudflareRealtime] Read cache write failed:', error);
  }
};

const evictCachedRealtimeSession = async (realtimeSessionId: string): Promise<void> => {
  const cache = getRealtimeReadCache();
  if (!cache) return;
  try {
    await cache.delete(realtimeReadCacheRequest(realtimeSessionId));
  } catch (error) {
    console.warn('[CloudflareRealtime] Read cache eviction failed:', error);
  }
};

type RealtimeKvMetric = {
  caller: string;
  flow: CloudflareRealtimeParticipantRole | 'shared';
  keyPrefix: string;
  reads?: number;
  writes?: number;
  lists?: number;
  deletes?: number;
  cache?: 'hit' | 'miss' | 'not_applicable';
};

const logRealtimeKvMetric = (metric: RealtimeKvMetric): void => {
  if (Math.random() >= REALTIME_KV_METRIC_SAMPLE_RATE) return;
  console.info(
    '[CloudflareKVOperation]',
    JSON.stringify({
      namespace: 'USER_SESSIONS',
      sampleRate: REALTIME_KV_METRIC_SAMPLE_RATE,
      estimatedMultiplier: 1 / REALTIME_KV_METRIC_SAMPLE_RATE,
      ...metric,
    })
  );
};

export type CloudflareRealtimeParticipantRole = 'publisher' | 'viewer';

export type CloudflareRealtimeConfigEnv = {
  CLOUDFLARE_REALTIME_APP_ID?: string;
  CLOUDFLARE_REALTIME_API_TOKEN?: string;
};

export type CloudflareRealtimeEnv = CloudflareRealtimeConfigEnv &
  RealtimeSessionStateEnv & {
    USER_SESSIONS: {
      get(key: string, type: 'text'): Promise<string | null>;
      put(key: string, value: string, options?: any): Promise<void>;
      delete(key: string): Promise<void>;
      list(options?: { prefix?: string; limit?: number; cursor?: string }): Promise<{
        keys: Array<{ name: string }>;
        list_complete?: boolean;
        cursor?: string;
      }>;
    };
  };

export type CloudflareRealtimeSessionRecord = {
  realtimeSessionId: string;
  /** Monotonic authoritative revision, used only to order directory projections. */
  stateRevision?: number;
  participantId: string;
  participantRole: CloudflareRealtimeParticipantRole;
  participantSubject: string;
  participantEmail?: string;
  deviceId: string;
  chatSessionId: string;
  agentId: string;
  streamId?: string;
  sessionPurpose?: 'control';
  inputChannelMode?: 'per-viewer';
  createdAt: string;
  publisherLeaseRequired?: boolean;
  publisherLeaseExpiresAt?: string;
  tracks?: Array<Record<string, unknown>>;
  dataChannels?: Array<Record<string, unknown>>;
};

export type CloudflareRealtimeScope = Pick<
  CloudflareRealtimeSessionRecord,
  'deviceId' | 'streamId'
> &
  Partial<Pick<CloudflareRealtimeSessionRecord, 'agentId' | 'chatSessionId'>>;

export type CloudflareRealtimeSourceScope = Pick<
  CloudflareRealtimeSessionRecord,
  'deviceId' | 'streamId'
>;

export class CloudflareRealtimeConfigurationError extends Error {
  constructor() {
    super('Cloudflare Realtime SFU is not configured');
    this.name = 'CloudflareRealtimeConfigurationError';
  }
}

export class CloudflareRealtimeApiError extends Error {
  constructor(
    readonly providerStatus: number,
    readonly providerCode: string | null
  ) {
    super('Cloudflare Realtime SFU rejected the operation');
    this.name = 'CloudflareRealtimeApiError';
  }
}

const configuredValue = (value: string | undefined): string => value?.trim() ?? '';

export const getCloudflareRealtimeHealth = (env: CloudflareRealtimeConfigEnv) => {
  const appIdConfigured = Boolean(configuredValue(env.CLOUDFLARE_REALTIME_APP_ID));
  const apiTokenConfigured = Boolean(configuredValue(env.CLOUDFLARE_REALTIME_API_TOKEN));
  const configured = appIdConfigured && apiTokenConfigured;
  return {
    status: configured ? ('configured' as const) : ('unconfigured' as const),
    configured,
    appIdConfigured,
    apiTokenConfigured,
  };
};

export const buildCloudflareRealtimeParticipantId = (input: {
  deviceId: string;
  streamId?: string;
  participantRole: CloudflareRealtimeParticipantRole;
  participantSubject: string;
}): string => {
  const digest = createHash('sha256')
    .update(
      [
        input.deviceId,
        input.streamId || DEFAULT_REALTIME_STREAM_ID,
        input.participantRole,
        input.participantSubject,
      ].join('\u001f')
    )
    .digest('hex')
    .slice(0, 40);
  return `rd-${input.participantRole}-${digest}`;
};

const sessionKey = (realtimeSessionId: string): string =>
  `${REALTIME_SESSION_KEY_PREFIX}${realtimeSessionId}`;

const scopeMatches = (
  record: CloudflareRealtimeSessionRecord,
  scope: CloudflareRealtimeScope
): boolean =>
  record.deviceId === scope.deviceId &&
  (!scope.chatSessionId || record.chatSessionId === scope.chatSessionId) &&
  (!scope.agentId || record.agentId === scope.agentId) &&
  (record.streamId || DEFAULT_REALTIME_STREAM_ID) ===
    (scope.streamId || DEFAULT_REALTIME_STREAM_ID);

const sourceScopeMatches = (
  record: CloudflareRealtimeSessionRecord,
  scope: CloudflareRealtimeSourceScope
): boolean =>
  record.deviceId === scope.deviceId &&
  (record.streamId || DEFAULT_REALTIME_STREAM_ID) ===
    (scope.streamId || DEFAULT_REALTIME_STREAM_ID);

const hasValidPublisherLease = (record: CloudflareRealtimeSessionRecord): boolean =>
  record.publisherLeaseRequired !== true ||
  Date.parse(record.publisherLeaseExpiresAt ?? '') > Date.now();

const hasReadyLocalPublisherTrack = (record: CloudflareRealtimeSessionRecord): boolean =>
  record.participantRole === 'publisher' &&
  hasValidPublisherLease(record) &&
  (record.tracks ?? []).some(
    track =>
      track.location === 'local' &&
      typeof track.trackName === 'string' &&
      track.trackName.trim().length > 0 &&
      (track.kind === undefined || track.kind === 'video')
  );

const buildLegacyCloudflareRealtimeScopePrefix = (scope: CloudflareRealtimeScope): string => {
  const digest = createHash('sha256')
    .update([scope.deviceId, scope.streamId || DEFAULT_REALTIME_STREAM_ID].join('\u001f'))
    .digest('hex');
  return `${REALTIME_SCOPE_KEY_PREFIX}${digest}:`;
};

const buildCloudflareRealtimeScopeStateKey = (scope: CloudflareRealtimeScope): string => {
  const prefix = buildCloudflareRealtimeScopePrefix(scope);
  const digest = prefix.slice(REALTIME_SCOPE_KEY_PREFIX.length).replace(/:$/, '');
  return `${REALTIME_SCOPE_STATE_KEY_PREFIX}${digest}`;
};

const parseRealtimeScopeState = (raw: string | null): CloudflareRealtimeSessionRecord[] => {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as { records?: CloudflareRealtimeSessionRecord[] };
    return Array.isArray(parsed.records) ? parsed.records : [];
  } catch {
    return [];
  }
};

const writeRealtimeScopeState = async (
  env: CloudflareRealtimeEnv,
  scope: CloudflareRealtimeScope,
  records: CloudflareRealtimeSessionRecord[]
): Promise<void> => {
  const bounded = [...records]
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
    .slice(0, REALTIME_SCOPE_READ_LIMIT);
  await env.USER_SESSIONS.put(
    buildCloudflareRealtimeScopeStateKey(scope),
    JSON.stringify({ records: bounded }),
    { expirationTtl: REALTIME_SESSION_TTL_SECONDS }
  );
  getEmptyScopeLists(env).delete(buildCloudflareRealtimeScopeStateKey(scope));
};

const upsertRealtimeScopeState = async (
  env: CloudflareRealtimeEnv,
  record: CloudflareRealtimeSessionRecord
): Promise<void> => {
  const key = buildCloudflareRealtimeScopeStateKey(record);
  const existing = parseRealtimeScopeState(await env.USER_SESSIONS.get(key, 'text'));
  const records = existing.filter(
    candidate => candidate.realtimeSessionId !== record.realtimeSessionId
  );
  records.push(record);
  await writeRealtimeScopeState(env, record, records);
};

const removeRealtimeScopeState = async (
  env: CloudflareRealtimeEnv,
  record: CloudflareRealtimeSessionRecord
): Promise<void> => {
  const key = buildCloudflareRealtimeScopeStateKey(record);
  const existing = parseRealtimeScopeState(await env.USER_SESSIONS.get(key, 'text'));
  await writeRealtimeScopeState(
    env,
    record,
    existing.filter(candidate => candidate.realtimeSessionId !== record.realtimeSessionId)
  );
};

export const buildCloudflareRealtimeScopePrefix = (scope: CloudflareRealtimeScope): string => {
  if (!scope.chatSessionId || !scope.agentId) {
    return buildLegacyCloudflareRealtimeScopePrefix(scope);
  }
  const digest = createHash('sha256')
    .update(
      [
        scope.deviceId,
        scope.chatSessionId,
        scope.agentId,
        scope.streamId || DEFAULT_REALTIME_STREAM_ID,
      ].join('\u001f')
    )
    .digest('hex');
  return `${REALTIME_SCOPE_KEY_PREFIX}${digest}:`;
};

export const buildCloudflareRealtimeSourceScopePrefix = (
  scope: CloudflareRealtimeSourceScope
): string => {
  const digest = createHash('sha256')
    .update([scope.deviceId, scope.streamId || DEFAULT_REALTIME_STREAM_ID].join('\u001f'))
    .digest('hex');
  return `${REALTIME_SOURCE_SCOPE_KEY_PREFIX}${digest}:`;
};

const buildCloudflareRealtimeSourceActiveKey = (scope: CloudflareRealtimeSourceScope): string => {
  const digest = createHash('sha256')
    .update([scope.deviceId, scope.streamId || DEFAULT_REALTIME_STREAM_ID].join('\u001f'))
    .digest('hex');
  return `${REALTIME_SOURCE_ACTIVE_KEY_PREFIX}${digest}`;
};

const scopeMembershipKey = (
  scope: CloudflareRealtimeScope & { createdAt?: string },
  realtimeSessionId: string
): string => {
  const createdAt = Date.parse(scope.createdAt ?? '');
  const invertedCreatedAt = String(
    REALTIME_MEMBERSHIP_TIME_CEILING - (Number.isFinite(createdAt) ? createdAt : Date.now())
  ).padStart(13, '0');
  return `${buildCloudflareRealtimeScopePrefix(scope)}!${invertedCreatedAt}:${realtimeSessionId}`;
};

const realtimeSessionIdFromMembershipKey = (key: string, prefix: string): string => {
  const membership = key.slice(prefix.length);
  if (!membership.startsWith('!')) return membership;
  const separator = membership.indexOf(':');
  return separator >= 0 ? membership.slice(separator + 1) : '';
};

const selectRecentMembershipKeys = (
  keys: Array<{ name: string }>,
  prefix: string
): Array<{ name: string }> => {
  const sorted = [...keys].sort((left, right) => left.name.localeCompare(right.name));
  const current = sorted.filter(key => key.name.slice(prefix.length).startsWith('!'));
  return (current.length > 0 ? current : sorted).slice(0, REALTIME_SCOPE_READ_LIMIT);
};

const sourceScopeMembershipKey = (
  scope: CloudflareRealtimeSourceScope,
  realtimeSessionId: string
): string => `${buildCloudflareRealtimeSourceScopePrefix(scope)}${realtimeSessionId}`;

type RealtimeSessionWriteOptions = {
  dataChannelMutation?: RealtimeDataChannelMutation;
  waitUntil?: (work: Promise<void>) => void;
};

const completeRealtimeSessionMirrors = async (
  env: CloudflareRealtimeEnv,
  record: CloudflareRealtimeSessionRecord,
  mirrors: Promise<unknown>,
  options: RealtimeSessionWriteOptions
): Promise<void> => {
  if (record.participantRole === 'viewer' && env.REALTIME_SESSION_STATE && options.waitUntil) {
    // Viewer authorization and channel negotiation read the committed Durable Object record.
    // Legacy discovery indexes can finish under the request lifetime without delaying SDP.
    options.waitUntil(
      mirrors
        .then(() => undefined)
        .catch(error => {
          console.warn('[CloudflareRealtime] Viewer legacy index synchronization failed', {
            message: error instanceof Error ? error.message : String(error),
          });
        })
    );
    return;
  }
  await mirrors;
};

export const storeCloudflareRealtimeSession = async (
  env: CloudflareRealtimeEnv,
  record: CloudflareRealtimeSessionRecord,
  options: RealtimeSessionWriteOptions = {}
): Promise<void> => {
  // Complete the globally consistent write before exposing this session to another caller.
  record = await writeRealtimeSessionState(env, record, options.dataChannelMutation);
  if (env.REALTIME_SESSION_STATE) {
    await completeRealtimeSessionMirrors(env, record, requestRealtimeDirectory(env, {
      deviceId: record.deviceId, streamId: record.streamId,
    }, {action:'upsert',records:[record]}), options);
    return;
  }
  const serialized = JSON.stringify(record);
  // Consistent session reads use the Durable Object. Keep only discovery mirrors
  // current; legacy/unbound environments still require the per-session KV copy.
  const writes = env.REALTIME_SESSION_STATE ? [] : [
    env.USER_SESSIONS.put(sessionKey(record.realtimeSessionId), serialized, {
      expirationTtl: REALTIME_SESSION_TTL_SECONDS,
    }),
  ];
  if (hasReadyLocalPublisherTrack(record)) {
    writes.push(
      env.USER_SESSIONS.put(buildCloudflareRealtimeSourceActiveKey(record), serialized, {
        expirationTtl: REALTIME_SESSION_TTL_SECONDS,
      })
    );
  }
  await completeRealtimeSessionMirrors(
    env,
    record,
    Promise.all([...writes, cacheRealtimeSession(record), upsertRealtimeScopeState(env, record)]),
    options
  );
  logRealtimeKvMetric({
    caller: 'realtime-session-update',
    flow: record.participantRole,
    keyPrefix: REALTIME_SESSION_KEY_PREFIX,
    writes: writes.length + 1,
    cache: 'not_applicable',
  });
};

export const createCloudflareRealtimeSession = async (
  env: CloudflareRealtimeEnv,
  record: CloudflareRealtimeSessionRecord,
  options: RealtimeSessionWriteOptions = {}
): Promise<void> => {
  // Complete the globally consistent write before exposing this session to another caller.
  record = await writeRealtimeSessionState(env, record, options.dataChannelMutation);
  if (env.REALTIME_SESSION_STATE) {
    await completeRealtimeSessionMirrors(env, record, requestRealtimeDirectory(env, {
      deviceId: record.deviceId, streamId: record.streamId,
    }, {action:'upsert',records:[record]}), options);
    return;
  }
  const serialized = JSON.stringify(record);
  const writes = [
    env.USER_SESSIONS.put(sessionKey(record.realtimeSessionId), serialized, {
      expirationTtl: REALTIME_SESSION_TTL_SECONDS,
    }),
    env.USER_SESSIONS.put(
      scopeMembershipKey(record, record.realtimeSessionId),
      record.realtimeSessionId,
      {
        expirationTtl: REALTIME_SESSION_TTL_SECONDS,
      }
    ),
    env.USER_SESSIONS.put(
      `${buildLegacyCloudflareRealtimeScopePrefix(record)}${record.realtimeSessionId}`,
      record.realtimeSessionId,
      { expirationTtl: REALTIME_SESSION_TTL_SECONDS }
    ),
  ];
  // Signed publisher replicas can arrive with an already registered local video track.
  // Promote those in this write, without rewriting the session and scope snapshot again.
  // A half-started replacement still cannot hide the last ready publisher.
  if (hasReadyLocalPublisherTrack(record)) {
    writes.push(
      env.USER_SESSIONS.put(buildCloudflareRealtimeSourceActiveKey(record), serialized, {
        expirationTtl: REALTIME_SESSION_TTL_SECONDS,
      })
    );
  }
  await completeRealtimeSessionMirrors(
    env,
    record,
    Promise.all([...writes, cacheRealtimeSession(record), upsertRealtimeScopeState(env, record)]),
    options
  );
  logRealtimeKvMetric({
    caller: 'realtime-session-create',
    flow: record.participantRole,
    keyPrefix: REALTIME_SESSION_KEY_PREFIX,
    writes: writes.length + 1,
    cache: 'not_applicable',
  });
};

export const loadCloudflareRealtimeSession = async (
  env: CloudflareRealtimeEnv,
  realtimeSessionId: string,
  options: { readOnlyCache?: boolean; caller?: string } = {}
): Promise<CloudflareRealtimeSessionRecord | null> => {
  // This state is the authorization and handshake source of truth. Per-colo caches and KV
  // can lag a new viewer by 60 seconds, longer than the publisher's input-attachment deadline.
  const consistent = await readRealtimeSessionState(env, realtimeSessionId);
  if (consistent?.found) return consistent.record;
  // Sessions created before this binding was deployed remain readable until they expire.
  const cached = await readCachedRealtimeSession(realtimeSessionId);
  if (cached) {
    logRealtimeKvMetric({
      caller: options.caller ?? 'realtime-session-load',
      flow: 'shared',
      keyPrefix: REALTIME_SESSION_KEY_PREFIX,
      reads: 0,
      cache: 'hit',
    });
    return cached;
  }
  const value = await env.USER_SESSIONS.get(sessionKey(realtimeSessionId), 'text');
  logRealtimeKvMetric({
    caller: options.caller ?? 'realtime-session-load',
    flow: 'shared',
    keyPrefix: REALTIME_SESSION_KEY_PREFIX,
    reads: 1,
    cache: value ? 'hit' : 'miss',
  });
  if (!value) return null;
  try {
    const record = JSON.parse(value) as CloudflareRealtimeSessionRecord;
    if (record.realtimeSessionId === realtimeSessionId) {
      await cacheRealtimeSession(record);
    }
    return record;
  } catch {
    return null;
  }
};

export const deleteCloudflareRealtimeSession = async (
  env: CloudflareRealtimeEnv,
  realtimeSessionId: string
): Promise<void> => {
  const record = await loadCloudflareRealtimeSession(env, realtimeSessionId);
  await closeRealtimeSessionState(env, realtimeSessionId);
  if (env.REALTIME_SESSION_STATE && record) {
    await requestRealtimeDirectory(env, {deviceId:record.deviceId,streamId:record.streamId}, {action:'close',sessionId:realtimeSessionId});
    await evictCachedRealtimeSession(realtimeSessionId);
    return;
  }
  const deletes: Promise<void>[] = [env.USER_SESSIONS.delete(sessionKey(realtimeSessionId))];
  if (record) {
    deletes.push(env.USER_SESSIONS.delete(scopeMembershipKey(record, realtimeSessionId)));
    deletes.push(
      env.USER_SESSIONS.delete(
        `${buildLegacyCloudflareRealtimeScopePrefix(record)}${realtimeSessionId}`
      )
    );
    if (record.participantRole === 'publisher') {
      deletes.push(env.USER_SESSIONS.delete(sourceScopeMembershipKey(record, realtimeSessionId)));
      const activeKey = buildCloudflareRealtimeSourceActiveKey(record);
      const activeRecord = await loadCloudflareRealtimeSourceActiveSession(env, record);
      if (activeRecord?.realtimeSessionId === realtimeSessionId) {
        deletes.push(env.USER_SESSIONS.delete(activeKey));
      }
    }
  }
  await Promise.all([
    ...deletes,
    evictCachedRealtimeSession(realtimeSessionId),
    record ? removeRealtimeScopeState(env, record) : Promise.resolve(),
  ]);
  logRealtimeKvMetric({
    caller: 'realtime-session-delete',
    flow: record?.participantRole ?? 'shared',
    keyPrefix: REALTIME_SESSION_KEY_PREFIX,
    reads: record ? 2 : 1,
    deletes: deletes.length,
    cache: record ? 'hit' : 'miss',
  });
};

const directoryRecords = async (env: CloudflareRealtimeEnv, scope: CloudflareRealtimeScope, source: boolean): Promise<CloudflareRealtimeSessionRecord[] | null> => {
  const snapshot = await requestRealtimeDirectory(env, scope, {action:'read',source});
  if (!snapshot) return null;
  if (snapshot.initialized) return snapshot.records;
  // This bounded compatibility import runs once, including for an empty legacy scope.
  const legacy = source ? await readRealtimeSourceScope(env, scope) : await listLegacyCloudflareRealtimeSessionsForScope(env, scope);
  const current = (await Promise.all(legacy.slice(0, REALTIME_SCOPE_READ_LIMIT).map(record =>
    loadCloudflareRealtimeSession(env, record.realtimeSessionId)))).filter((record):record is CloudflareRealtimeSessionRecord => Boolean(record));
  await requestRealtimeDirectory(env, scope, {action:'import',source,records:current});
  return (await requestRealtimeDirectory(env, scope, {action:'read',source}))!.records;
};
export const listCloudflareRealtimeSessionsForScope = async (env:CloudflareRealtimeEnv, scope:CloudflareRealtimeScope):Promise<CloudflareRealtimeSessionRecord[]> =>
  (await directoryRecords(env,scope,false)) ?? listLegacyCloudflareRealtimeSessionsForScope(env,scope);

const listLegacyCloudflareRealtimeSessionsForScope = async (
  env: CloudflareRealtimeEnv,
  scope: CloudflareRealtimeScope
): Promise<CloudflareRealtimeSessionRecord[]> => {
  const stateKey = buildCloudflareRealtimeScopeStateKey(scope);
  const snapshotRaw = await env.USER_SESSIONS.get(stateKey, 'text');
  if (snapshotRaw !== null) {
    getEmptyScopeLists(env).delete(stateKey);
    const records = parseRealtimeScopeState(snapshotRaw).filter(record =>
      scopeMatches(record, scope)
    );
    logRealtimeKvMetric({
      caller: 'realtime-scope-query',
      flow: 'shared',
      keyPrefix: REALTIME_SCOPE_STATE_KEY_PREFIX,
      reads: 1,
      lists: 0,
      cache: 'hit',
    });
    return records;
  }

  const emptyLists = getEmptyScopeLists(env);
  const emptyAt = emptyLists.get(stateKey);
  if (emptyAt !== undefined && Date.now() - emptyAt < EMPTY_SCOPE_LIST_TTL_MS) {
    return [];
  }
  emptyLists.delete(stateKey);
  const prefix = buildCloudflareRealtimeScopePrefix(scope);
  const listed = await env.USER_SESSIONS.list({ prefix, limit: 1000 });
  const page = await Promise.all(
    selectRecentMembershipKeys(listed.keys, prefix).map(async key => {
      const realtimeSessionId = realtimeSessionIdFromMembershipKey(key.name, prefix);
      const record = realtimeSessionId
        ? await loadCloudflareRealtimeSession(env, realtimeSessionId, {
            caller: 'realtime-scope-member-load',
          })
        : null;
      return record && scopeMatches(record, scope) ? record : null;
    })
  );
  const records = page.filter((record): record is CloudflareRealtimeSessionRecord =>
    Boolean(record)
  );
  if (records.length > 0) {
    await writeRealtimeScopeState(env, scope, records);
  } else {
    emptyLists.set(stateKey, Date.now());
    while (emptyLists.size > EMPTY_SCOPE_LIST_MAX_ENTRIES) {
      emptyLists.delete(emptyLists.keys().next().value!);
    }
  }
  logRealtimeKvMetric({
    caller: 'realtime-scope-query',
    flow: 'shared',
    keyPrefix: REALTIME_SCOPE_KEY_PREFIX,
    reads: records.length + 1,
    lists: 1,
    cache: 'miss',
  });
  return records;
};

export const listCloudflareRealtimeSessionsForSourceScope = (
  env: CloudflareRealtimeEnv,
  scope: CloudflareRealtimeSourceScope
): Promise<CloudflareRealtimeSessionRecord[]> => {
  if (env.REALTIME_SESSION_STATE) return (async () => {
    const records = await directoryRecords(env, scope, true);
    for (const candidate of records ?? []) {
      if (!hasReadyLocalPublisherTrack(candidate)) continue;
      const current = await loadCloudflareRealtimeSession(env, candidate.realtimeSessionId);
      if (current && hasReadyLocalPublisherTrack(current) && sourceScopeMatches(current,scope) && hasValidPublisherLease(current)) return [current];
    }
    return [];
  })();
  const activeKey = buildCloudflareRealtimeSourceActiveKey(scope);
  const scans = getSourceScans(env);
  const existingScan = scans.get(activeKey);
  if (existingScan) return existingScan;
  // Share concurrent reads, never a settled result. Each later lookup checks current presence.
  const scan = readRealtimeSourceScope(env, scope).finally(() => {
    if (scans.get(activeKey) === scan) scans.delete(activeKey);
  });
  if (scans.size < EMPTY_SCOPE_LIST_MAX_ENTRIES) scans.set(activeKey, scan);
  return scan;
};

const readRealtimeSourceScope = async (
  env: CloudflareRealtimeEnv,
  scope: CloudflareRealtimeSourceScope
): Promise<CloudflareRealtimeSessionRecord[]> => {
  const activeKey = buildCloudflareRealtimeSourceActiveKey(scope);
  const emptyLists = getEmptyScopeLists(env);
  // Always check current publisher presence, including during a negative-cache window.
  // Only the expensive legacy migration scan is cached; this never grants access.
  const activeRecord = await loadCloudflareRealtimeSourceActiveSession(env, scope);
  if (activeRecord) {
    emptyLists.delete(activeKey);
    logRealtimeKvMetric({
      caller: 'realtime-source-query',
      flow: 'publisher',
      keyPrefix: REALTIME_SOURCE_ACTIVE_KEY_PREFIX,
      reads: 1,
      cache: 'hit',
    });
    return [activeRecord];
  }
  const emptyAt = emptyLists.get(activeKey);
  if (emptyAt !== undefined && Date.now() - emptyAt < EMPTY_SCOPE_LIST_TTL_MS) {
    logRealtimeKvMetric({ caller: 'realtime-source-query-empty-cache', flow: 'publisher',
      keyPrefix: REALTIME_SOURCE_ACTIVE_KEY_PREFIX, reads: 1, lists: 0, cache: 'hit' });
    return [];
  }
  emptyLists.delete(activeKey);
  const records = await scanLegacyRealtimeSourceScope(env, scope);
  if (records.length === 0) {
    emptyLists.set(activeKey, Date.now());
    while (emptyLists.size > EMPTY_SCOPE_LIST_MAX_ENTRIES) {
      emptyLists.delete(emptyLists.keys().next().value!);
    }
  }
  return records;
};

const scanLegacyRealtimeSourceScope = async (
  env: CloudflareRealtimeEnv,
  scope: CloudflareRealtimeSourceScope
): Promise<CloudflareRealtimeSessionRecord[]> => {
  const prefix = buildCloudflareRealtimeSourceScopePrefix(scope);
  const records: CloudflareRealtimeSessionRecord[] = [];
  let cursor: string | undefined;
  let listCount = 0;
  do {
    listCount += 1;
    const listed = await env.USER_SESSIONS.list({
      prefix,
      limit: 1000,
      ...(cursor ? { cursor } : {}),
    });
    const page = await Promise.all(
      listed.keys.map(async key => {
        const realtimeSessionId = key.name.slice(prefix.length);
        const record = realtimeSessionId
          ? await loadCloudflareRealtimeSession(env, realtimeSessionId, {
              readOnlyCache: true,
              caller: 'realtime-source-member-load',
            })
          : null;
        if (
          !record ||
          record.participantRole !== 'publisher' ||
          !sourceScopeMatches(record, scope)
        ) {
          await env.USER_SESSIONS.delete(key.name);
          return null;
        }
        return record;
      })
    );
    records.push(
      ...page.filter((record): record is CloudflareRealtimeSessionRecord => Boolean(record))
    );
    cursor = listed.list_complete === false ? listed.cursor : undefined;
  } while (cursor);
  const readyPublisher = records
    .filter(hasReadyLocalPublisherTrack)
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0];
  if (readyPublisher) {
    await env.USER_SESSIONS.put(
      buildCloudflareRealtimeSourceActiveKey(scope),
      JSON.stringify(readyPublisher),
      { expirationTtl: REALTIME_SESSION_TTL_SECONDS }
    );
  }
  logRealtimeKvMetric({
    caller: 'realtime-source-query-legacy',
    flow: 'publisher',
    keyPrefix: REALTIME_SOURCE_SCOPE_KEY_PREFIX,
    reads: records.length + 1,
    lists: listCount,
    cache: 'miss',
  });
  // The legacy membership scan must enforce the same lease as the active source.
  // Otherwise an expired active publisher reappears through this fallback and
  // viewers keep attaching to its dead tracks instead of waking a replacement.
  return records.filter(hasValidPublisherLease);
};

const loadCloudflareRealtimeSourceActiveSession = async (
  env: CloudflareRealtimeEnv,
  scope: CloudflareRealtimeSourceScope
): Promise<CloudflareRealtimeSessionRecord | null> => {
  const key = buildCloudflareRealtimeSourceActiveKey(scope);
  const value = await env.USER_SESSIONS.get(key, 'text');
  if (!value) return null;
  try {
    const record = JSON.parse(value) as CloudflareRealtimeSessionRecord;
    if (
      record.participantRole === 'publisher' &&
      sourceScopeMatches(record, scope) &&
      hasReadyLocalPublisherTrack(record)
    ) {
      return record;
    }
  } catch {
    // Invalid indexes are removed below and the legacy scoped lookup remains available.
  }
  await env.USER_SESSIONS.delete(key);
  return null;
};

export { mergeCloudflareRealtimeDataChannels } from './remote-access/realtime-datachannel-ids';

type RealtimeOperation =
  | { action: 'create-session'; body?: Record<string, unknown>; correlationId: string }
  | { action: 'get-session-state'; realtimeSessionId: string }
  | { action: 'add-tracks'; realtimeSessionId: string; body: Record<string, unknown> }
  | { action: 'renegotiate'; realtimeSessionId: string; body: Record<string, unknown> }
  | { action: 'close-tracks'; realtimeSessionId: string; body: Record<string, unknown> }
  | { action: 'establish-datachannels'; realtimeSessionId: string; body: Record<string, unknown> }
  | { action: 'add-datachannels'; realtimeSessionId: string; body: Record<string, unknown> }
  | { action: 'update-datachannels'; realtimeSessionId: string; body: Record<string, unknown> }
  | { action: 'close-datachannels'; realtimeSessionId: string; body: Record<string, unknown> };

const callCloudflareRealtimeOnce = async (
  env: CloudflareRealtimeEnv,
  operation: RealtimeOperation,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = CLOUDFLARE_REALTIME_REQUEST_TIMEOUT_MS
): Promise<Record<string, unknown>> => {
  const appId = configuredValue(env.CLOUDFLARE_REALTIME_APP_ID);
  const apiToken = configuredValue(env.CLOUDFLARE_REALTIME_API_TOKEN);
  if (!appId || !apiToken) {
    throw new CloudflareRealtimeConfigurationError();
  }

  const appPath = `/apps/${encodeURIComponent(appId)}`;
  let method: 'GET' | 'POST' | 'PUT';
  let path: string;
  if (operation.action === 'create-session') {
    method = 'POST';
    path = `${appPath}/sessions/new?correlationId=${encodeURIComponent(operation.correlationId)}`;
  } else if (operation.action === 'get-session-state') {
    method = 'GET';
    path = `${appPath}/sessions/${encodeURIComponent(operation.realtimeSessionId)}`;
  } else if (operation.action === 'add-tracks') {
    method = 'POST';
    path = `${appPath}/sessions/${encodeURIComponent(operation.realtimeSessionId)}/tracks/new`;
  } else if (operation.action === 'renegotiate') {
    method = 'PUT';
    path = `${appPath}/sessions/${encodeURIComponent(operation.realtimeSessionId)}/renegotiate`;
  } else if (operation.action === 'close-tracks') {
    method = 'PUT';
    path = `${appPath}/sessions/${encodeURIComponent(operation.realtimeSessionId)}/tracks/close`;
  } else if (operation.action === 'establish-datachannels') {
    method = 'POST';
    path = `${appPath}/sessions/${encodeURIComponent(operation.realtimeSessionId)}/datachannels/establish`;
  } else if (operation.action === 'add-datachannels') {
    method = 'POST';
    path = `${appPath}/sessions/${encodeURIComponent(operation.realtimeSessionId)}/datachannels/new`;
  } else if (operation.action === 'update-datachannels') {
    method = 'PUT';
    path = `${appPath}/sessions/${encodeURIComponent(operation.realtimeSessionId)}/datachannels/update`;
  } else {
    method = 'PUT';
    path = `${appPath}/sessions/${encodeURIComponent(operation.realtimeSessionId)}/datachannels/close`;
  }

  const requestInit: RequestInit = {
    method,
    headers: {
      Authorization: `Bearer ${apiToken}`,
    },
  };
  if (operation.action !== 'create-session' && operation.action !== 'get-session-state') {
    requestInit.headers = {
      ...requestInit.headers,
      'Content-Type': 'application/json',
    };
    requestInit.body = JSON.stringify(operation.body);
  }
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(new Error(`Cloudflare Realtime request timed out after ${timeoutMs}ms`)),
    timeoutMs
  );
  try {
    const response = await fetchImpl(`${CLOUDFLARE_REALTIME_API_ORIGIN}${path}`, {
      ...requestInit,
      signal: controller.signal,
    });
    const payload = (await response.json().catch(error => {
      if (controller.signal.aborted) throw controller.signal.reason ?? error;
      return {};
    })) as Record<string, unknown>;
    if (!response.ok) {
      const providerErrors = Array.isArray(payload.errors) ? payload.errors : [];
      const firstProviderError =
        providerErrors[0] && typeof providerErrors[0] === 'object'
          ? (providerErrors[0] as Record<string, unknown>)
          : null;
      const providerCode =
        typeof payload.errorCode === 'string'
          ? payload.errorCode
          : typeof firstProviderError?.code === 'string'
            ? firstProviderError.code
            : null;
      console.error('[CloudflareRealtime] provider-rejection', {
        action: operation.action,
        providerStatus: response.status,
        providerCode,
        trackCount:
          operation.action === 'add-tracks' && Array.isArray(operation.body.tracks)
            ? operation.body.tracks.length
            : undefined,
        hasSessionDescription:
          operation.action === 'add-tracks'
            ? Boolean(operation.body.sessionDescription)
            : undefined,
      });
      throw new CloudflareRealtimeApiError(response.status, providerCode);
    }
    return payload;
  } finally {
    clearTimeout(timeout);
  }
};

const CLOUDFLARE_REALTIME_IDEMPOTENT_UPDATE_RETRY_DELAYS_MS = [150, 500] as const;
const CLOUDFLARE_REALTIME_TRANSIENT_PROVIDER_STATUSES = new Set([
  409, 425, 429, 500, 502, 503, 504,
]);

/**
 * DataChannel reply grants are idempotent and can race the SFU releasing the replaced viewer's
 * binding during a browser-tab reconnect. Keep that provider transition behind the public API so
 * the browser observes one operation instead of a transient 502 and a disconnected mouse.
 */
export const callCloudflareRealtime = async (
  env: CloudflareRealtimeEnv,
  operation: RealtimeOperation,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = CLOUDFLARE_REALTIME_REQUEST_TIMEOUT_MS
): Promise<Record<string, unknown>> => {
  const retryDelays =
    operation.action === 'update-datachannels' || operation.action === 'get-session-state'
      ? CLOUDFLARE_REALTIME_IDEMPOTENT_UPDATE_RETRY_DELAYS_MS
      : [];

  for (let attempt = 0; ; attempt += 1) {
    try {
      return await callCloudflareRealtimeOnce(env, operation, fetchImpl, timeoutMs);
    } catch (error) {
      const retryDelay = retryDelays[attempt];
      if (
        retryDelay === undefined ||
        !(error instanceof CloudflareRealtimeApiError) ||
        !CLOUDFLARE_REALTIME_TRANSIENT_PROVIDER_STATUSES.has(error.providerStatus)
      ) {
        throw error;
      }
      await new Promise(resolve => setTimeout(resolve, retryDelay));
    }
  }
};
