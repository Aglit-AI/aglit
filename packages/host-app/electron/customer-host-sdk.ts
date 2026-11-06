import {randomUUID} from 'node:crypto';
import { authenticateAnywhereAccessChange } from '../../host-setup-shared/src/native/anywhere-access-authentication';
import { ANYWHERE_ACCESS_APPROVAL_HEADER, createAnywhereAccessApproval } from '../../host-setup-shared/src/native/anywhere-access-approval';
import {createCustomerHostChatReadObserver} from './customer-host-chat-read-observer';
import type {CustomerHostConnectionState,CustomerHostMediaReadScope} from '../../host-setup-shared/src/contracts/customer-host-sdk';
import {createCustomerHostChatReadOwner} from './customer-host-chat-read';
import type {CustomerHostBridgeIdentity} from '../../host-setup-shared/src/contracts/customer-host-bridge-audit';
import type {Socket} from 'node:net';
import {parseCustomerHostDiagnosticBinding} from '../../host-setup-shared/src/contracts/customer-host-diagnostic-binding';
import type {CustomerHostControlTransport} from '../../host-setup-shared/src/contracts/customer-host-bridge-audit';
import type {createCustomerHostBridgeAudit} from './customer-host-bridge-audit';
import { createCustomerHostVoiceSocket } from './customer-host-voice-socket';
import http from 'node:http';
import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import { customerHostOperation } from '../src/managed-viewer-route-policy';
import { CUSTOMER_HOST_CONSOLE_ORIGIN } from '../../host-setup-shared/src/contracts/customer-host-console';
import { installedCustomerDevelopmentGuestBaseline } from './customer-development-guest-baseline';
import {getMacDevelopmentSourceCapability} from './customer-mac-development-capability';
import type { CustomerHostRequest, CustomerHostStreamEvent } from '../../host-setup-shared/src/contracts/customer-host-sdk';

import type {CustomerHostProductConnection} from './customer-host-product-connection';
export type {CustomerHostProductConnection} from './customer-host-product-connection';
const channel='customer-host-sdk-v1',events='customer-host-sdk-stream-v1';
const visibleHeaders=(headers:http.IncomingHttpHeaders)=>Object.fromEntries(['content-type','cache-control'].flatMap(key=>typeof headers[key]==='string'?[[key,headers[key]]]:[]));
function parse(input:unknown):CustomerHostRequest {
  if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('Closed native request required');
  const value=input as Record<string,unknown>;
  if(Object.keys(value).some(key=>!['version','operationId','pathParams','query','body','diagnosticBinding','chatRead'].includes(key))||value.version!==1||typeof value.operationId!=='string'||value.operationId.length>256)throw new Error('Closed native request required');
  for(const key of ['pathParams','query']){
    const entry=value[key];if(!entry||typeof entry!=='object'||Array.isArray(entry)||Object.keys(entry).length>100)throw new Error('Closed native request parameters required');
    for(const [name,item]of Object.entries(entry))if(!name||name.length>128||/[\u0000-\u001f\u007f]/.test(name)||!(typeof item==='string'&&item.length<=16384||key==='query'&&Array.isArray(item)&&item.length<=100&&item.every(v=>typeof v==='string'&&v.length<=16384)))throw new Error('Invalid native request parameters');
  }
  if(value.chatRead!==undefined&&(value.chatRead!==true||value.operationId!=='getChat'||value.body!==undefined||value.diagnosticBinding!==undefined))throw Error('Protected native getChat required');
  if(value.diagnosticBinding!==undefined)parseCustomerHostDiagnosticBinding(value.diagnosticBinding);
  customerHostOperation(value.operationId,value.pathParams as Record<string,string>);
  return value as CustomerHostRequest;
}
export function mountCustomerHostSdk(deps:{profile:string;window:()=>BrowserWindow;assertOwner:()=>Promise<void>;connection:()=>Promise<CustomerHostProductConnection|null>;state:()=>CustomerHostConnectionState['state'];currentConnection:()=>CustomerHostProductConnection|null;active?:()=>boolean;recover?:()=>Promise<void>;connect?:()=>Promise<void>;identity?:(connection:object)=>Promise<CustomerHostBridgeIdentity>;audit?:ReturnType<typeof createCustomerHostBridgeAudit>;observeResponse?:(method:string,route:string,status:number,bytes:Buffer)=>void}) {
  let closed=false,updateReserved=false,revocationEpoch=0;
  const signedMacSource=getMacDevelopmentSourceCapability();
  const chatObservations=createCustomerHostChatReadObserver(deps.profile);
  const checkpoint=(stage:'observer-start'|'capability-query'|'scope-query',facts:{supportReply?:boolean;scopePresent?:boolean}={})=>{try{const observation=chatObservations.begin();observation.mark(stage,'none',facts);observation.finish();}catch{/* Passive health/checkpoint failure cannot change an IPC reply. */}};
  checkpoint('observer-start');
  type FrameEvent={sender:Electron.WebContents;senderFrame:Electron.WebFrameMain|null};
  type FrameBinding={origin:string;connection?:CustomerHostProductConnection;url?:string;token?:string};
  const frameBindings=new WeakMap<object,FrameBinding>();
  type FrameDenial='closed'|'update-reserved'|'inactive'|'window-gone'|'sender-gone'|'wrong-window'|'missing-frame'|'not-main-frame'|'document-origin-changed'|'guest-absent'|'guest-not-ready'|'guest-not-live'|'development-baseline-missing'|'relay-endpoint-invalid'|'relay-origin-mismatch'|'relay-token-invalid'|'binding-changed'|'inspection-failed';
  const frameDenials=new Map<FrameDenial,number>();
  const denyFrame=(reason:FrameDenial):false=>{
    try{
      if(getMacDevelopmentSourceCapability()){
        const now=Date.now(),previous=frameDenials.get(reason);
        if(previous===undefined||now-previous>=30000){frameDenials.set(reason,now);console.error(JSON.stringify({kind:'aglit-source-host-frame-denied-v1',reason}));}
      }
    }catch{/* Diagnostics cannot admit a frame or change its denial. */}
    return false;
  };
  const ownsFrame=(event:FrameEvent,standbyRead=false)=>{
    const window=deps.window();
    if(closed)return denyFrame('closed');
    if(updateReserved)return denyFrame('update-reserved');
    if(deps.active?.()===false&&!standbyRead)return denyFrame('inactive');
    if(window.isDestroyed())return denyFrame('window-gone');
    if(event.sender.isDestroyed())return denyFrame('sender-gone');
    if(event.sender!==window.webContents)return denyFrame('wrong-window');
    if(!event.senderFrame)return denyFrame('missing-frame');
    if(event.senderFrame!==event.sender.mainFrame)return denyFrame('not-main-frame');
    try{
      const origin=new URL(event.senderFrame.url).origin;
      if(new URL(event.sender.getURL()).origin!==origin)return denyFrame('document-origin-changed');
      let binding:FrameBinding={origin};
      if(origin!==CUSTOMER_HOST_CONSOLE_ORIGIN){
        // Only an authenticated, exact-profile Apple Development MAS package
        // may show its sealed guest UI through the original main-owned relay.
        const connection=deps.currentConnection();
        if(!connection)return denyFrame('guest-absent');
        if(deps.state()!=='ready')return denyFrame('guest-not-ready');
        if(connection.isLive?.()!==true)return denyFrame('guest-not-live');
        // The sealed source Host admits the official native guest baseline.
        // Legacy development archives are a separate retained admission path;
        // their presence is not required by this genuine source capability.
        if(!(signedMacSource&&getMacDevelopmentSourceCapability()===signedMacSource)&&
          !installedCustomerDevelopmentGuestBaseline())return denyFrame('development-baseline-missing');
        const endpoint=new URL(connection.url);
        if(endpoint.protocol!=='http:'||endpoint.hostname!=='127.0.0.1'||!endpoint.port||endpoint.username||endpoint.password||endpoint.pathname!=='/'||endpoint.search||endpoint.hash)return denyFrame('relay-endpoint-invalid');
        if(endpoint.origin!==origin)return denyFrame('relay-origin-mismatch');
        if(!/^[a-f0-9]{64}$/.test(connection.token))return denyFrame('relay-token-invalid');
        binding={origin,connection,url:connection.url,token:connection.token};
      }
      const held=frameBindings.get(event);
      if(held&&(held.origin!==binding.origin||held.connection!==binding.connection||held.url!==binding.url||held.token!==binding.token))return denyFrame('binding-changed');
      if(!held)frameBindings.set(event,binding);
      return true;
    }catch{return denyFrame('inspection-failed');}
  };
  let chatConnection:CustomerHostProductConnection|null=null;
  let mediaEpoch=0;
  let mediaBinding:{connection:CustomerHostProductConnection;url:string;token:string;namespace:string;unsubscribe:()=>void}|undefined;
  const invalidateMedia=()=>{
    const previous=mediaBinding;mediaBinding=undefined;mediaEpoch++;
    try{previous?.unsubscribe();}catch{/* Revocation cannot depend on observer cleanup. */}
    try{const window=deps.window();if(!window.isDestroyed()&&!window.webContents.isDestroyed())
      window.webContents.send('customer-host-media-read:invalidated');}catch{/* A destroyed frame cannot retain this scope. */}
  };
  const readMediaScope=(event:Electron.IpcMainEvent)=>{
    let reply:CustomerHostMediaReadScope|null=null;
    try{
      if(!ownsFrame(event))return;
      const connection=deps.currentConnection();
      if(deps.state()!=='ready'||!connection?.isLive?.()||!connection.onInvalidated){if(mediaBinding)invalidateMedia();return;}
      if(mediaBinding&&(mediaBinding.connection!==connection||mediaBinding.url!==connection.url||mediaBinding.token!==connection.token))invalidateMedia();
      if(!mediaBinding){
        const binding={connection,url:connection.url,token:connection.token,namespace:randomUUID(),unsubscribe:()=>{}};
        mediaBinding=binding;
        const unsubscribe=connection.onInvalidated(()=>{if(mediaBinding===binding)invalidateMedia();});
        binding.unsubscribe=unsubscribe;
        if(mediaBinding!==binding){unsubscribe();return;}
      }
      // Recheck the actual selected lease, not renderer IDs or a copied token.
      const binding=mediaBinding;
      if(!ownsFrame(event)||deps.state()!=='ready'||deps.currentConnection()!==binding.connection||
        !binding.connection.isLive?.()||binding.url!==binding.connection.url||binding.token!==binding.connection.token){invalidateMedia();return;}
      reply={kind:'customer-host-media',namespace:binding.namespace,epoch:mediaEpoch};
    }catch{if(mediaBinding)invalidateMedia();}
    // Electron sends the synchronous reply on assignment, including null.
    finally{event.returnValue=reply;}
  };
  ipcMain.on('customer-host-media-read:scope',readMediaScope);
  const chatOwner=createCustomerHostChatReadOwner({
    current:connection=>!closed&&chatConnection===connection&&deps.currentConnection()===connection&&deps.state()==='ready',
    identity:async connection=>{await deps.assertOwner();if(!deps.identity||await deps.connection()!==connection)throw Error('Original enrolled connection required');return deps.identity(connection);},
    invalidated:()=>{const window=deps.window();if(!window.isDestroyed()&&!window.webContents.isDestroyed())window.webContents.send('customer-host-chat-read:invalidated');},
  });
  const readChatScope=(event:Electron.IpcMainEvent)=>{const scope=ownsFrame(event)?chatOwner.snapshot():null;event.returnValue=scope;checkpoint('scope-query',{scopePresent:scope!==null});};
  ipcMain.on('customer-host-chat-read:scope',readChatScope);
  // Capability chooses protected request intent; a true reply never authorizes paint.
  const supportsChatRead=(event:Electron.IpcMainEvent)=>{const connection=deps.currentConnection();const supported=ownsFrame(event)&&Boolean(deps.identity&&connection?.isLive&&connection.onInvalidated);event.returnValue=supported;checkpoint('capability-query',{supportReply:supported});};
  ipcMain.on('customer-host-chat-read:supported',supportsChatRead);
  const pending=new Set<http.ClientRequest>();
  const admissions=new Set<symbol>();
  // Startup fanout must wait for a short HTTP slot instead of dropping controls.
  // Keep at most 16 active requests and 32 queued; SSE retains its own limit of eight.
  let activeRequests=0;
  const requestWaiters=new Set<{resolve(release:()=>void):void;reject(error:Error):void}>();
  const requestRelease=()=>{
    let released=false;
    return()=>{
      if(released)return;released=true;activeRequests--;
      const next=requestWaiters.values().next().value;
      if(next){requestWaiters.delete(next);activeRequests++;next.resolve(requestRelease());}
    };
  };
  const acquireRequest=():Promise<()=>void>=>{
    if(activeRequests<16){activeRequests++;return Promise.resolve(requestRelease());}
    if(requestWaiters.size>=32)return Promise.reject(Error('Native product requests busy'));
    return new Promise((resolve,reject)=>requestWaiters.add({resolve,reject}));
  };
  type SocketEpoch={id:string;socket:Socket;connected:boolean;closed:boolean};
  type DiagnosticTransport={connection:CustomerHostProductConnection;agent:http.Agent;epochs:Map<Socket,SocketEpoch>};
  const transports=new WeakMap<object,DiagnosticTransport>(),ownedTransports=new Set<DiagnosticTransport>();
  let diagnosticInFlight=0,transportMaintenance=false;
  function transport(connection:CustomerHostProductConnection){let value=transports.get(connection);if(!value){value={connection,agent:new http.Agent({keepAlive:true,maxSockets:1,maxFreeSockets:1}),epochs:new Map()};transports.set(connection,value);ownedTransports.add(value);}return value;}
  async function reconnect(value:DiagnosticTransport){
    if(pending.size||streams.size||diagnosticInFlight||admissions.size>1||transportMaintenance)throw Error('Preserve in-flight native work before reconnect');
    const old=[...value.epochs.values()].filter(e=>e.connected);if(!old.length)throw Error('Original live host control transport required');
    transportMaintenance=true;const previous=old[old.length-1];
    try{if(!previous.closed)await new Promise<void>((resolve,reject)=>{const timer=setTimeout(()=>{previous.socket.removeListener('close',closed);reject(Error('Original host control close unconfirmed'));},2000);const closed=()=>{clearTimeout(timer);resolve();};previous.socket.once('close',closed);value.agent.destroy();});else value.agent.destroy();if(!previous.closed)throw Error('Original host control close unconfirmed');value.agent=new http.Agent({keepAlive:true,maxSockets:1,maxFreeSockets:1});return previous;}
    catch(error){transportMaintenance=false;throw error;}
  }

  const streams=new Map<string,{request:http.ClientRequest;frame:Electron.WebFrameMain;timer:ReturnType<typeof setInterval>}>();
  const assertSender=async(event:IpcMainInvokeEvent,standbyRead=false)=>{
    if(!ownsFrame(event,standbyRead))throw new Error('Native Console main frame required');
    await deps.assertOwner();
    if(!ownsFrame(event,standbyRead))throw new Error('Native Console changed');
  };
  let voiceOwner:IpcMainInvokeEvent|undefined;
  const voice=createCustomerHostVoiceSocket({connection:deps.connection,assertCurrent:async()=>{if(!voiceOwner)throw new Error('Original voice frame required');await assertSender(voiceOwner);},
    send:(id,event)=>{const owner=voiceOwner;if(owner&&ownsFrame(owner))owner.sender.send('customer-host-sdk-voice-v1',{id,...event});}});
  const stop=(id:string)=>{const live=streams.get(id);if(!live)return;streams.delete(id);clearInterval(live.timer);live.request.destroy();pending.delete(live.request);};
  const prepare=async(event:IpcMainInvokeEvent,input:unknown)=>{
    await assertSender(event);const value=parse(input),operation=customerHostOperation(value.operationId,value.pathParams),connection=await deps.connection();await assertSender(event);
    if(!connection)throw new Error('Mini computer connection unavailable');
    if(frameBindings.get(event)?.connection&&frameBindings.get(event)!.connection!==connection)throw Error('Original development guest connection changed');
    const endpoint=new URL(connection.url);
    if(endpoint.protocol!=='http:'||endpoint.hostname!=='127.0.0.1'||!endpoint.port||endpoint.username||endpoint.password||endpoint.pathname!=='/'||endpoint.search||endpoint.hash||!/^[a-f0-9]{64}$/.test(connection.token))throw new Error('Private native connection required');
    const target=new URL(operation.path,endpoint);for(const [key,item]of Object.entries(value.query))for(const entry of Array.isArray(item)?item:[item])target.searchParams.append(key,entry);
    // Leave transport headroom for this JSON long-poll; ordinary web callers
    // retain the canonical server limit and shorter native waits stay shorter.
    if(value.operationId==='getRemoteDesktopWebRtcEvents'&&Object.hasOwn(value.query,'waitMs')){
      const wait=value.query.waitMs;
      if(typeof wait!=='string'||!/^(?:0|[1-9][0-9]{0,4})$/.test(wait)||Number(wait)>30000)throw Error('Bounded signaling wait required');
      target.searchParams.set('waitMs',String(Math.min(15000,Number(wait))));
    }
    if(target.href.length>65536)throw new Error('Bounded native query required');
    const body=value.body===undefined?undefined:JSON.stringify(value.body);
    if(body!==undefined&&(operation.method==='GET'||operation.method==='HEAD'||Buffer.byteLength(body)>1048576))throw new Error('Bounded native operation body required');
    return {operation,connection,target,body};
  };
  ipcMain.handle(channel,async(event,input:unknown)=>{
    if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('Closed native action required');
    const action=input as Record<string,unknown>;
    if(Object.keys(action).some(key=>!['action','request','id','query','frame','diagnosticBinding'].includes(key)))throw new Error('Closed native action required');
    const observedRequest=action.request as CustomerHostRequest|undefined;
    let observation:ReturnType<typeof chatObservations.begin>|undefined;
    try{if(['request','open-stream'].includes(action.action as string)&&observedRequest&&typeof observedRequest==='object'&&!Array.isArray(observedRequest)&&observedRequest.operationId==='getChat')observation=chatObservations.begin();}catch{/* Observation failure cannot replace the sender/admission result. */}
    observation?.mark('ingress','none',{protectedIntent:observedRequest?.chatRead===true,streaming:action.action==='open-stream',pendingCount:Math.min(16,pending.size),streamCount:Math.min(8,streams.size),admissionCount:Math.min(16,admissions.size)});
    const standbyRead=action.action==='state'&&Object.keys(action).length===1;
    const checkSender=()=>{if(!observation)return assertSender(event,standbyRead);observation.mark('sender-check');return assertSender(event,standbyRead).then(()=>{observation.mark('sender-ready');},error=>{observation.mark('sender-check','sender-rejected');throw error;});};
    try{
    await checkSender();
    if(action.action==='connect'){
      if(Object.keys(action).length!==1||!deps.connect||deps.state()!=='disconnected')throw Error('Original disconnected managed viewer required');
      await deps.connect();await assertSender(event);
      return;
    }
    if(['open-voice','send-voice','close-voice'].includes(action.action as string)){
      if(typeof action.id!=='string'||!/^[A-Za-z0-9-]{16,64}$/.test(action.id)||Object.keys(action).length!==(action.action==='close-voice'?2:3))throw new Error('Closed native voice action required');
      if(voiceOwner && voiceOwner.senderFrame!==event.senderFrame)throw new Error('Original voice frame required');
      if(action.action==='open-voice'){if(!('query'in action)||!action.query||typeof action.query!=='object'||Array.isArray(action.query)||typeof (action.query as Record<string,unknown>).employeeId!=='string'||'frame'in action||'request'in action)throw new Error('Closed voice query required');voiceOwner=event;await voice.open(action.id,action.query);return;}
      if(action.action==='send-voice'){if(!('frame'in action)||'query'in action||'request'in action)throw new Error('Closed voice frame required');await voice.send(action.id,action.frame);return;}
      voice.close(action.id);return;
    }
    if(action.action==='state'&&Object.keys(action).length===(action.diagnosticBinding===undefined?1:2)){
      if(action.diagnosticBinding===undefined&&deps.recover&&deps.active?.()!==false){await deps.recover();await assertSender(event);}
      if(action.diagnosticBinding!==undefined){const binding=parseCustomerHostDiagnosticBinding(action.diagnosticBinding),connection=await deps.connection();if(!connection||!deps.audit)throw Error('Original managed connection unavailable');await deps.audit.inspect(binding,connection);await assertSender(event);if(await deps.connection()!==connection)throw Error('Original connection changed');}
      return{version:1,state:deps.state(),...(action.diagnosticBinding!==undefined&&deps.audit?{capabilities:{diagnosticBinding:1,controlTransportEpoch:1}}:{}),...(action.diagnosticBinding!==undefined?{diagnosticTargetReady:true}:{})};
    }
    if(action.action==='close-stream'&&Object.keys(action).length===2&&typeof action.id==='string'&&/^[a-zA-Z0-9-]{16,64}$/.test(action.id)){const stream=streams.get(action.id);if(stream&&stream.frame!==event.senderFrame)throw new Error('Original stream frame required');stop(action.id);return;}
    if(!['request','open-stream'].includes(action.action as string)||Object.keys(action).length!==(action.action==='request'?2:3))throw new Error('Closed native action required');
    const streaming=action.action==='open-stream';
    observation?.mark('admission-check');
    if(streaming&&(typeof action.id!=='string'||!/^[a-zA-Z0-9-]{16,64}$/.test(action.id)||streams.has(action.id)||streams.size>=8))throw new Error('Bounded native stream required');
    if(transportMaintenance)throw Error('Original host control reconnect in progress');
    const admission=Symbol();admissions.add(admission);observation?.mark('admitted');
    const originalConnection=deps.currentConnection();
    let releaseRequest:(()=>void)|undefined;
    observation?.mark('prepare');try{
    if(!streaming){
      releaseRequest=await acquireRequest();await checkSender();
      if(deps.currentConnection()!==originalConnection)throw Error('Original native connection changed while queued');
    }
    const prepared=await prepare(event,action.request),id=action.id as string;observation?.mark('prepared');
    let osApproval: string | undefined;
    if ((action.request as CustomerHostRequest).operationId === 'updateAnywhereAccess') {
      if (streaming || prepared.operation.method !== 'PUT' || !prepared.body) throw Error('Closed local settings mutation required');
      const body = JSON.parse(prepared.body);
      await authenticateAnywhereAccessChange(deps.window(), body);
      await checkSender();
      if (deps.currentConnection() !== prepared.connection || !prepared.connection.isLive?.())
        throw Error('Original VM connection changed during OS authentication');
      osApproval = createAnywhereAccessApproval(prepared.connection.token, body);
    }
    const protectedChat=(action.request as CustomerHostRequest).chatRead===true;
    if(protectedChat&&streaming)throw Error('Protected native getChat cannot stream');
    let chatTicket:Awaited<ReturnType<typeof chatOwner.begin>>|undefined;
    if(protectedChat&&deps.identity&&prepared.connection.isLive&&prepared.connection.onInvalidated){chatConnection=prepared.connection;observation?.mark('ticket-begin');chatTicket=await chatOwner.begin(prepared.connection,observation);observation?.mark('ticket-ready');await checkSender();}
    const diagnostic=(action.request as CustomerHostRequest).diagnosticBinding;
    if(diagnostic&&(streaming||!deps.audit))throw Error('Audited native request required');
    const auditTicket=!streaming?await deps.audit?.begin(action.request as CustomerHostRequest,prepared.connection):undefined;
    const diagnosticTransport=auditTicket?transport(prepared.connection):undefined;
    const previous=diagnostic?.reconnect&&diagnosticTransport?await reconnect(diagnosticTransport):undefined;

    if(auditTicket){try{await assertSender(event);if(await deps.connection()!==prepared.connection)throw Error('Original native connection changed');await assertSender(event);}catch(error){transportMaintenance=false;throw error;}}
    if(streaming&&(streams.has(id)||streams.size>=8)){transportMaintenance=false;throw new Error('Native product transport busy');}
    if(auditTicket)diagnosticInFlight++;
    if(streaming&&prepared.operation.method!=='GET' && !(prepared.operation.method==='POST' &&
      ['providerStreamPublic','streamTerminalSessionPublicPost'].includes((action.request as CustomerHostRequest).operationId)))throw new Error('Declared native event stream required');
    if(streaming && (action.request as CustomerHostRequest).operationId==='streamTerminalSessionPublicPost' && prepared.body!==undefined)throw new Error('Empty terminal stream body required');
    const nativeVideo=streaming && (action.request as CustomerHostRequest).operationId==='getRegisteredDeviceWebRtcVideo';
    return await new Promise((resolve,reject)=>{
      const startedAt=performance.now();let headersReceived=false;
      let settled=false,failed=false,total=0,delivery=Promise.resolve();const chunks:Buffer[]=[];
      const send=(value:CustomerHostStreamEvent)=>{if(ownsFrame(event))event.sender.send(events,{id,...value});else stop(id);};
      const fail=(reason:'request-error'|'response-error'|'request-timeout'|'response-limit'|'post-response-failed'='post-response-failed')=>{if(failed||streaming&&settled&&!streams.has(id))return;observation?.mark('failed',reason,{bodyBytes:total});console.warn(JSON.stringify({kind:'aglit-native-product-request-failed-v1',operationId:(action.request as CustomerHostRequest).operationId,reason,...(reason==='request-timeout'?{elapsedMs:Math.max(0,Math.round(performance.now()-startedAt)),headersReceived}:{})}));failed=true;pending.delete(request);request.destroy();if(streaming){send({type:'error'});stop(id);}else for(const chunk of chunks)chunk.fill(0);if(!settled){settled=true;reject(new Error('Native product request unavailable'));}};
      let socketEpoch:SocketEpoch|undefined;
      const request=http.request(prepared.target,{...(diagnosticTransport?{agent:diagnosticTransport.agent}:{}),method:prepared.operation.method,headers:{'x-aglit-local-guest-token':prepared.connection.token,...(osApproval?{[ANYWHERE_ACCESS_APPROVAL_HEADER]:osApproval}:{}),...(prepared.body!==undefined?{'content-type':'application/json','content-length':Buffer.byteLength(prepared.body)}:{}),...(streaming?{accept:'text/event-stream'}:{})}},response=>{
        headersReceived=true;
        observation?.mark('http-headers','none',{status:response.statusCode});
        void checkSender().then(()=>{
          if(streaming && !(nativeVideo
            ? String(response.headers['content-type']??'').toLowerCase()==='application/octet-stream'
            : String(response.headers['content-type']??'').toLowerCase().startsWith('text/event-stream')))throw new Error('Declared native stream content required');
          // Keep the header deadline, then let admitted streams remain idle.
          // The native five-second custody check still revokes changed peers.
          if(streaming){request.setTimeout(0);send({type:'open',status:response.statusCode??502,headers:visibleHeaders(response.headers)});settled=true;resolve(undefined);}
          response.on('data',(chunk:Buffer)=>{
            total+=chunk.length;
            if(total>(streaming?67108864:8388608)||!streaming&&chunk.length>8388608){request.destroy();fail('response-limit');return;}
            if(streaming){
              response.pause();const bytes=Buffer.from(chunk);
              delivery=delivery.then(async()=>{await assertSender(event);const current=await deps.connection();
                if(current?.url!==prepared.connection.url||current.token!==prepared.connection.token||!streams.has(id))throw new Error('Native stream changed');
                for(let offset=0;offset<bytes.length;offset+=49152)send({type:'data',bytesBase64:bytes.subarray(offset,offset+49152).toString('base64')});
              }).then(()=>{bytes.fill(0);response.resume();}).catch(()=>{bytes.fill(0);fail();});
            }
            else chunks.push(Buffer.from(chunk));
          });
          response.once('end',()=>{observation?.mark('http-end','none',{status:response.statusCode,bodyBytes:total});pending.delete(request);if(streaming){void delivery.then(()=>{if(streams.has(id)){send({type:'end'});stop(id);}});}else if(!settled){void checkSender().then(async()=>{if(settled)return;const bytes=Buffer.concat(chunks);try{if(auditTicket){if(typeof response.statusCode!=='number')throw Error('Actual native response status required');if(!socketEpoch?.connected||previous&&(!previous.closed||previous.id===socketEpoch.id))throw Error('Actual host control transport outcome required');const observed:CustomerHostControlTransport={kind:'authenticated-product-http',connectionId:socketEpoch.id,previousConnectionId:previous?.id??null,reconnected:Boolean(previous),previousClosed:previous?.closed??false};await deps.audit!.complete(auditTicket,response.statusCode,bytes,observed);await assertSender(event);if(await deps.connection()!==prepared.connection)throw Error('Original native connection changed');await assertSender(event);}if(settled)return;
        try{if(deps.currentConnection()===prepared.connection)deps.observeResponse?.(prepared.operation.method,prepared.target.pathname,response.statusCode??502,bytes);}catch{/* Passive evidence cannot authorize or interrupt the product request. */}
        let protectedResult:Awaited<ReturnType<typeof chatOwner.complete>>=null;
        if(chatTicket){const original=action.request as CustomerHostRequest;const single=(key:string)=>{const value=original.query[key];if(value!==undefined&&typeof value!=='string')throw Error('Single protected chat scope required');return value;};
          observation?.mark('complete');protectedResult=await chatOwner.complete(chatTicket,{sessionId:original.pathParams.sessionId,employeeId:single('employeeId'),deviceId:single('deviceId')},response.statusCode??502,bytes,observation);await checkSender();
          const current=chatOwner.snapshot();observation?.mark('scope-check',!current||current.epoch!==chatTicket.scope.epoch||current.namespace!==chatTicket.scope.namespace?'scope-changed':'none',{sameEpoch:current?.epoch===chatTicket.scope.epoch,sameNamespace:current?.namespace===chatTicket.scope.namespace});if(!current||current.epoch!==chatTicket.scope.epoch||current.namespace!==chatTicket.scope.namespace)throw Error('Original native chat scope changed');}
        if(settled){protectedResult?.bytes.fill(0);return;}settled=true;
        try{observation?.mark('ipc-result','none',{status:response.statusCode,bodyBytes:bytes.length});resolve({status:response.statusCode??502,headers:visibleHeaders(response.headers),bodyBase64:(protectedResult?.bytes??bytes).toString('base64'),...(protectedResult?{chatReadReceipt:protectedResult.receipt}:{})});}finally{protectedResult?.bytes.fill(0);}}finally{bytes.fill(0);for(const chunk of chunks)chunk.fill(0);}}).catch(()=>fail());}});
          response.once('error',()=>fail('response-error'));
        }).catch(()=>{response.destroy();fail();});
      });
      if(diagnosticTransport)request.once('socket',socket=>{
        let epoch=diagnosticTransport.epochs.get(socket);if(!epoch){epoch={id:randomUUID(),socket,connected:false,closed:false};diagnosticTransport.epochs.set(socket,epoch);const held=epoch;socket.once('close',()=>{held.closed=true;if(diagnosticTransport.epochs.size>64)for(const [key,item]of diagnosticTransport.epochs){if(item.closed&&key!==socket){diagnosticTransport.epochs.delete(key);break;}}});const connected=()=>{if(socket.remoteAddress!=='127.0.0.1'||socket.remotePort!==Number(prepared.target.port)){fail();return;}held.connected=true;};if(socket.connecting)socket.once('connect',connected);else connected();}socketEpoch=epoch;
      });
      pending.add(request);request.once('error',(error:NodeJS.ErrnoException)=>{const code=['ECONNRESET','ECONNREFUSED','EPIPE','ETIMEDOUT','ENOBUFS'].includes(error.code??'')?error.code:'unclassified';console.warn(JSON.stringify({kind:'aglit-native-product-request-error-v1',operationId:(action.request as CustomerHostRequest).operationId,code,elapsedMs:Math.max(0,Math.round(performance.now()-startedAt)),headersReceived}));fail('request-error');});request.setTimeout(streaming?60000:30000,()=>{request.destroy();fail('request-timeout');});
      if(streaming){const timer=setInterval(()=>{void assertSender(event).then(()=>deps.connection()).then(connection=>{if(connection?.url!==prepared.connection.url||connection.token!==prepared.connection.token)throw new Error();}).catch(()=>{send({type:'error'});stop(id);});},5000);streams.set(id,{request,frame:event.senderFrame!,timer});}
      if(prepared.body!==undefined)request.write(prepared.body);request.end();
    }).finally(()=>{observation?.finish();if(auditTicket)diagnosticInFlight--;if(previous)transportMaintenance=false;});
    }catch(error){observation?.mark('failed','admission-failed');observation?.finish();if((action.request as CustomerHostRequest)?.chatRead)chatOwner.invalidate();throw error;}finally{releaseRequest?.();admissions.delete(admission);}
    }catch(error){observation?.mark('failed','admission-failed');observation?.finish();throw error;}
  });
  const revoke=()=>{revocationEpoch++;invalidateMedia();for(const waiter of requestWaiters)waiter.reject(Error('Native connection invalidated while queued'));requestWaiters.clear();chatOwner.invalidate();chatConnection=null;voice.revoke();voiceOwner=undefined;for(const id of streams.keys())stop(id);for(const request of pending)request.destroy();pending.clear();for(const value of ownedTransports)value.agent.destroy();};
  deps.window().webContents.on('did-start-navigation',(_event,_url,_inPlace,isMainFrame)=>{if(isMainFrame)revoke();});
  const updateBusy=()=>closed||updateReserved||pending.size>0||streams.size>0||admissions.size>0||diagnosticInFlight>0||transportMaintenance||voice.busy();
  const reserveUpdate=()=>{if(updateBusy())throw Error('Original native work remains busy');updateReserved=true;invalidateMedia();return()=>{updateReserved=false;};};
  const inspectReady=async(binding?:()=>Promise<string>)=>{
    await deps.assertOwner();const connection=await deps.connection();
    if(closed||updateReserved||deps.state()!=='ready'||!connection?.isLive?.()||!deps.identity&&!binding||!connection.onInvalidated)throw Error('Original live native SDK connection required');
    const identity=binding?await binding():JSON.stringify(await deps.identity!(connection)),operation=customerHostOperation('getRuntimeDrainStatus',{}),target=new URL(operation.path,connection.url);
    if(operation.method!=='GET'||target.protocol!=='http:'||target.hostname!=='127.0.0.1'||!target.port||! /^[a-f0-9]{64}$/.test(connection.token))throw Error('Original read-only native SDK route required');
    await new Promise<void>((resolve,reject)=>{const request=http.get(target,{headers:{'x-aglit-local-guest-token':connection.token}},response=>{
      const chunks:Buffer[]=[];let size=0;response.on('data',(bytes:Buffer)=>{size+=bytes.length;if(size>65536)response.destroy(Error('Native SDK readiness exceeds bound'));else chunks.push(bytes);});response.once('error',reject);response.once('end',()=>{try{const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(response.statusCode!==200||!body||typeof body!=='object'||Array.isArray(body)||body.success===false)throw Error('Native SDK read-only readiness unavailable');resolve();}catch(error){reject(error);}});
    });request.setTimeout(10000,()=>request.destroy(Error('Native SDK readiness timed out')));request.once('error',reject);});
    if(await deps.connection()!==connection||!connection.isLive()||deps.state()!=='ready'||(binding?await binding():JSON.stringify(await deps.identity!(connection)))!==identity)throw Error('Original native SDK connection changed');
  };
  const admitMicrophoneCapture=async(contents:Electron.WebContents,details:{requestingUrl:string;isMainFrame:boolean})=>{
    // Electron supplies the real requesting document. No renderer flag, URL
    // parameter or unrelated frame can turn an SDK connection into media access.
    const event:FrameEvent={sender:contents,senderFrame:contents.mainFrame};
    const connection=deps.currentConnection(),url=connection?.url,token=connection?.token,epoch=revocationEpoch;
    let released=false;
    const current=()=>!released&&epoch===revocationEpoch&&details.isMainFrame===true&&event.senderFrame!==null&&
      event.senderFrame===contents.mainFrame&&details.requestingUrl===event.senderFrame.url&&
      ownsFrame(event)&&deps.state()==='ready'&&connection!==null&&
      deps.currentConnection()===connection&&connection.url===url&&connection.token===token&&connection.isLive?.()===true;
    if(!current())throw Error('Original native microphone frame required');
    const admission=Symbol('microphone');admissions.add(admission);
    const close=()=>{released=true;admissions.delete(admission);};
    try{
      await deps.assertOwner();
      if(!current()||await deps.connection()!==connection||!current())throw Error('Original native microphone connection changed');
      return {current,close};
    }catch(error){close();throw error;}
  };
  return {revoke,updateBusy,reserveUpdate,inspectReady,admitMicrophoneCapture,invalidateChat:chatOwner.invalidate,dispose:()=>{closed=true;ipcMain.removeListener('customer-host-media-read:scope',readMediaScope);ipcMain.removeListener('customer-host-chat-read:scope',readChatScope);ipcMain.removeListener('customer-host-chat-read:supported',supportsChatRead);revoke();voice.dispose();ipcMain.removeHandler(channel);}};
}
