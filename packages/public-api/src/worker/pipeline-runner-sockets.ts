import type { DurableObjectState, WebSocket as WorkerWebSocket } from '@cloudflare/workers-types';
import { pipelineRunnerScope, runnerCredentialDigest, type PipelineRunnerScope } from './pipeline-runner-auth';
import type { PipelineEnv } from './pipeline-state';
import { strictObject } from './pipeline-contract';
import {parseNativeDesktopQualification,matchingNativeDesktopPair} from './pipeline-desktop-qualification';
import type { PipelineWakeChannel } from './pipeline-runner-wake';
import type { components } from '@aglit-ai/types/generated/public-api-types';
type Qualification = components['schemas']['PipelineNativeDesktopQualification'];
type Attachment = { scope: PipelineRunnerScope; credential: string; ingress: string; channel: string; qualification?: Qualification };
/** Shared native/cloud runner authentication; no claimed actor or device grants access. */
export async function runnerConnectionAttachment(request: Request, env: PipelineEnv): Promise<Attachment | Response> {
  const scope = await pipelineRunnerScope(request, env);
  const ingress = request.headers.get('x-aglit-pipeline-ingress');
  if (!scope || !env.PIPELINE_INGRESS_TOKEN || ingress !== env.PIPELINE_INGRESS_TOKEN)
    return Response.json({ error: 'Runner authentication required' }, { status: 401 });
  const url = new URL(request.url), channel = url.searchParams.get('channel');
  if (!channel || [...url.searchParams.keys()].some(key => key !== 'channel') ||
      !(scope === 'build-runner' ? channel === 'builds' : channel === 'commands' || channel === 'inventory'))
    return Response.json({ error: 'Invalid runner channel' }, { status: 400 });
  return { scope, channel, credential: await runnerCredentialDigest(request.headers.get('authorization')!),
    ingress: await runnerCredentialDigest(ingress) };
}
/** Metadata-free wakeups and existing strict runner operations over hibernating sockets. */
export class PipelineRunnerSockets {
  private qualifiedMacBuild: Qualification | null = null;
  private qualifiedWindowsBuild: Qualification | null = null;
  private ctx:DurableObjectState;
  private env:PipelineEnv;
  private qualifies:(proof:Qualification,channel:string,ticket?:string)=>boolean;
  constructor(ctx:DurableObjectState,env:PipelineEnv,qualifies:(proof:Qualification,channel:string,ticket?:string)=>boolean){this.ctx=ctx;this.env=env;this.qualifies=qualifies;}
  private attach(server: WorkerWebSocket, attachment: Attachment): void {
    this.ctx.acceptWebSocket(server, [attachment.scope, attachment.channel]);
    server.serializeAttachment(attachment);
    server.send(JSON.stringify({ type: 'wake', nativeDesktopQualification: 1, nativeWindowsDesktopQualification: 2 }));
  }
  async accept(request: Request, server: WorkerWebSocket): Promise<Response | undefined> {
    const attachment = await runnerConnectionAttachment(request, this.env);
    if (attachment instanceof Response) return attachment;
    this.attach(server, attachment);
  }
  async connect(request: Request): Promise<Response> {
    const attachment = await runnerConnectionAttachment(request, this.env);
    if (attachment instanceof Response) return attachment;
    const pair = new WebSocketPair();
    this.attach(pair[1] as unknown as WorkerWebSocket, attachment);
    return new Response(null, { status: 101, webSocket: pair[0] } as ResponseInit);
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
  async nativeMacQualified(): Promise<boolean> {return this.nativeQualified('mac');}
  async nativeWindowsQualified(): Promise<boolean> {return this.nativeQualified('win');}
  private async nativeQualified(platform:'mac'|'win'): Promise<boolean> {
    const proofs: { channel: string; proof: Qualification }[] = [];
    for (const socket of this.ctx.getWebSockets()) {
      const attachment = await this.current(socket), proof = attachment?.qualification;
      if (attachment && proof && proof.platform===platform && Date.now() >= proof.checkedAt && Date.now() - proof.checkedAt < 150000 && this.qualifies(proof, attachment.channel)) proofs.push({channel: attachment.channel, proof});
    }
    if(platform==='mac')this.qualifiedMacBuild=null;
    if(platform==='win')this.qualifiedWindowsBuild=null;
    return proofs.some(a => a.channel === 'builds' && proofs.some(b => b.channel === 'commands' &&
      matchingNativeDesktopPair(a.proof,b.proof) && (platform==='mac'?Boolean(this.qualifiedMacBuild=a.proof):Boolean(this.qualifiedWindowsBuild=a.proof))));
  }
  matchesQualifiedMacBuild(proof: Pick<Qualification,'jobId'|'source'|'pid'|'birthDigest'|'planDigest'>&Partial<Pick<Qualification,'configurationDigest'>>): boolean {
    const actual=this.qualifiedMacBuild;return Boolean(actual&&['jobId','source','pid','birthDigest','planDigest'].every(key=>actual[key as keyof Qualification]===proof[key as keyof typeof proof])&&
      (proof.configurationDigest===undefined||proof.configurationDigest===actual.configurationDigest));
  }
  matchesQualifiedWindowsBuild(proof: Qualification): boolean {
    const actual=this.qualifiedWindowsBuild;return Boolean(actual&&actual.platform==='win'&&proof.platform==='win'&&matchingNativeDesktopPair(actual,proof)&&
      actual.pid===proof.pid&&actual.birthDigest===proof.birthDigest&&actual.planDigest===proof.planDigest);
  }
  matchesQualifiedWindowsBuildReceipt(proof: Pick<Qualification,'jobId'|'source'|'pid'|'birthDigest'|'planDigest'>): boolean {
    const actual=this.qualifiedWindowsBuild;return Boolean(actual&&actual.platform==='win'&&['jobId','source','pid','birthDigest','planDigest'].every(key=>actual[key as keyof Qualification]===proof[key as keyof typeof proof]));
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
      try { socket.send(JSON.stringify({ type: 'wake', nativeDesktopQualification: 1, nativeWindowsDesktopQualification: 2 })); } catch { socket.close(1011, 'Reconnect runner'); }
    }
  }
  async message(socket: WorkerWebSocket, raw: string | ArrayBuffer,
    run: (operation: PipelineRunnerScope, body: unknown, nativeBuild?:Qualification) => Promise<Response>): Promise<void> {
    if (typeof raw !== 'string' || new TextEncoder().encode(raw).length > 128000) { socket.close(1008, 'Invalid runner frame'); return; }
    const attachment = await this.current(socket); if (!attachment) return;
    let id: string | undefined;
    let rejectionReason = 'Invalid runner frame';
    try {
      const frame = JSON.parse(raw);
      if (frame.type === 'native-desktop-qualification') {
        rejectionReason = 'Native qualification shape rejected';
        strictObject(frame, ['type','proof','ticket','serverClock']);
        if(frame.serverClock!==undefined&&frame.serverClock!==1)throw Error('Invalid native server clock capability');
        let qualification:Qualification;
        try {qualification=parseNativeDesktopQualification(frame.proof);}
        catch(error){
          if(error instanceof Error&&['Native qualification timestamp future','Native qualification timestamp expired'].includes(error.message))rejectionReason=error.message;
          throw error;
        }
        if(!['builds','commands'].includes(attachment.channel)||typeof frame.ticket!=='string'||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(frame.ticket))throw Error('Unverified native desktop qualification');
        rejectionReason = 'Native qualification custody rejected';
        if (!this.qualifies(qualification, attachment.channel, frame.ticket)) throw Error('Unverified native desktop qualification');
        socket.serializeAttachment({...attachment, qualification});
        if(frame.serverClock===1)socket.send(JSON.stringify({type:'native-desktop-qualified',qualificationCheckedAt:qualification.checkedAt,serverCheckedAt:Date.now()}));
        return;
      }
      strictObject(frame, ['type','id','body']);
      if (frame.type !== 'request' || typeof frame.id !== 'string' || !/^[a-f0-9-]{36}$/.test(frame.id)) throw Error('Invalid runner request');
      id = frame.id;
      // Keep the authenticated socket's native occurrence outside client input.
      // Legacy HTTP and unqualified/expired sockets retain global fencing.
      const proof=attachment.qualification;
      const nativeBuild=attachment.scope==='build-runner'&&attachment.channel==='builds'&&proof&&
        Date.now()>=proof.checkedAt&&Date.now()-proof.checkedAt<150000&&this.qualifies(proof,'builds')?proof:undefined;
      const result = await run(attachment.scope, frame.body, nativeBuild);
      const body = await result.json();
      socket.send(JSON.stringify({ type: 'response', id, status: result.status, body, serverCheckedAt: Date.now() }));
    } catch {
      if (id) socket.send(JSON.stringify({ type: 'response', id, status: 400, body: { error: 'Invalid runner request' } }));
      else socket.close(1008, rejectionReason);
    }
  }
}
