import { handleRealtimeDirectory, pruneRealtimeDirectory } from './realtime-directory';
import type { DurableObjectNamespace, DurableObjectState, KVNamespace } from '@cloudflare/workers-types';
import { handleDeviceTelemetryState } from './device-telemetry-state';
import type { CloudflareRealtimeSessionRecord } from './cloudflare-realtime-sfu';
import { mergeCloudflareRealtimeDataChannels } from './remote-access/realtime-datachannel-ids';

const SESSION_TTL_MS = 86_400_000;
const RETENTION_MS = 2 * SESSION_TTL_MS;
const STATE_KEY = 'session';

type SessionState = {
  record: CloudflareRealtimeSessionRecord | null;
  expiresAt: number;
};

export type RealtimeDataChannelMutation = {
  add?: Array<Record<string, unknown>>;
  removeIds?: number[];
};

export type RealtimeSessionStateEnv = {
  REALTIME_SESSION_STATE?: DurableObjectNamespace;
};

/** Private binding only; public authentication and scope checks remain in the worker. */
export class RealtimeSessionState {
  constructor(private readonly ctx: DurableObjectState, private readonly env: { SCOPED_REMOTE_DEVICES?: KVNamespace } = {}) {}

  async fetch(request: Request): Promise<Response> {
    // Serialize read/modify/write across awaits, including close versus an in-flight allocation.
    return this.ctx.blockConcurrencyWhile(() => this.handleRequest(request));
  }

  private async handleRequest(request: Request): Promise<Response> {
    // Owner-partitioned telemetry objects use a separate name prefix and SQL
    // table; existing session objects and their lifecycle remain unchanged.
    if (new URL(request.url).pathname === '/directory') return handleRealtimeDirectory(this.ctx, request);
    if (new URL(request.url).pathname.startsWith('/telemetry/')) {
      return handleDeviceTelemetryState(this.ctx, this.env, request);
    }
    if (request.method === 'GET') {
      const state = await this.ctx.storage.get<SessionState>(STATE_KEY);
      return Response.json({
        found: Boolean(state),
        record: state && state.expiresAt > Date.now() ? state.record : null,
      });
    }
    if (request.method === 'PUT' || request.method === 'PATCH') {
      const body = (await request.json()) as CloudflareRealtimeSessionRecord & {
        record?: CloudflareRealtimeSessionRecord;
        dataChannelMutation?: RealtimeDataChannelMutation;
      };
      const record = (
        request.method === 'PATCH' ? body?.record : body
      ) as CloudflareRealtimeSessionRecord;
      const mutation =
        request.method === 'PATCH'
          ? (body.dataChannelMutation as RealtimeDataChannelMutation)
          : undefined;
      if (!record?.realtimeSessionId || !record.deviceId || !record.participantRole) {
        return new Response('Invalid session record', { status: 400 });
      }
      const previous = await this.ctx.storage.get<SessionState>(STATE_KEY);
      if (previous && (!previous.record || previous.expiresAt <= Date.now())) {
        // Session IDs are never reused. A late provider response must not reopen a closed session.
        return new Response('Session is closed', { status: 409 });
      }
      const currentChannels = previous?.record ? previous.record.dataChannels : record.dataChannels;
      const next = { ...record, stateRevision: (previous?.record?.stateRevision ?? 0) + 1 };
      if (currentChannels !== undefined || mutation) {
        const removedIds = new Set(mutation?.removeIds ?? []);
        next.dataChannels = mergeCloudflareRealtimeDataChannels(
          currentChannels,
          mutation?.add ?? []
        ).filter(channel => typeof channel.id !== 'number' || !removedIds.has(channel.id));
      } else {
        delete next.dataChannels;
      }
      await this.ctx.storage.put<SessionState>(STATE_KEY, {
        record: next,
        expiresAt: Date.now() + SESSION_TTL_MS,
      });
      if (await this.ctx.storage.getAlarm() === null) await this.ctx.storage.setAlarm(Date.now() + RETENTION_MS);
      return Response.json(next);
    } else if (request.method === 'DELETE') {
      // A tombstone prevents a cached KV record from reviving a closed session.
      await this.ctx.storage.put<SessionState>(STATE_KEY, {
        record: null,
        expiresAt: Date.now() + RETENTION_MS,
      });
    } else {
      return new Response('Method not allowed', { status: 405 });
    }
    if (await this.ctx.storage.getAlarm() === null) await this.ctx.storage.setAlarm(Date.now() + RETENTION_MS);
    return new Response(null, { status: 204 });
  }

  async alarm(): Promise<void> {
    if([...this.ctx.storage.sql.exec("SELECT name FROM sqlite_master WHERE type='table' AND name='realtime_directory'")].length) return pruneRealtimeDirectory(this.ctx);
    const state=await this.ctx.storage.get<SessionState>(STATE_KEY);
    // Keep the expired-record marker through the legacy KV TTL. Active updates
    // extend retention without rewriting the alarm row on every track/lease update.
    const retainUntil=state ? state.expiresAt + (state.record ? SESSION_TTL_MS : 0) : 0;
    if(retainUntil>Date.now())await this.ctx.storage.setAlarm(retainUntil);
    else await this.ctx.storage.deleteAll();
  }
}

const requestSessionState = async (
  env: RealtimeSessionStateEnv,
  sessionId: string,
  method: 'GET' | 'PUT' | 'PATCH' | 'DELETE',
  body?: unknown
): Promise<Response | null> => {
  const namespace = env.REALTIME_SESSION_STATE;
  if (!namespace) return null;
  const response = await namespace
    .get(namespace.idFromName(sessionId))
    .fetch('https://realtime-session.internal/session', {
      method,
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(
        5_000
      ) as unknown as import('@cloudflare/workers-types').AbortSignal,
    });
  // Fail closed on storage errors. KV fallback here would restore the same race.
  if (!response.ok) throw new Error(`Realtime session storage failed (${response.status})`);
  return response as unknown as Response;
};

export const readRealtimeSessionState = async (
  env: RealtimeSessionStateEnv,
  sessionId: string
): Promise<{ found: boolean; record: CloudflareRealtimeSessionRecord | null } | null> => {
  const response = await requestSessionState(env, sessionId, 'GET');
  if (!response) return null;
  const state = (await response.json()) as {
    found: boolean;
    record: CloudflareRealtimeSessionRecord | null;
  };
  if (state.record && state.record.realtimeSessionId !== sessionId) {
    throw new Error('Realtime session storage returned a mismatched session');
  }
  return state;
};

export const writeRealtimeSessionState = async (
  env: RealtimeSessionStateEnv,
  record: CloudflareRealtimeSessionRecord,
  dataChannelMutation?: RealtimeDataChannelMutation
): Promise<CloudflareRealtimeSessionRecord> => {
  const response = await requestSessionState(
    env,
    record.realtimeSessionId,
    dataChannelMutation ? 'PATCH' : 'PUT',
    dataChannelMutation ? { record, dataChannelMutation } : record
  );
  if (response) return (await response.json()) as CloudflareRealtimeSessionRecord;
  if (!dataChannelMutation) return record;
  const removedIds = new Set(dataChannelMutation.removeIds ?? []);
  return {
    ...record,
    dataChannels: mergeCloudflareRealtimeDataChannels(
      record.dataChannels,
      dataChannelMutation.add ?? []
    ).filter(channel => typeof channel.id !== 'number' || !removedIds.has(channel.id)),
  };
};

export const closeRealtimeSessionState = async (
  env: RealtimeSessionStateEnv,
  sessionId: string
): Promise<void> => {
  await requestSessionState(env, sessionId, 'DELETE');
};
