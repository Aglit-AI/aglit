import type { DurableObjectNamespace, DurableObjectState } from '@cloudflare/workers-types';
import type { CloudflareRealtimeSessionRecord } from './cloudflare-realtime-sfu';

const SESSION_TTL_MS = 86_400_000;
const RETENTION_MS = 2 * SESSION_TTL_MS;
const STATE_KEY = 'session';

type SessionState = {
  record: CloudflareRealtimeSessionRecord | null;
  expiresAt: number;
};

export type RealtimeSessionStateEnv = {
  REALTIME_SESSION_STATE?: DurableObjectNamespace;
};

/** Private binding only; public authentication and scope checks remain in the worker. */
export class RealtimeSessionState {
  constructor(private readonly ctx: DurableObjectState) {}

  async fetch(request: Request): Promise<Response> {
    if (request.method === 'GET') {
      const state = await this.ctx.storage.get<SessionState>(STATE_KEY);
      return Response.json({
        found: Boolean(state),
        record: state && state.expiresAt > Date.now() ? state.record : null,
      });
    }
    if (request.method === 'PUT') {
      const record = (await request.json()) as CloudflareRealtimeSessionRecord;
      if (!record?.realtimeSessionId || !record.deviceId || !record.participantRole) {
        return new Response('Invalid session record', { status: 400 });
      }
      await this.ctx.storage.put<SessionState>(STATE_KEY, {
        record,
        expiresAt: Date.now() + SESSION_TTL_MS,
      });
    } else if (request.method === 'DELETE') {
      // A tombstone prevents a cached KV record from reviving a closed session.
      await this.ctx.storage.put<SessionState>(STATE_KEY, {
        record: null,
        expiresAt: Date.now() + RETENTION_MS,
      });
    } else {
      return new Response('Method not allowed', { status: 405 });
    }
    await this.ctx.storage.setAlarm(Date.now() + RETENTION_MS);
    return new Response(null, { status: 204 });
  }

  async alarm(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }
}

const requestSessionState = async (
  env: RealtimeSessionStateEnv,
  sessionId: string,
  method: 'GET' | 'PUT' | 'DELETE',
  record?: CloudflareRealtimeSessionRecord
): Promise<Response | null> => {
  const namespace = env.REALTIME_SESSION_STATE;
  if (!namespace) return null;
  const response = await namespace
    .get(namespace.idFromName(sessionId))
    .fetch('https://realtime-session.internal/session', {
      method,
      ...(record ? { body: JSON.stringify(record) } : {}),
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
  record: CloudflareRealtimeSessionRecord
): Promise<void> => {
  await requestSessionState(env, record.realtimeSessionId, 'PUT', record);
};

export const closeRealtimeSessionState = async (
  env: RealtimeSessionStateEnv,
  sessionId: string
): Promise<void> => {
  await requestSessionState(env, sessionId, 'DELETE');
};
