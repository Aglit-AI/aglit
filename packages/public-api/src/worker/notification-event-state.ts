import type { DurableObjectNamespace, DurableObjectState } from '@cloudflare/workers-types';
import type { PushNotificationAuditRecord } from '@aglit-ai/types';

const RETENTION_MS = 10 * 60_000;
const CONNECTION_MS = 4 * 60_000;
const encoder = new TextEncoder();

export type NotificationEventEnv = { USER_NOTIFICATION_EVENTS?: DurableObjectNamespace };

// Private binding only. The public worker selects the object from the verified principal.
export const notificationEventStub = (env: NotificationEventEnv, userId: string) =>
  env.USER_NOTIFICATION_EVENTS?.get(env.USER_NOTIFICATION_EVENTS.idFromName(userId));

/** Per-user bounded replay and live fanout. Idle clients perform no KV reads or lists. */
export class UserNotificationEventState {
  private history: PushNotificationAuditRecord[] = [];
  private listeners = new Set<(event: PushNotificationAuditRecord) => void>();

  constructor(private readonly ctx: DurableObjectState) {
    ctx.blockConcurrencyWhile(async () => {
      this.history = (await ctx.storage.get<PushNotificationAuditRecord[]>('events')) ?? [];
    });
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === 'POST') {
      const record = (await request.json()) as PushNotificationAuditRecord;
      if (!record.id || !Number.isFinite(Date.parse(record.createdAt))) {
        return new Response('Invalid notification event', { status: 400 });
      }
      await this.ctx.blockConcurrencyWhile(async () => {
        if (this.history.some(event => event.id === record.id)) return;
        this.history = [...this.recent(), record].slice(-100);
        await this.ctx.storage.put('events', this.history);
        await this.ctx.storage.setAlarm(Date.now() + RETENTION_MS);
        for (const listener of this.listeners) listener(record);
      });
      return new Response(null, { status: 204 });
    }
    if (request.method !== 'GET') return new Response(null, { status: 405 });

    let cleanup = () => {};
    const stream = new ReadableStream<Uint8Array>({
      start: controller => {
        let closed = false;
        const send = (record: PushNotificationAuditRecord) => {
          if (closed) return;
          // Bound slow/disconnected readers independently of the persisted replay buffer.
          if ((controller.desiredSize ?? 0) < -256) {
            close();
            return;
          }
          try {
            controller.enqueue(
              encoder.encode(
                `id: ${record.id}\nevent: notification\ndata: ${JSON.stringify(record)}\n\n`
              )
            );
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
        controller.enqueue(encoder.encode(': connected\n\n'));
        const events = this.recent();
        const after = url.searchParams.get('after');
        const index = after ? events.findIndex(event => event.id === after) : -1;
        for (const event of events.slice(index + 1)) send(event);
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

  private recent(): PushNotificationAuditRecord[] {
    const cutoff = Date.now() - RETENTION_MS;
    return this.history.filter(event => Date.parse(event.createdAt) >= cutoff);
  }

  async alarm(): Promise<void> {
    await this.ctx.blockConcurrencyWhile(async () => {
      this.history = this.recent();
      if (this.history.length) {
        await this.ctx.storage.put('events', this.history);
        await this.ctx.storage.setAlarm(Date.now() + RETENTION_MS);
      } else {
        await this.ctx.storage.delete('events');
      }
    });
  }
}
