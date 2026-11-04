import type { DurableObjectState } from '@cloudflare/workers-types';
import { isPipelineOperator } from './pipeline-access';

/** Temporary read-only retirement adapter for the existing namespace. It never
 * starts an engine, schedules work, creates tables or accepts cloud writes. */
export class PipelineDeviceState {
  constructor(private readonly ctx: DurableObjectState) {}
  async fetch(request: Request): Promise<Response> {
    try {
      const body = await request.json() as { operation?: unknown; actor?: unknown };
      if (Object.keys(body).some(key => key !== 'operation' && key !== 'actor') || body.operation !== 'retirement-archive' || !isPipelineOperator(body.actor))
        return Response.json({ error: 'cloud_pipeline_retired' }, { status: 410 });
      const [values, alarmAt] = await Promise.all([this.ctx.storage.list({ limit: 1000 }), this.ctx.storage.getAlarm()]);
      if (values.size >= 1000) return Response.json({ error: 'Pipeline archive exceeds bound' }, { status: 503 });
      const result = JSON.stringify({ version: 1, namespaceId: '0895ef2b9a044393b4688e4cca3c4200', objectName: 'pipeline-v1', alarmAt, values: [...values] });
      if (new TextEncoder().encode(result).length > 4 * 1024 * 1024) return Response.json({ error: 'Pipeline archive exceeds bound' }, { status: 503 });
      return new Response(result, { headers: { 'content-type': 'application/json', 'cache-control': 'private, no-store' } });
    } catch { return Response.json({ error: 'Pipeline archive unavailable' }, { status: 503 }); }
  }
  // An already scheduled legacy alarm cannot restart the retired queue.
  async alarm(): Promise<void> { await this.ctx.storage.deleteAlarm(); }
  async webSocketMessage(socket: { close(code: number, reason: string): void }): Promise<void> { socket.close(1008, 'Cloud Pipeline retired'); }
  async webSocketClose(): Promise<void> {}
  async webSocketError(): Promise<void> {}
}
