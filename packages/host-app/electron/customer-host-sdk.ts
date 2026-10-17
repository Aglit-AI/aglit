import type {createCustomerHostBridgeAudit} from './customer-host-bridge-audit';
import { createCustomerHostVoiceSocket } from './customer-host-voice-socket';
import http from 'node:http';
import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import { customerHostOperation } from '../src/managed-viewer-route-policy';
import { CUSTOMER_HOST_CONSOLE_ORIGIN } from '../../host-setup-shared/src/contracts/customer-host-console';
import type { CustomerHostRequest, CustomerHostStreamEvent } from '../../host-setup-shared/src/contracts/customer-host-sdk';

export type CustomerHostProductConnection={url:string;token:string;detach?:()=>Promise<void>};
const channel='customer-host-sdk-v1',events='customer-host-sdk-stream-v1';
const visibleHeaders=(headers:http.IncomingHttpHeaders)=>Object.fromEntries(['content-type','cache-control'].flatMap(key=>typeof headers[key]==='string'?[[key,headers[key]]]:[]));
function parse(input:unknown):CustomerHostRequest {
  if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('Closed native request required');
  const value=input as Record<string,unknown>;
  if(Object.keys(value).some(key=>!['version','operationId','pathParams','query','body'].includes(key))||value.version!==1||typeof value.operationId!=='string'||value.operationId.length>256)throw new Error('Closed native request required');
  for(const key of ['pathParams','query']){
    const entry=value[key];if(!entry||typeof entry!=='object'||Array.isArray(entry)||Object.keys(entry).length>100)throw new Error('Closed native request parameters required');
    for(const [name,item]of Object.entries(entry))if(!name||name.length>128||/[\u0000-\u001f\u007f]/.test(name)||!(typeof item==='string'&&item.length<=16384||key==='query'&&Array.isArray(item)&&item.length<=100&&item.every(v=>typeof v==='string'&&v.length<=16384)))throw new Error('Invalid native request parameters');
  }
  customerHostOperation(value.operationId,value.pathParams as Record<string,string>);
  return value as CustomerHostRequest;
}
export function mountCustomerHostSdk(deps:{window:()=>BrowserWindow;assertOwner:()=>Promise<void>;connection:()=>Promise<CustomerHostProductConnection|null>;state:()=> 'setup'|'ready'|'unavailable';audit?:ReturnType<typeof createCustomerHostBridgeAudit>}) {
  let closed=false;
  const pending=new Set<http.ClientRequest>();
  const streams=new Map<string,{request:http.ClientRequest;frame:Electron.WebFrameMain;timer:ReturnType<typeof setInterval>}>();
  const assertSender=async(event:IpcMainInvokeEvent)=>{
    const window=deps.window();
    if(closed||window.isDestroyed()||event.sender!==window.webContents||event.senderFrame!==event.sender.mainFrame||!event.senderFrame)throw new Error('Native Console main frame required');
    try{if(new URL(event.senderFrame.url).origin!==CUSTOMER_HOST_CONSOLE_ORIGIN||new URL(event.sender.getURL()).origin!==CUSTOMER_HOST_CONSOLE_ORIGIN)throw new Error();}catch{throw new Error('Native Console origin required');}
    await deps.assertOwner();
    if(closed||event.senderFrame!==event.sender.mainFrame||new URL(event.senderFrame.url).origin!==CUSTOMER_HOST_CONSOLE_ORIGIN||new URL(event.sender.getURL()).origin!==CUSTOMER_HOST_CONSOLE_ORIGIN)throw new Error('Native Console changed');
  };
  let voiceOwner:IpcMainInvokeEvent|undefined;
  const voice=createCustomerHostVoiceSocket({connection:deps.connection,assertCurrent:async()=>{if(!voiceOwner)throw new Error('Original voice frame required');await assertSender(voiceOwner);},
    send:(id,event)=>{const owner=voiceOwner;if(owner?.senderFrame===owner?.sender.mainFrame&&!owner?.sender.isDestroyed())owner?.sender.send('customer-host-sdk-voice-v1',{id,...event});}});
  const stop=(id:string)=>{const live=streams.get(id);if(!live)return;streams.delete(id);clearInterval(live.timer);live.request.destroy();pending.delete(live.request);};
  const prepare=async(event:IpcMainInvokeEvent,input:unknown)=>{
    await assertSender(event);const value=parse(input),operation=customerHostOperation(value.operationId,value.pathParams),connection=await deps.connection();await assertSender(event);
    if(!connection)throw new Error('Mini computer connection unavailable');
    const endpoint=new URL(connection.url);
    if(endpoint.protocol!=='http:'||endpoint.hostname!=='127.0.0.1'||!endpoint.port||endpoint.username||endpoint.password||endpoint.pathname!=='/'||endpoint.search||endpoint.hash||!/^[a-f0-9]{64}$/.test(connection.token))throw new Error('Private native connection required');
    const target=new URL(operation.path,endpoint);for(const [key,item]of Object.entries(value.query))for(const entry of Array.isArray(item)?item:[item])target.searchParams.append(key,entry);
    if(target.href.length>65536)throw new Error('Bounded native query required');
    const body=value.body===undefined?undefined:JSON.stringify(value.body);
    if(body!==undefined&&(operation.method==='GET'||operation.method==='HEAD'||Buffer.byteLength(body)>1048576))throw new Error('Bounded native operation body required');
    return {operation,connection,target,body};
  };
  ipcMain.handle(channel,async(event,input:unknown)=>{
    if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('Closed native action required');
    const action=input as Record<string,unknown>;
    if(Object.keys(action).some(key=>!['action','request','id','query','frame'].includes(key)))throw new Error('Closed native action required');
    await assertSender(event);
    if(['open-voice','send-voice','close-voice'].includes(action.action as string)){
      if(typeof action.id!=='string'||!/^[A-Za-z0-9-]{16,64}$/.test(action.id)||Object.keys(action).length!==(action.action==='close-voice'?2:3))throw new Error('Closed native voice action required');
      if(voiceOwner && voiceOwner.senderFrame!==event.senderFrame)throw new Error('Original voice frame required');
      if(action.action==='open-voice'){if(!('query'in action)||!action.query||typeof action.query!=='object'||Array.isArray(action.query)||typeof (action.query as Record<string,unknown>).agentId!=='string'||'frame'in action||'request'in action)throw new Error('Closed voice query required');voiceOwner=event;await voice.open(action.id,action.query);return;}
      if(action.action==='send-voice'){if(!('frame'in action)||'query'in action||'request'in action)throw new Error('Closed voice frame required');await voice.send(action.id,action.frame);return;}
      voice.close(action.id);return;
    }
    if(action.action==='state'&&Object.keys(action).length===1)return{version:1,state:deps.state()};
    if(action.action==='close-stream'&&Object.keys(action).length===2&&typeof action.id==='string'&&/^[a-zA-Z0-9-]{16,64}$/.test(action.id)){const stream=streams.get(action.id);if(stream&&stream.frame!==event.senderFrame)throw new Error('Original stream frame required');stop(action.id);return;}
    if(!['request','open-stream'].includes(action.action as string)||Object.keys(action).length!==(action.action==='request'?2:3))throw new Error('Closed native action required');
    const streaming=action.action==='open-stream';
    if(streaming&&(typeof action.id!=='string'||!/^[a-zA-Z0-9-]{16,64}$/.test(action.id)||streams.has(action.id)||streams.size>=8))throw new Error('Bounded native stream required');
    if(pending.size>=16)throw new Error('Native product requests busy');
    const prepared=await prepare(event,action.request),id=action.id as string;
    const auditTicket=!streaming?await deps.audit?.begin(action.request as CustomerHostRequest,prepared.connection):undefined;
    if(auditTicket){await assertSender(event);if(await deps.connection()!==prepared.connection)throw Error('Original native connection changed');await assertSender(event);}
    if(pending.size>=16||streaming&&(streams.has(id)||streams.size>=8))throw new Error('Native product transport busy');
    if(streaming&&prepared.operation.method!=='GET' && !(prepared.operation.method==='POST' &&
      ['providerStreamPublic','streamTerminalSessionPublicPost'].includes((action.request as CustomerHostRequest).operationId)))throw new Error('Declared native event stream required');
    if(streaming && (action.request as CustomerHostRequest).operationId==='streamTerminalSessionPublicPost' && prepared.body!==undefined)throw new Error('Empty terminal stream body required');
    return new Promise((resolve,reject)=>{
      let settled=false,failed=false,total=0,delivery=Promise.resolve();const chunks:Buffer[]=[];
      const send=(value:CustomerHostStreamEvent)=>{if(event.senderFrame===event.sender.mainFrame&&!event.sender.isDestroyed()&&event.senderFrame&&new URL(event.senderFrame.url).origin===CUSTOMER_HOST_CONSOLE_ORIGIN)event.sender.send(events,{id,...value});};
      const fail=()=>{if(failed)return;failed=true;pending.delete(request);request.destroy();if(streaming){send({type:'error'});stop(id);}else for(const chunk of chunks)chunk.fill(0);if(!settled){settled=true;reject(new Error('Native product request unavailable'));}};
      const request=http.request(prepared.target,{method:prepared.operation.method,headers:{'x-aglit-local-guest-token':prepared.connection.token,...(prepared.body!==undefined?{'content-type':'application/json','content-length':Buffer.byteLength(prepared.body)}:{}),...(streaming?{accept:'text/event-stream'}:{})}},response=>{
        void assertSender(event).then(()=>{
          if(streaming&&!String(response.headers['content-type']??'').toLowerCase().startsWith('text/event-stream'))throw new Error('Native event stream required');
          if(streaming){send({type:'open',status:response.statusCode??502,headers:visibleHeaders(response.headers)});settled=true;resolve(undefined);}
          response.on('data',(chunk:Buffer)=>{
            total+=chunk.length;
            if(total>(streaming?67108864:8388608)||!streaming&&chunk.length>8388608){request.destroy();fail();return;}
            if(streaming){
              response.pause();const bytes=Buffer.from(chunk);
              delivery=delivery.then(async()=>{await assertSender(event);const current=await deps.connection();
                if(current?.url!==prepared.connection.url||current.token!==prepared.connection.token||!streams.has(id))throw new Error('Native stream changed');
                for(let offset=0;offset<bytes.length;offset+=49152)send({type:'data',bytesBase64:bytes.subarray(offset,offset+49152).toString('base64')});
              }).then(()=>{bytes.fill(0);response.resume();}).catch(()=>{bytes.fill(0);fail();});
            }
            else chunks.push(Buffer.from(chunk));
          });
          response.once('end',()=>{pending.delete(request);if(streaming){void delivery.then(()=>{if(streams.has(id)){send({type:'end'});stop(id);}});}else if(!settled){void assertSender(event).then(async()=>{if(settled)return;const bytes=Buffer.concat(chunks);try{if(auditTicket){if(typeof response.statusCode!=='number')throw Error('Actual native response status required');await deps.audit!.complete(auditTicket,response.statusCode,bytes);await assertSender(event);if(await deps.connection()!==prepared.connection)throw Error('Original native connection changed');await assertSender(event);}if(settled)return;settled=true;resolve({status:response.statusCode??502,headers:visibleHeaders(response.headers),bodyBase64:bytes.toString('base64')});}finally{bytes.fill(0);for(const chunk of chunks)chunk.fill(0);}}).catch(fail);}});
          response.once('error',fail);
        }).catch(()=>{response.destroy();fail();});
      });
      pending.add(request);request.once('error',fail);request.setTimeout(streaming?60000:30000,()=>{request.destroy();fail();});
      if(streaming){const timer=setInterval(()=>{void assertSender(event).then(()=>deps.connection()).then(connection=>{if(connection?.url!==prepared.connection.url||connection.token!==prepared.connection.token)throw new Error();}).catch(()=>{send({type:'error'});stop(id);});},5000);streams.set(id,{request,frame:event.senderFrame!,timer});}
      if(prepared.body!==undefined)request.write(prepared.body);request.end();
    });
  });
  const revoke=()=>{voice.revoke();voiceOwner=undefined;for(const id of streams.keys())stop(id);for(const request of pending)request.destroy();pending.clear();};
  deps.window().webContents.on('did-start-navigation',(_event,_url,_inPlace,isMainFrame)=>{if(isMainFrame)revoke();});
  return {revoke,dispose:()=>{closed=true;revoke();voice.dispose();ipcMain.removeHandler(channel);}};
}
