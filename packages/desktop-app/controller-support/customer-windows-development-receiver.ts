import http from 'node:http';
import {createHash,createPublicKey,verify} from 'node:crypto';
import {getWindowsDevelopmentSourceCapability} from './customer-windows-development-capability';
import type {WindowsOriginalDevelopmentGuest} from './customer-windows-development-contract';
import type {CustomerWindowsGuestLocalOwner} from '../../host-setup-shared/src/contracts/customer-windows-guest-local-owner';
const {parseDevelopmentGeneration}=require('../../host-setup-shared/src/contracts/customer-desktop-development.cjs');
/** Only the native registered Dev Host can mount this receiver. It consumes
 * public source bytes and invokes original custody callbacks, never VM creation. */
export function startWindowsDesktopSourceReceiver(deps:{signal:AbortSignal;resolveOriginalGuest():Promise<WindowsOriginalDevelopmentGuest|undefined>}){
 const capability=getWindowsDevelopmentSourceCapability();if(!capability)return;
 const cancellation=new AbortController(),signal=AbortSignal.any([deps.signal,cancellation.signal]),der=Buffer.from(capability.publicKey,'base64'),key=createPublicKey({key:der,format:'der',type:'spki'});
 if(der.length!==44||der.toString('base64')!==capability.publicKey||key.asymmetricKeyType!=='ed25519')throw Error('Native source key required');
 const ownerKey=(o:Readonly<CustomerWindowsGuestLocalOwner>)=>JSON.stringify([o.installationId,o.hostBinding,o.vmId,o.guestSid,o.guestHardwareId,o.enrollmentRevision]);
 type ReadySource={sourceSessionId:string;generationSha256:string;etag:string};
 const waiters=new Map<string,Set<{resolve():void;reject(error:Error):void}>>(),ready=new Map<string,ReadySource>();
 const settle=(id:string,error?:Error)=>{if(error)ready.delete(id);for(const w of waiters.get(id)||[]){if(error)w.reject(error);else w.resolve()}waiters.delete(id)};
 let etag:string|undefined,revision=0,closed=false,reported=false,timer:ReturnType<typeof setTimeout>|undefined,active:Promise<void>|undefined;
 const assert=()=>{signal.throwIfAborted();if(getWindowsDevelopmentSourceCapability()!==capability)throw Error('Native source capability changed')};
 const request=(route:'desktop-source'|'status',body?:object)=>new Promise<{status:number;bytes:Buffer;etag?:string}>((resolve,reject)=>{
  assert();const data=body?Buffer.from(JSON.stringify(body)):undefined;
  const req=http.request({hostname:'127.0.0.1',port:capability.port,path:'/'+route,method:data?'POST':'GET',agent:false,headers:{'X-Aglit-Host-Source-Session':capability.sessionId,...(data?{'Content-Type':'application/json','Content-Length':data.length}:etag?{'If-None-Match':etag}:{})}},res=>{let size=0;const chunks:Buffer[]=[];res.on('data',(chunk:Buffer)=>{size+=chunk.length;if(size>(data?1024:72*1024**2))res.destroy(Error('Bounded source response required'));else chunks.push(chunk)});res.once('error',reject);res.once('end',()=>resolve({status:res.statusCode||0,bytes:Buffer.concat(chunks),etag:typeof res.headers.etag==='string'?res.headers.etag:undefined}))});
  const abort=()=>req.destroy(Error('Source receiver closed'));signal.addEventListener('abort',abort,{once:true});req.once('close',()=>signal.removeEventListener('abort',abort));req.once('error',reject);req.setTimeout(30000,()=>req.destroy(Error('Source launcher unavailable')));req.end(data);
 });
 const notify=async(kind:'desktop-source-staged'|'desktop-source-ready'|'desktop-source-failed',generationSha256:string)=>{const result=await request('status',{kind,pid:process.pid,generationSha256});if(![200,204].includes(result.status))throw Error('Native source acknowledgement refused')};
 const receive=async()=>{
  const response=await request('desktop-source');if([304,404].includes(response.status))return;if(response.status!==200)throw Error('Source unavailable');
  const envelope=JSON.parse(response.bytes.toString('utf8'));if(!envelope||Object.keys(envelope).sort().join(',')!=='payload,signature'||typeof envelope.payload!=='string'||typeof envelope.signature!=='string')throw Error('Signed source required');const payload=Buffer.from(envelope.payload),signature=Buffer.from(envelope.signature,'base64');if(payload.length>64*1024**2||signature.length!==64||signature.toString('base64')!==envelope.signature||!verify(null,payload,key,signature))throw Error('Source signature changed');
  const value=JSON.parse(envelope.payload);if(!value||Object.keys(value).sort().join(',')!=='generation,initial,kind,revision,session'||value.kind!=='aglit-host-desktop-source-snapshot-v1'||value.session!==capability.sessionId||typeof value.initial!=='boolean'||!Number.isSafeInteger(value.revision)||value.revision<1||value.revision<revision)throw Error('Closed source snapshot required');const nextEtag='"'+createHash('sha256').update(payload).digest('hex')+'"';if(response.etag!==nextEtag||value.revision===revision&&etag!==undefined&&etag!==nextEtag)throw Error('Source receipt changed');
  const generation=parseDevelopmentGeneration(value.generation),guest=await deps.resolveOriginalGuest();if(!guest)return;await guest.assertLive();assert();
  try{await guest.stageGeneration(generation,signal);await notify('desktop-source-staged',generation.generationSha256);await guest.activateGeneration(generation.generationSha256,signal);await guest.assertLive();await notify('desktop-source-ready',generation.generationSha256);ready.set(ownerKey(guest.owner),{sourceSessionId:guest.sourceSessionId,generationSha256:generation.generationSha256,etag:nextEtag});settle(ownerKey(guest.owner));revision=value.revision;etag=nextEtag;}
  catch(error){settle(ownerKey(guest.owner),Error('The original Windows source runtime did not become ready'));if(!signal.aborted){await notify('desktop-source-failed',generation.generationSha256);revision=value.revision;etag=nextEtag}throw error}
 };
 const poll=()=>{if(closed||signal.aborted)return;active=receive().then(()=>{reported=false}).catch(()=>{if(!reported&&!signal.aborted)console.error('Windows source handoff unavailable; the original guest is preserved');reported=true}).finally(()=>{active=undefined;if(!closed&&!signal.aborted)timer=setTimeout(poll,500)})};poll();
 return{
  async waitForReady(owner:Readonly<CustomerWindowsGuestLocalOwner>,callerSignal:AbortSignal){
   assert();callerSignal.throwIfAborted();
   const id=ownerKey(owner),proof=ready.get(id);
   if(proof&&proof.etag===etag){
    try{
     const guest=await deps.resolveOriginalGuest();
     if(guest&&ownerKey(guest.owner)===id&&guest.sourceSessionId===proof.sourceSessionId){
      // Recheck the original live control and the producer's current selection
      // before using a generation this receiver already staged and admitted.
      await guest.verifyGeneration(proof.generationSha256,callerSignal);
      if(ready.get(id)===proof&&etag===proof.etag&&(await request('desktop-source')).status===304&&ready.get(id)===proof){
       assert();callerSignal.throwIfAborted();return;
      }
     }
    }catch{assert();callerSignal.throwIfAborted();}
   }
   ready.delete(id);etag=undefined;
   await new Promise<void>((resolve,reject)=>{let timeout:ReturnType<typeof setTimeout>;const done=(error?:Error)=>{clearTimeout(timeout);callerSignal.removeEventListener('abort',abort);signal.removeEventListener('abort',abort);waiters.get(id)?.delete(waiter);if(!waiters.get(id)?.size)waiters.delete(id);if(error)reject(error);else resolve()},abort=()=>done(Error('Windows source readiness was cancelled')),waiter={resolve:()=>done(),reject:(e:Error)=>done(e)};timeout=setTimeout(()=>done(Error('Windows source runtime did not become ready in time')),10*60_000);if(!waiters.has(id))waiters.set(id,new Set());waiters.get(id)!.add(waiter);callerSignal.addEventListener('abort',abort,{once:true});signal.addEventListener('abort',abort,{once:true});if(callerSignal.aborted||signal.aborted)abort()});
  },
  async close(){closed=true;clearTimeout(timer);cancellation.abort();for(const id of [...waiters.keys()])settle(id,Error('Windows source receiver closed'));await active}
 };
}
