import type { DurableObjectState, WebSocket as WorkerWebSocket } from '@cloudflare/workers-types';
import { pipelineRunnerScope, runnerCredentialDigest, type PipelineRunnerScope } from './pipeline-runner-auth';
import type { PipelineEnv } from './pipeline-state';
import { strictObject } from './pipeline-contract';
import type { PipelineWakeChannel } from './pipeline-runner-wake';
import type { components } from '@aglit-ai/types/generated/public-api-types';
type Qualification = components['schemas']['PipelineNativeDesktopQualification'];
type Attachment = { scope: PipelineRunnerScope; credential: string; ingress: string; channel: string; qualification?: Qualification };
/** Metadata-free wakeups and existing strict runner operations over hibernating sockets. */
export class PipelineRunnerSockets {
  private qualifiedMacBuild: Qualification | null = null;
  constructor(private ctx: DurableObjectState, private env: PipelineEnv, private qualifies: (proof: Qualification, channel: string, ticket?: string) => boolean) {}
  async connect(request: Request): Promise<Response> {
    const scope = await pipelineRunnerScope(request, this.env);
    const ingress = request.headers.get('x-aglit-pipeline-ingress');
    if (!scope || !this.env.PIPELINE_INGRESS_TOKEN || ingress !== this.env.PIPELINE_INGRESS_TOKEN)
      return Response.json({ error: 'Runner authentication required' }, { status: 401 });
    const url = new URL(request.url), channel = url.searchParams.get('channel');
    if (!channel || [...url.searchParams.keys()].some(key => key !== 'channel') ||
        !(scope === 'build-runner' ? channel === 'builds' : channel === 'commands' || channel === 'inventory'))
      return Response.json({ error: 'Invalid runner channel' }, { status: 400 });
    const pair = new WebSocketPair();
    const client = pair[0], server = pair[1];
    this.ctx.acceptWebSocket(server as unknown as WorkerWebSocket, [scope, channel]);
    server.serializeAttachment({ scope, channel,
      credential: await runnerCredentialDigest(request.headers.get('authorization')!),
      ingress: await runnerCredentialDigest(ingress),
    } satisfies Attachment);
    server.send(JSON.stringify({ type: 'wake', nativeDesktopQualification: 1 }));
    return new Response(null, { status: 101, webSocket: client } as ResponseInit);
  }
  private async current(socket: WorkerWebSocket): Promise<Attachment | null> {
    if (socket.readyState !== 1) return null;
    const attachment = socket.deserializeAttachment() as Attachment | null;
    const token = attachment?.scope === 'build-runner' ? this.env.PIPELINE_BUILD_TOKEN : this.env.PIPELINE_RUNNER_TOKEN;
    if (!attachment || !['runner','build-runner'].includes(attachment.scope) || !token || !this.env.PIPELINE_INGRESS_TOKEN ||
        attachment.credential !== await runnerCredentialDigest('Bearer ' + token) ||
        attachment.ingress !== await runnerCredentialDigest(this.env.PIPELINE_INGRESS_TOKEN)) {
      socket.close(1008, 'Runner authorization changed'); return null;
    }
    return attachment;
  }
  async nativeMacQualified(): Promise<boolean> {
    const proofs: { channel: string; proof: Qualification }[] = [];
    for (const socket of this.ctx.getWebSockets()) {
      const attachment = await this.current(socket), proof = attachment?.qualification;
      if (attachment && proof && Date.now() >= proof.checkedAt && Date.now() - proof.checkedAt < 150000 && this.qualifies(proof, attachment.channel)) proofs.push({channel: attachment.channel, proof});
    }
    this.qualifiedMacBuild=null;
    return proofs.some(a => a.channel === 'builds' && proofs.some(b => b.channel === 'commands' &&
      a.proof.jobId === b.proof.jobId && a.proof.source === b.proof.source && a.proof.configurationDigest === b.proof.configurationDigest && Boolean(this.qualifiedMacBuild=a.proof)));
  }
  matchesQualifiedMacBuild(proof: Pick<Qualification,'jobId'|'source'|'pid'|'birthDigest'|'planDigest'>): boolean {
    const actual=this.qualifiedMacBuild;return Boolean(actual&&['jobId','source','pid','birthDigest','planDigest'].every(key=>actual[key as keyof Qualification]===proof[key as keyof typeof proof]));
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
      try { socket.send(JSON.stringify({ type: 'wake', nativeDesktopQualification: 1 })); } catch { socket.close(1011, 'Reconnect runner'); }
    }
  }
  async message(socket: WorkerWebSocket, raw: string | ArrayBuffer,
    run: (operation: PipelineRunnerScope, body: unknown) => Promise<Response>): Promise<void> {
    if (typeof raw !== 'string' || new TextEncoder().encode(raw).length > 128000) { socket.close(1008, 'Invalid runner frame'); return; }
    const attachment = await this.current(socket); if (!attachment) return;
    let id: string | undefined;
    let rejectionReason = 'Invalid runner frame';
    try {
      const frame = JSON.parse(raw);
      if (frame.type === 'native-desktop-qualification') {
        rejectionReason = 'Native qualification shape rejected';
        strictObject(frame, ['type','proof','ticket']);
        const proof = frame.proof;
        strictObject(proof, ['version','platform','producer','jobId','source','configurationDigest','planDigest','pid','birthDigest','checkedAt']);
        if (proof.version !== 1 || proof.platform !== 'mac' || proof.producer !== 'managed-shell-v1' ||
            typeof proof.jobId !== 'string' || !/^[a-f0-9-]{36}$/.test(proof.jobId) ||
            typeof proof.source !== 'string' || !/^[a-f0-9]{40}$/.test(proof.source) ||
            typeof proof.configurationDigest !== 'string' || !/^[a-f0-9]{64}$/.test(proof.configurationDigest) ||
            typeof proof.planDigest !== 'string' || !/^[a-f0-9]{64}$/.test(proof.planDigest) ||
            typeof proof.birthDigest !== 'string' || !/^[a-f0-9]{64}$/.test(proof.birthDigest) ||
            typeof proof.pid !== 'number' || !Number.isSafeInteger(proof.pid) || proof.pid < 1 ||
            typeof proof.checkedAt !== 'number' || !Number.isSafeInteger(proof.checkedAt) ||
            !['builds','commands'].includes(attachment.channel) || typeof frame.ticket !== 'string' || !/^[a-f0-9-]{36}$/.test(frame.ticket)) throw Error('Unverified native desktop qualification');
        if (proof.checkedAt > Date.now()) { rejectionReason = 'Native qualification timestamp future'; throw Error(rejectionReason); }
        if (Date.now() - proof.checkedAt >= 150000) { rejectionReason = 'Native qualification timestamp expired'; throw Error(rejectionReason); }
        const qualification: Qualification = {
          version: proof.version, platform: proof.platform, producer: proof.producer,
          jobId: proof.jobId, source: proof.source, configurationDigest: proof.configurationDigest,
          planDigest: proof.planDigest, pid: proof.pid, birthDigest: proof.birthDigest, checkedAt: proof.checkedAt,
        };
        rejectionReason = 'Native qualification custody rejected';
        if (!this.qualifies(qualification, attachment.channel, frame.ticket)) throw Error('Unverified native desktop qualification');
        socket.serializeAttachment({...attachment, qualification});
        return;
      }
      strictObject(frame, ['type','id','body']);
      if (frame.type !== 'request' || typeof frame.id !== 'string' || !/^[a-f0-9-]{36}$/.test(frame.id)) throw Error('Invalid runner request');
      id = frame.id;
      const result = await run(attachment.scope, frame.body);
      socket.send(JSON.stringify({ type: 'response', id, status: result.status, body: await result.json() }));
    } catch {
      if (id) socket.send(JSON.stringify({ type: 'response', id, status: 400, body: { error: 'Invalid runner request' } }));
      else socket.close(1008, rejectionReason);
    }
  }
}
