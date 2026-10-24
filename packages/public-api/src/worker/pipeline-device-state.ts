import type { DurableObjectState, WebSocket as WorkerSocket } from '@cloudflare/workers-types';
import { readPipelineWorkflowHistory } from './pipeline-workflow-history';
import { readMobileStoreObservations, withStoreReviewNotes, type StoreReviewNote } from './pipeline-mobile-stores';
import { PipelineState as PipelineEngine, type PipelineEnv } from './pipeline-state';
import { pipelineRunnerScope, runnerCredentialDigest } from './pipeline-runner-auth';
import { strictObject } from './pipeline-contract';
import { coordinatePackagePublication } from './pipeline-package-publication';
import { PipelineDeviceTransfer, PipelineServiceConflict, deviceAuthorityKey, type DeviceAuthority } from './pipeline-device-transfer';
import { parseDeviceClientFrame, parseDeviceServiceControl, pipelineController, pipelineControllerId, pipelineDeviceFrameLimit,
  verifyDeviceHello, type DeviceServerFrame, type DeviceServiceStatus } from './pipeline-device-protocol';

type ControllerAttachment = { kind: 'pipeline-device-service'; nonce: string; createdAt: number; verified: boolean;
  credential: string; ingress: string; source?: string; epoch?: string | null };
type RunnerAttachment = { scope: 'runner'|'build-runner'; channel: string; credential: string; ingress: string; deviceProxyId?: string };
type Payload = { operation: string; body: Record<string,unknown>; actor?: string };
/** Retains the old object identity and data; a committed move replaces scheduling with forwarding. */
export class PipelineDeviceState {
  private authority: DeviceAuthority = {location:'cloud',revision:0};
  private ready: Promise<void>;
  private authorityAvailable=false;
  private serviceCredential=''; private ingressCredential='';
  private engine?: PipelineEngine;
  private queue: Promise<unknown> = Promise.resolve();
  private background = new Set<Promise<unknown>>();
  private pending = new Map<string,{socket:WorkerSocket;resolve:(response:Response)=>void;timer:ReturnType<typeof setTimeout>}>();
  private transfer: PipelineDeviceTransfer;
  constructor(private ctx: DurableObjectState, private env: PipelineEnv) {
    this.ready=ctx.blockConcurrencyWhile(async()=>{[this.serviceCredential,this.ingressCredential]=await Promise.all([runnerCredentialDigest('Bearer '+(env.PIPELINE_BUILD_TOKEN??'')),runnerCredentialDigest(env.PIPELINE_INGRESS_TOKEN??'')]);await this.reloadAuthority();});
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"type":"ping"}','{"type":"pong"}'));
    this.transfer=new PipelineDeviceTransfer(ctx,()=>this.authority,async value=>{try{await ctx.storage.put(deviceAuthorityKey,value);this.authority=value;}catch(error){this.authorityAvailable=false;try{await this.reloadAuthority();}catch{}throw error;}},
      async id=>{const response=await this.forward({operation:'service-prepare',body:{transferId:id}} as Payload,true);if(!response.ok)return false;const result=await response.json() as {prepared?:boolean;transferId?:string};return result.prepared===true&&result.transferId===id;},
      ()=>this.sourceIdle(),id=>{const socket=this.controller();if(socket)this.send(socket,{type:'transfer',transferId:id});});
  }
  private async reloadAuthority():Promise<void>{
    this.authorityAvailable=false;
    const stored=await this.ctx.storage.get<DeviceAuthority>(deviceAuthorityKey);
    if(stored===undefined){if(this.authority.revision!==0||this.authority.location!=='cloud')throw Error('Original Pipeline authority is missing');this.authority={location:'cloud',revision:0};}
    else{
      if(!stored||!['cloud','moving','device'].includes(stored.location)||!Number.isSafeInteger(stored.revision)||stored.revision<0)throw Error('Original Pipeline authority requires inspection');
      if(stored.location!=='cloud'&&(!stored.transfer||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(stored.transfer.id)||!/^[a-f0-9]{64}$/.test(stored.transfer.manifestHash)||!/^[a-f0-9]{64}$/.test(stored.transfer.chain)||!Array.isArray(stored.transfer.tables)||!stored.transfer.cursor||!Number.isSafeInteger(stored.transfer.cursor.tableIndex)))throw Error('Original Pipeline authority seal is invalid');
      if(stored.location==='device'&&(stored.epoch!==stored.transfer.id||stored.transfer.cursor.tableIndex!==stored.transfer.tables.length))throw Error('Original Pipeline authority commit is invalid');
      this.authority=stored;
    }
    this.authorityAvailable=true;
  }
  private serial<T>(work:()=>Promise<T>):Promise<T> {const run=this.queue.then(work,work);this.queue=run.then(()=>{},()=>{});return run;}
  private legacy():PipelineEngine {
    if(!this.engine){
      const original=this.ctx;
      const filtered=new Proxy(original,{get:(target,key)=>{
        if(key==='getWebSockets')return (tag?:string)=>original.getWebSockets(tag).filter(socket=>!this.isController(socket));
        if(key==='waitUntil')return (work:Promise<unknown>)=>{const pending=Promise.resolve(work);this.background.add(pending);void pending.then(()=>this.background.delete(pending),()=>this.background.delete(pending));original.waitUntil(pending);};
        const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;
      }});
      this.engine=new PipelineEngine(filtered,this.env);
    }
    return this.engine;
  }
  private sourceIdle():boolean {
    this.legacy();
    if(this.background.size)return false;
    return ![...this.ctx.storage.sql.exec("SELECT 1 FROM jobs WHERE state IN ('running','dispatching') LIMIT 1")].length&&
      ![...this.ctx.storage.sql.exec('SELECT 1 FROM feature_leases WHERE expires_at>? LIMIT 1',Date.now())].length;
  }
  private isController(socket:WorkerSocket):boolean {return (socket.deserializeAttachment() as ControllerAttachment|null)?.kind==='pipeline-device-service';}
  private controller():WorkerSocket|undefined {
    return this.ctx.getWebSockets('pipeline-device-service').find(socket=>{const attachment=socket.deserializeAttachment() as ControllerAttachment;return socket.readyState===1&&attachment?.verified&&attachment.credential===this.serviceCredential&&attachment.ingress===this.ingressCredential;});
  }
  private controllerActive():boolean {const socket=this.controller();return Boolean(socket&&this.authority.location==='device'&&(socket.deserializeAttachment() as ControllerAttachment).epoch===this.authority.epoch);}
  private serviceStatus():DeviceServiceStatus {
    const socket=this.controller(),attachment=socket?.deserializeAttachment() as ControllerAttachment|undefined;
    return {location:this.authority.location,deviceId:pipelineControllerId,deviceName:pipelineController.deviceName,connected:Boolean(socket&&(this.authority.location!=='device'||this.controllerActive())),revision:this.authority.revision,
      canMove:this.env.PIPELINE_DEVICE_SERVICE_READY==='1'&&this.authority.location==='cloud'&&Boolean(socket)&&this.sourceIdle(),...(attachment?.source?{source:attachment.source}:{}),
      ...(this.authority.location==='moving'?{transferId:this.authority.transfer.id}:{}),
      ...(!socket?{reason:'The original Pipeline device service is unavailable.'}:this.authority.location==='moving'?{reason:'Moving existing Pipeline state; new work waits for one verified authority.'}:{})};
  }
  private send(socket:WorkerSocket,frame:DeviceServerFrame):void {
    const text=JSON.stringify(frame);if(new TextEncoder().encode(text).length>pipelineDeviceFrameLimit)throw new PipelineServiceConflict('Pipeline device response exceeds bound');socket.send(text);
  }
  private forward(payload:Payload,prepare=false):Promise<Response> {
    const socket=this.controller(),attachment=socket?.deserializeAttachment() as ControllerAttachment|undefined;
    if(!socket||!prepare&&(this.authority.location!=='device'||attachment?.epoch!==this.authority.epoch))return Promise.resolve(Response.json({error:'The original Pipeline device service is unavailable'},{status:503}));
    if(this.pending.size>=8)return Promise.resolve(Response.json({error:'Pipeline device service is busy'},{status:503}));
    const id=crypto.randomUUID();
    return new Promise(resolve=>{
      const timer=setTimeout(()=>{this.pending.delete(id);resolve(Response.json({error:'Pipeline operation outcome is unconfirmed; refresh status before retrying'},{status:504}));},20000);
      this.pending.set(id,{socket,resolve,timer});
      try{this.send(socket,{type:'request',id,...payload} as DeviceServerFrame);}catch{clearTimeout(timer);this.pending.delete(id);resolve(Response.json({error:'Pipeline device transport unavailable'},{status:503}));}
    });
  }
  private async connectController(request:Request):Promise<Response> {
    if(await pipelineRunnerScope(request,this.env)!=='build-runner'||!this.env.PIPELINE_INGRESS_TOKEN||request.headers.get('x-aglit-pipeline-ingress')!==this.env.PIPELINE_INGRESS_TOKEN)return Response.json({error:'Original device authentication required'},{status:401});
    const url=new URL(request.url);
    if(url.searchParams.get('channel')!=='controller'||[...url.searchParams.keys()].some(key=>key!=='channel'))return Response.json({error:'Invalid controller channel'},{status:400});
    for(const old of this.ctx.getWebSockets('pipeline-device-service')){const a=old.deserializeAttachment() as ControllerAttachment;if(!a?.verified&&Date.now()-a.createdAt>60000)old.close(1008,'Expired device challenge');}
    if(this.ctx.getWebSockets('pipeline-device-service').filter(socket=>socket.readyState===1).length>=3)return Response.json({error:'Original device connection limit'},{status:503});
    const pair=new WebSocketPair(),server=pair[1] as unknown as WorkerSocket,nonce=crypto.randomUUID();
    this.ctx.acceptWebSocket(server,['pipeline-device-service']);
    server.serializeAttachment({kind:'pipeline-device-service',nonce,createdAt:Date.now(),verified:false,
      credential:await runnerCredentialDigest(request.headers.get('authorization')!),ingress:await runnerCredentialDigest(request.headers.get('x-aglit-pipeline-ingress')!)} satisfies ControllerAttachment);
    this.send(server,{type:'challenge',version:1,deviceId:pipelineControllerId,nonce});
    return new Response(null,{status:101,webSocket:pair[0]} as ResponseInit);
  }
  private async attachRunner(socket:WorkerSocket):Promise<void> {
    const service=this.controller();if(!service||!this.controllerActive())return;
    const attachment=socket.deserializeAttachment() as RunnerAttachment;
    if(!attachment||!['runner','build-runner'].includes(attachment.scope)||!['builds','commands','inventory'].includes(attachment.channel))return socket.close(1008,'Invalid runner attachment');
    const token=attachment.scope==='build-runner'?this.env.PIPELINE_BUILD_TOKEN:this.env.PIPELINE_RUNNER_TOKEN;
    if(!token||!this.env.PIPELINE_INGRESS_TOKEN||attachment.credential!==await runnerCredentialDigest('Bearer '+token)||attachment.ingress!==await runnerCredentialDigest(this.env.PIPELINE_INGRESS_TOKEN))return socket.close(1008,'Runner authorization changed');
    const socketId=attachment.deviceProxyId??crypto.randomUUID();socket.serializeAttachment({...attachment,deviceProxyId:socketId});
    this.send(service,{type:'runner-open',socketId,scope:attachment.scope,channel:attachment.channel as 'builds'|'commands'|'inventory'});
  }
  private async connectRunner(request:Request):Promise<Response> {
    const scope=await pipelineRunnerScope(request,this.env),url=new URL(request.url),channel=url.searchParams.get('channel');
    if(!scope||request.headers.get('x-aglit-pipeline-ingress')!==this.env.PIPELINE_INGRESS_TOKEN)return Response.json({error:'Runner authentication required'},{status:401});
    if([...url.searchParams.keys()].some(key=>key!=='channel')||!(scope==='build-runner'?channel==='builds':channel==='commands'||channel==='inventory'))return Response.json({error:'Invalid runner channel'},{status:400});
    if(!this.controllerActive())return Response.json({error:'Pipeline device service unavailable'},{status:503});
    const pair=new WebSocketPair(),server=pair[1] as unknown as WorkerSocket;
    this.ctx.acceptWebSocket(server,[scope,channel!]);
    server.serializeAttachment({scope,channel:channel!,credential:await runnerCredentialDigest(request.headers.get('authorization')!),ingress:await runnerCredentialDigest(request.headers.get('x-aglit-pipeline-ingress')!)} satisfies RunnerAttachment);
    await this.attachRunner(server);
    return new Response(null,{status:101,webSocket:pair[0]} as ResponseInit);
  }
  async fetch(request:Request):Promise<Response> {
    await this.ready;
    try{
      if(!this.authorityAvailable)await this.reloadAuthority();
      if(request.headers.get('Upgrade')?.toLowerCase()==='websocket'){
        if(new URL(request.url).searchParams.get('channel')==='controller')return this.connectController(request);
        if(this.authority.location==='device')return this.connectRunner(request);
        if(this.authority.location==='moving')return Response.json({error:'Pipeline state is moving to its original device'},{status:503});
        return await this.serial(()=>this.authority.location==='cloud'?this.legacy().fetch(request):Promise.resolve(Response.json({error:'Pipeline authority changed; reconnect'},{status:503})));
      }
      const payload=await request.json() as Payload;
      strictObject(payload,['operation','body','actor']);
      if((payload.operation==='runner'||payload.operation==='build-runner'||payload.operation==='mac-package-publisher')&&
        typeof payload.body?.action==='string'&&payload.body.action.startsWith('package-publication-')){
        // This new write reservation is central across native builders. It
        // neither initializes nor forwards to the retired device job engine.
        return await this.serial(()=>coordinatePackagePublication(this.ctx.storage,payload.operation,payload.body));
      }
      if(payload.operation==='workflow-history')return await this.serial(async()=>{
        strictObject(payload.body,['packageName']);
        const name=payload.body.packageName;
        if(name!=='desktop-app'&&name!=='host-app'&&name!=='mobile-app')return Response.json({error:'Invalid package scope'},{status:400});
        // Preserved cloud archive only. Never forward to or initialize the retired device engine.
        try{
          const stores=name==='mobile-app'?await readMobileStoreObservations(this.env.SCOPED_REMOTE_DEVICES,async()=>(await this.ctx.storage.get<{mobileStores?:unknown}>('github-source'))?.mobileStores):undefined;
          const notes=name==='mobile-app'?(await Promise.all(['app-store','google-play'].map(store=>this.ctx.storage.get<StoreReviewNote>('mobile-store-review-note-'+store)))).filter((note):note is StoreReviewNote=>Boolean(note)):[];
          return Response.json(readPipelineWorkflowHistory(this.ctx.storage,name,withStoreReviewNotes(stores,notes)));
        }
        catch{return Response.json({error:'Saved cloud archive unavailable'},{status:503});}
      });
      if(payload.operation==='service-status')return await this.serial(async()=>Response.json(this.serviceStatus()));
      if(payload.operation==='service-control')return await this.serial(async()=>{await this.reloadAuthority();const control=parseDeviceServiceControl(payload.body);if(control.action==='move-to-device'&&this.env.PIPELINE_DEVICE_SERVICE_READY!=='1')throw new PipelineServiceConflict('Pipeline device service is not ready for the handoff yet');await this.transfer.control(control,payload.actor);return Response.json(this.serviceStatus());});
      if(this.authority.location==='moving')return Response.json({error:'Pipeline state is moving to its original device'},{status:503});
      const response=await this.serial(async()=>{
        if(this.authority.location==='moving')return Response.json({error:'Pipeline state is moving to its original device'},{status:503});
        if(this.authority.location==='device')return {forward:true} as const;
        return this.legacy().fetch(new Request(request,{body:JSON.stringify(payload)}));
      }).then(result=>'forward' in result?this.forward(payload):result);
      if(payload.operation==='snapshot'&&response.ok){const data=await response.json() as Record<string,unknown>;return Response.json({...data,service:this.serviceStatus()});}
      return response;
    }catch(error){return Response.json({error:error instanceof PipelineServiceConflict?error.message:'Pipeline service unavailable'},{status:error instanceof PipelineServiceConflict?409:503});}
  }
  async webSocketMessage(socket:WorkerSocket,message:string|ArrayBuffer):Promise<void> {
    await this.ready;
    if(!this.authorityAvailable){try{await this.reloadAuthority();}catch{return socket.close(1011,'Original authority requires inspection');}}
    if(!this.isController(socket)){
      if(this.authority.location==='cloud')return this.serial(async()=>{if(this.authority.location==='cloud')await this.legacy().webSocketMessage(socket,message);else socket.close(1012,'Reconnect original Pipeline device');});
      if(this.authority.location==='moving')return socket.close(1012,'Reconnect after Pipeline service move');
      const attachment=socket.deserializeAttachment() as RunnerAttachment;
      if(typeof message!=='string'||new TextEncoder().encode(message).length>128000)return socket.close(1008,'Invalid runner frame');
      if(!attachment.deviceProxyId)await this.attachRunner(socket);
      const current=socket.deserializeAttachment() as RunnerAttachment,service=this.controller();
      if(!service||!current.deviceProxyId)return socket.close(1013,'Pipeline device unavailable');
      this.send(service,{type:'runner-message',socketId:current.deviceProxyId,message});return;
    }
    try{
      if(typeof message!=='string')throw Error('Invalid service frame');
      const frame=parseDeviceClientFrame(message),attachment=socket.deserializeAttachment() as ControllerAttachment;
      if(attachment.credential!==await runnerCredentialDigest('Bearer '+this.env.PIPELINE_BUILD_TOKEN)||attachment.ingress!==await runnerCredentialDigest(this.env.PIPELINE_INGRESS_TOKEN??''))throw Error('Service credentials changed');
      if(!attachment.verified){
        if(frame.type!=='hello'||Date.now()-attachment.createdAt>60000||!await verifyDeviceHello(frame,attachment.nonce))throw Error('Unverified original device');
        if(this.authority.location==='device'&&frame.epoch!==null&&frame.epoch!==this.authority.epoch)throw Error('Original authority changed');
        if(this.authority.location==='cloud'&&frame.epoch!==null)throw Error('Device authority requires inspection');
        for(const old of this.ctx.getWebSockets('pipeline-device-service'))if(old!==socket)old.close(1012,'Original device service reconnected');
        socket.serializeAttachment({...attachment,verified:true,source:frame.source,epoch:null});
        this.send(socket,{type:'ready',location:this.authority.location,epoch:this.authority.location==='device'?this.authority.epoch:null,...(this.authority.location==='moving'?{transferId:this.authority.transfer.id}:{})});
        return;
      }
      if(frame.type==='response'){
        const pending=this.pending.get(frame.id);if(!pending||pending.socket!==socket)return;
        clearTimeout(pending.timer);this.pending.delete(frame.id);pending.resolve(Response.json(frame.body,{status:frame.status}));return;
      }
      if(frame.type==='device-request'){
        let body:Record<string,unknown>,status=200;
        try{body=await this.serial(async()=>{await this.reloadAuthority();return this.transfer.request(frame.body);});}catch(error){status=409;body={error:error instanceof PipelineServiceConflict?error.message:'Pipeline authority requires inspection'};}
        this.send(socket,{type:'device-response',id:frame.id,status,body});return;
      }
      if(frame.type==='activated'){
        if(this.authority.location!=='device'||frame.epoch!==this.authority.epoch||frame.manifestHash!==this.authority.transfer.manifestHash)throw Error('Original device authority seal changed');
        socket.serializeAttachment({...attachment,epoch:frame.epoch});
        for(const runner of this.ctx.getWebSockets().filter(candidate=>!this.isController(candidate)))await this.attachRunner(runner);return;
      }
      if(frame.type==='runner-event'||frame.type==='runner-close'){
        const runner=this.ctx.getWebSockets().find(candidate=>!this.isController(candidate)&&(candidate.deserializeAttachment() as RunnerAttachment)?.deviceProxyId===frame.socketId);
        if(runner){if(frame.type==='runner-event')runner.send(frame.message);else runner.close(frame.code,'Original runner connection closed');}return;
      }
      if(frame.type==='ping')return;
      throw Error('Invalid original service frame');
    }catch{socket.close(1008,'Pipeline device protocol or authority requires inspection');}
  }
  async webSocketClose(socket:WorkerSocket,code:number):Promise<void> {
    if(this.isController(socket)){
      for(const[id,pending]of this.pending)if(pending.socket===socket){clearTimeout(pending.timer);this.pending.delete(id);pending.resolve(Response.json({error:'Pipeline device disconnected; operation outcome is unconfirmed'},{status:503}));}
      return;
    }
    const attachment=socket.deserializeAttachment() as RunnerAttachment,service=this.controller();
    if(attachment?.deviceProxyId&&service)this.send(service,{type:'runner-close',socketId:attachment.deviceProxyId,code:code===1000?1000:1001});
  }
  async webSocketError(socket:WorkerSocket):Promise<void> {socket.close(1011,'Reconnect original Pipeline service');}
  async alarm():Promise<void> {await this.ready;await this.serial(async()=>{if(this.authorityAvailable&&this.authority.location==='cloud')await this.legacy().alarm();});}
}
