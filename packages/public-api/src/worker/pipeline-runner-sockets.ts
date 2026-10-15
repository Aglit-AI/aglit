import type { DurableObjectState, WebSocket as WorkerWebSocket } from '@cloudflare/workers-types';
import { pipelineRunnerScope, runnerCredentialDigest, type PipelineRunnerScope } from './pipeline-runner-auth';
import type { PipelineEnv } from './pipeline-state';
import { strictObject } from './pipeline-contract';
import type { PipelineWakeChannel } from './pipeline-runner-wake';
type Attachment = { scope: PipelineRunnerScope; credential: string; ingress: string; channel: string };
/** Metadata-free wakeups and existing strict runner operations over hibernating sockets. */
export class PipelineRunnerSockets {
  constructor(private ctx: DurableObjectState, private env: PipelineEnv) {}
  async connect(request: Request): Promise<Response> {
    const scope = await pipelineRunnerScope(request, this.env);
    const ingress = request.headers.get('x-aglit-pipeline-ingress');
    if (!scope || !this.env.PIPELINE_INGRESS_TOKEN || ingress !== this.env.PIPELINE_INGRESS_TOKEN)
      return Response.json({ error: 'Runner authentication required' }, { status: 401 });
    const url = new URL(request.url), channel = url.searchParams.get('channel');
    if (!channel || [...url.searchParams.keys()].some(key => key !== 'channel') ||
        !(scope === 'build-runner' ? channel === 'builds' : channel === 'commands' || channel === 'inventory'))
      return Response.json({ error: 'Invalid runner channel' }, { status: 400 });
    if (this.ctx.getWebSockets().length >= 16) return new Response('Runner connection limit', { status: 503 });
    const pair = new WebSocketPair();
    const client = pair[0], server = pair[1];
    this.ctx.acceptWebSocket(server as unknown as WorkerWebSocket, [scope, channel]);
    server.serializeAttachment({ scope, channel,
      credential: await runnerCredentialDigest(request.headers.get('authorization')!),
      ingress: await runnerCredentialDigest(ingress),
    } satisfies Attachment);
    server.send(JSON.stringify({ type: 'wake' }));
    return new Response(null, { status: 101, webSocket: client } as ResponseInit);
  }
  private async current(socket: WorkerWebSocket): Promise<Attachment | null> {
    const attachment = socket.deserializeAttachment() as Attachment | null;
    const token = attachment?.scope === 'build-runner' ? this.env.PIPELINE_BUILD_TOKEN : this.env.PIPELINE_RUNNER_TOKEN;
    if (!attachment || !['runner','build-runner'].includes(attachment.scope) || !token || !this.env.PIPELINE_INGRESS_TOKEN ||
        attachment.credential !== await runnerCredentialDigest('Bearer ' + token) ||
        attachment.ingress !== await runnerCredentialDigest(this.env.PIPELINE_INGRESS_TOKEN)) {
      socket.close(1008, 'Runner authorization changed'); return null;
    }
    return attachment;
  }
  async hasBuildRunner(): Promise<boolean> {
    for (const socket of this.ctx.getWebSockets('build-runner')) if (await this.current(socket)) return true;
    return false;
  }
  async notify(channels: Set<PipelineWakeChannel>): Promise<void> {
    if (!channels.size) return;
    for (const socket of this.ctx.getWebSockets()) {
      const attachment = await this.current(socket);
      if (!attachment || !channels.has(attachment.channel as PipelineWakeChannel)) continue;
      try { socket.send(JSON.stringify({ type: 'wake' })); } catch { socket.close(1011, 'Reconnect runner'); }
    }
  }
  async message(socket: WorkerWebSocket, raw: string | ArrayBuffer,
    run: (operation: PipelineRunnerScope, body: unknown) => Promise<Response>): Promise<void> {
    if (typeof raw !== 'string' || new TextEncoder().encode(raw).length > 128000) { socket.close(1008, 'Invalid runner frame'); return; }
    const attachment = await this.current(socket); if (!attachment) return;
    let id: string | undefined;
    try {
      const frame = JSON.parse(raw); strictObject(frame, ['type','id','body']);
      if (frame.type !== 'request' || typeof frame.id !== 'string' || !/^[a-f0-9-]{36}$/.test(frame.id)) throw Error('Invalid runner request');
      id = frame.id;
      const result = await run(attachment.scope, frame.body);
      socket.send(JSON.stringify({ type: 'response', id, status: result.status, body: await result.json() }));
    } catch {
      if (id) socket.send(JSON.stringify({ type: 'response', id, status: 400, body: { error: 'Invalid runner request' } }));
      else socket.close(1008, 'Invalid runner frame');
    }
  }
}
