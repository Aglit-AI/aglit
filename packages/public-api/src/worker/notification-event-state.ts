import type {
  DurableObjectNamespace,
  DurableObjectState,
  KVNamespace,
  WebSocket as WorkerWebSocket,
} from '@cloudflare/workers-types';
import type { PushNotificationAuditRecord } from '@aglit-ai/types';
import { NotificationHistoryIndex, parseNotificationHistoryCursor, type NotificationHistoryScope } from './notification-history-index';

const RETENTION_MS = 10 * 60_000;
const AUDIT_RETENTION_MS = 30 * 24 * 60 * 60_000;
export const NOTIFICATION_AUDIT_PREFIX = 'push-notification-audit:';
export const NOTIFICATION_AUDIT_FALLBACK_PREFIX = 'push-notification-audit-fallback:';
const CONNECTION_MS = 4 * 60_000;
const isLiveAttention = (record: PushNotificationAuditRecord) =>
  typeof record.id === 'string' && record.id.startsWith('attention:');
const encoder = new TextEncoder();
const invitationFrame = 'event: invitations_changed\ndata: {}\n\n';
const invitationReadyFrame = 'event: invitations_ready\ndata: {}\n\n';
/** Device-list revision: no device data, only a cue to re-read the authorized list. */
const devicesFrame = (event: 'devices_ready' | 'devices_changed', revision: number) =>
  `event: ${event}\ndata: ${JSON.stringify({ revision })}\n\n`;
const notificationFrame = (record: PushNotificationAuditRecord) =>
  `id: ${record.id}\nevent: notification\ndata: ${JSON.stringify(record)}\n\n`;

/** Keep SSE compatibility and authentication lifetime without pinning the Durable Object. */
export async function notificationEventStream(
  stub: NonNullable<ReturnType<typeof notificationEventStub>>,
  target: URL,
  signal: AbortSignal
): Promise<Response> {
  const upstream = await stub.fetch(target.toString(), { headers: { Upgrade: 'websocket' } });
  const socket = upstream.webSocket;
  if (!socket) return upstream as unknown as Response;
  socket.accept();
  let cleanup = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const close = () => {
        if (closed) return;
        closed = true;
        clearInterval(keepalive);
        clearTimeout(expiry);
        signal.removeEventListener('abort', close);
        socket.removeEventListener('message', message);
        socket.removeEventListener('close', close);
        socket.removeEventListener('error', close);
        try { socket.close(1000, 'Notification subscription ended'); } catch { /* Already closed. */ }
        try { controller.close(); } catch { /* Reader already cancelled. */ }
      };
      const send = (frame: string) => {
        if (closed) return;
        if ((controller.desiredSize ?? 0) < -256) { close(); return; }
        try { controller.enqueue(encoder.encode(frame)); } catch { close(); }
      };
      const message = (event: { data: string | ArrayBuffer }) => {
        if (typeof event.data === 'string') send(event.data);
      };
      const keepalive = setInterval(() => send(': keepalive\n\n'), 25_000);
      const expiry = setTimeout(close, CONNECTION_MS);
      cleanup = close;
      socket.addEventListener('message', message);
      socket.addEventListener('close', close);
      socket.addEventListener('error', close);
      signal.addEventListener('abort', close, { once: true });
      send(': connected\n\n');
      if (signal.aborted) close();
    },
    cancel: () => cleanup(),
  });
  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no',
    },
  });
}

export type NotificationEventEnv = {
  USER_NOTIFICATION_EVENTS?: DurableObjectNamespace;
};

// Private binding only. The public worker selects the object from the verified principal.
export const notificationEventStub = (env: NotificationEventEnv, userId: string) =>
  env.USER_NOTIFICATION_EVENTS?.get(env.USER_NOTIFICATION_EVENTS.idFromName(userId));

/** Per-user bounded replay and live fanout. Idle clients perform no KV reads or lists. */
export class UserNotificationEventState {
  private history: PushNotificationAuditRecord[] = [];
  private auditHistory: PushNotificationAuditRecord[] = [];
  private listeners = new Set<(frame: string) => void>();
  private liveAttentionIds = new Set<string>();
  private historyLoaded = false;
  private devicesRevisionValue?: number;
  private readonly notificationHistory: NotificationHistoryIndex;

  constructor(
    private readonly ctx: DurableObjectState,
    private readonly env: { PUSH_DEVICES?: KVNamespace } = {}
  ) {
    this.notificationHistory = new NotificationHistoryIndex(ctx.storage.sql);
  }

  private async loadHistory(): Promise<void> {
    if (this.historyLoaded) return;
    await this.ctx.blockConcurrencyWhile(async () => {
      if (this.historyLoaded) return;
      this.history = (await this.ctx.storage.get<PushNotificationAuditRecord[]>('events')) ?? [];
      // Keep the canonical audit separate from the legacy ten-minute stream key,
      // which an overlapping old Worker version can still prune or delete.
      this.auditHistory =
        (await this.ctx.storage.get<PushNotificationAuditRecord[]>('audit')) ?? this.history;
      for (const record of this.auditHistory) this.notificationHistory.record(record);
      this.historyLoaded = true;
    });
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/history' && request.method === 'GET') {
      const userId = url.searchParams.get('userId');
      const limit = Number(url.searchParams.get('limit') ?? 50);
      const scope = url.searchParams.get('scope') ?? 'all';
      if (!userId || !Number.isInteger(limit) || limit < 1 || limit > 100 || !['participants', 'all'].includes(scope)) {
        return new Response('Invalid history query', { status: 400 });
      }
      // Only the authenticated Worker can reach this private binding. It derives
      // both the object name and this legacy migration scope from the principal.
      await this.loadHistory();
      await this.ctx.blockConcurrencyWhile(() => this.importLegacyHistory(userId));
      const before = url.searchParams.get('before');
      try { parseNotificationHistoryCursor(before); } catch {
        return new Response('Invalid history cursor', { status: 400 });
      }
      this.notificationHistory.prune(new Date(Date.now() - AUDIT_RETENTION_MS).toISOString());
      return Response.json(this.notificationHistory.list(limit, scope as NotificationHistoryScope, before));
    }
    if (url.pathname === '/invitations-changed' && request.method === 'POST') {
      this.broadcastFrame(invitationFrame);
      return new Response(null, { status: 204 });
    }
    if (url.pathname === '/devices-changed' && request.method === 'POST') {
      // Readers on every computer and Console tab re-read the list once per revision.
      const revision = await this.ctx.blockConcurrencyWhile(async () => {
        const next = (await this.devicesRevision()) + 1;
        await this.ctx.storage.put('devicesRevision', next);
        this.devicesRevisionValue = next;
        return next;
      });
      this.broadcastFrame(devicesFrame('devices_changed', revision));
      return new Response(null, { status: 204 });
    }
    if (url.pathname === '/attention' && request.method === 'POST') {
      const record = (await request.json().catch(() => null)) as PushNotificationAuditRecord | null;
      if (!record || !isLiveAttention(record) || !record.attention || !Number.isFinite(Date.parse(record.createdAt))) {
        return new Response('Invalid notification event', { status: 400 });
      }
      this.broadcast(record);
      return new Response(null, { status: 204 });
    }
    if (url.pathname !== '/events') return new Response(null, { status: 404 });
    await this.loadHistory();
    if (request.method === 'POST') {
      const record = (await request.json()) as PushNotificationAuditRecord;
      if (!record.id || !Number.isFinite(Date.parse(record.createdAt))) {
        return new Response('Invalid notification event', { status: 400 });
      }
      await this.ctx.blockConcurrencyWhile(async () => {
        this.notificationHistory.record(record);
        if (this.auditHistory.some(event => event.id === record.id)) return;
        this.auditHistory = [...this.retained(), record].slice(-100);
        await this.ctx.storage.put('audit', this.auditHistory);
        if (record.attention) {
          this.history = [...this.recent(), record].slice(-100);
          await this.ctx.storage.put('events', this.history);
          this.broadcast(record);
        }
        await this.ctx.storage.setAlarm(Date.now() + AUDIT_RETENTION_MS);
      });
      return new Response(null, { status: 204 });
    }
    if (request.method !== 'GET') return new Response(null, { status: 405 });

    if (request.headers.get('Upgrade')?.toLowerCase() === 'websocket') {
      const pair = new WebSocketPair();
      const server = pair[1] as unknown as WorkerWebSocket;
      this.ctx.acceptWebSocket(server);
      server.send(invitationReadyFrame);
      server.send(devicesFrame('devices_ready', await this.devicesRevision()));
      const events = this.recent();
      const after = url.searchParams.get('after');
      const index = after ? events.findIndex(event => event.id === after) : -1;
      for (const event of events.slice(index + 1)) server.send(notificationFrame(event));
      return new Response(null, { status: 101, webSocket: pair[0] } as ResponseInit);
    }

    // Compatibility with an overlapping Worker generation that still requests SSE.
    const devicesReady = devicesFrame('devices_ready', await this.devicesRevision());
    let cleanup = () => {};
    const stream = new ReadableStream<Uint8Array>({
      start: controller => {
        let closed = false;
        const send = (frame: string) => {
          if (closed) return;
          // Bound slow/disconnected readers independently of the persisted replay buffer.
          if ((controller.desiredSize ?? 0) < -256) {
            close();
            return;
          }
          try {
            controller.enqueue(encoder.encode(frame));
          } catch {
            close();
          }
        };
        const close = () => {
          if (closed) return;
          closed = true;
          clearInterval(keepalive);
          clearTimeout(expiry);
          this.listeners.delete(send);
          request.signal.removeEventListener('abort', close);
          try {
            controller.close();
          } catch {
            /* Reader already cancelled. */
          }
        };
        const keepalive = setInterval(() => {
          try {
            controller.enqueue(encoder.encode(': keepalive\n\n'));
          } catch {
            close();
          }
        }, 25_000);
        const expiry = setTimeout(close, CONNECTION_MS);
        cleanup = close;
        request.signal.addEventListener('abort', close, { once: true });
        controller.enqueue(encoder.encode(': connected\n\n' + invitationReadyFrame + devicesReady));
        const events = this.recent();
        const after = url.searchParams.get('after');
        const index = after ? events.findIndex(event => event.id === after) : -1;
        for (const event of events.slice(index + 1)) send(notificationFrame(event));
        this.listeners.add(send);
        if (request.signal.aborted) close();
      },
      cancel: () => cleanup(),
    });
    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-store',
        'X-Accel-Buffering': 'no',
      },
    });
  }

  private async devicesRevision(): Promise<number> {
    this.devicesRevisionValue ??= (await this.ctx.storage.get<number>('devicesRevision')) ?? 0;
    return this.devicesRevisionValue;
  }

  webSocketClose(socket: WorkerWebSocket, code: number): void {
    try { socket.close(code === 1000 ? 1000 : 1001); } catch { /* Already closed. */ }
  }

  webSocketError(socket: WorkerWebSocket): void {
    try { socket.close(1011, 'Notification connection failed'); } catch { /* Already closed. */ }
  }

  private broadcast(record: PushNotificationAuditRecord): void {
    const sockets = this.ctx.getWebSockets();
    if (this.listeners.size === 0 && sockets.length === 0) return;
    if (isLiveAttention(record)) {
      if (this.liveAttentionIds.has(record.id)) return;
      this.liveAttentionIds.add(record.id);
      if (this.liveAttentionIds.size > 256)
        this.liveAttentionIds.delete(this.liveAttentionIds.values().next().value!);
    }
    this.broadcastFrame(notificationFrame(record));
  }

  private broadcastFrame(frame: string): void {
    for (const listener of this.listeners) listener(frame);
    for (const socket of this.ctx.getWebSockets()) {
      try {
        socket.send(frame);
      } catch {
        try { socket.close(1011, 'Notification delivery failed'); } catch { /* Already closed. */ }
      }
    }
  }

  private recent(): PushNotificationAuditRecord[] {
    const cutoff = Date.now() - RETENTION_MS;
    return this.history.filter(event => !isLiveAttention(event) && Date.parse(event.createdAt) >= cutoff);
  }

  private retained(): PushNotificationAuditRecord[] {
    const cutoff = Date.now() - AUDIT_RETENTION_MS;
    return this.auditHistory.filter(event => Date.parse(event.createdAt) >= cutoff);
  }

  private async importLegacyHistory(userId: string): Promise<void> {
    if (!this.env.PUSH_DEVICES) return;
    const marker =
      (await this.env.PUSH_DEVICES.get(`${NOTIFICATION_AUDIT_FALLBACK_PREFIX}${userId}`)) ?? '';
    const imported = await this.ctx.storage.get<string>('legacy-audit-marker-v2');
    if (imported === marker) return;
    const listed = await this.env.PUSH_DEVICES.list({
      prefix: `${NOTIFICATION_AUDIT_PREFIX}${userId}:`,
      limit: 100,
    });
    const records = await Promise.all(
      listed.keys.map(async key => {
        const stored = await this.env.PUSH_DEVICES!.get(key.name);
        if (!stored) return null;
        try {
          const record = JSON.parse(stored) as PushNotificationAuditRecord;
          return typeof record.id === 'string' && Number.isFinite(Date.parse(record.createdAt))
            ? record
            : null;
        } catch {
          return null;
        }
      })
    );
    const merged = new Map(this.retained().map(record => [record.id, record]));
    for (const record of records) {
      if (!record) continue;
      this.notificationHistory.record(record);
      if (!merged.has(record.id)) merged.set(record.id, record);
    }
    this.auditHistory = [...merged.values()]
      .filter(record => Date.parse(record.createdAt) >= Date.now() - AUDIT_RETENTION_MS)
      .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
      .slice(-100);
    await this.ctx.storage.put('audit', this.auditHistory);
    await this.ctx.storage.put('legacy-audit-marker-v2', marker);
    if (this.auditHistory.length) await this.ctx.storage.setAlarm(Date.now() + AUDIT_RETENTION_MS);
  }

  async alarm(): Promise<void> {
    await this.loadHistory();
    await this.ctx.blockConcurrencyWhile(async () => {
      this.notificationHistory.prune(new Date(Date.now() - AUDIT_RETENTION_MS).toISOString());
      this.auditHistory = this.retained();
      this.history = this.recent();
      if (this.history.length) await this.ctx.storage.put('events', this.history);
      else await this.ctx.storage.delete('events');
      if (this.auditHistory.length) {
        await this.ctx.storage.put('audit', this.auditHistory);
        await this.ctx.storage.setAlarm(Date.now() + AUDIT_RETENTION_MS);
      } else {
        await this.ctx.storage.delete('audit');
      }
    });
  }
}
