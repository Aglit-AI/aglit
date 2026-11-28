import http from 'node:http';
import { createHash,createPublicKey,verify } from 'node:crypto';
import { getMacDevelopmentSourceCapability } from './customer-mac-development-capability';
import type { NativeCustomerGuestEnrollment } from '../../desktop-app/electron/customer-mac-guest-authority';
import { stageCustomerDesktopDevelopmentGeneration,requestCustomerDesktopDevelopmentGeneration } from './customer-desktop-source-handoff';
const {parseDevelopmentGeneration}=require('../../host-setup-shared/src/contracts/customer-desktop-development.cjs');
export type OriginalDesktopSourceGuest=Readonly<{
 enrollment:Readonly<NativeCustomerGuestEnrollment>;sourceSessionId:string;
 sshArgs:readonly string[];destination:string;assertLive():Promise<void>;
 coldClose(shutdown:(issued:()=>void)=>Promise<void>):Promise<void>;
}>;
/** The sealed, signed development bootstrap supplies capability; arguments and env grant none. */
export function startCustomerDesktopSourceReceiver(deps:{
 signal:AbortSignal;resolveOriginalGuest():Promise<OriginalDesktopSourceGuest|undefined>;
 startOriginalDevelopmentRuntime(staged:{generationSha256:string;guestUid:number;entryPath:string;initialGenerationSha256:string},guest:OriginalDesktopSourceGuest,signal:AbortSignal):Promise<void>;
}):{close():Promise<void>;quiesce():Promise<()=>void>;waitForReady(enrollment:Readonly<NativeCustomerGuestEnrollment>,signal:AbortSignal):Promise<void>}|undefined {
 const capability=getMacDevelopmentSourceCapability();if(!capability)return;
 const identity=(enrollment:Readonly<NativeCustomerGuestEnrollment>)=>JSON.stringify([enrollment.owner.installationId,enrollment.owner.hostBinding,enrollment.options.vmId,enrollment.revision]);
 const ready=new Set<string>(),failures=new Map<string,Error>(),waiters=new Map<string,Set<{resolve():void;reject(error:Error):void}>>();
 const settle=(id:string,error?:Error)=>{if(error){if(!ready.has(id))failures.set(id,error)}else{ready.add(id);failures.delete(id)}for(const waiter of waiters.get(id)||[]){if(error)waiter.reject(error);else waiter.resolve()}waiters.delete(id)};
 const cancellation=new AbortController(),signal=AbortSignal.any([deps.signal,cancellation.signal]);
 const assertDevelopment=async()=>{signal.throwIfAborted();if(getMacDevelopmentSourceCapability()!==capability)throw Error('Signed Host source capability changed')};
 const der=Buffer.from(capability.publicKey,'base64'),key=createPublicKey({key:der,format:'der',type:'spki'});
 if(key.asymmetricKeyType!=='ed25519'||der.length!==44||der.toString('base64')!==capability.publicKey)throw Error('Signed Host source key required');
 let etag:string|undefined,revision=0,closed=false,quiescing=false,reported=false,timer:ReturnType<typeof setTimeout>|undefined,active:Promise<void>|undefined,activeFailure:Error|undefined;
 const request=async(route:'desktop-source'|'status',body?:object)=>{
  await assertDevelopment();return await new Promise<{status:number;bytes:Buffer;etag?:string}>((resolve,reject)=>{
   const payload=body?Buffer.from(JSON.stringify(body)):undefined;
   const req=http.request({hostname:'127.0.0.1',port:capability.port,path:'/'+route,method:payload?'POST':'GET',agent:false,headers:{'X-Aglit-Host-Source-Session':capability.sessionId,...(payload?{'Content-Type':'application/json','Content-Length':payload.length}:etag?{'If-None-Match':etag}:{})}},res=>{
    const chunks:Buffer[]=[];let size=0;res.on('data',(chunk:Buffer)=>{size+=chunk.length;if(size>(payload?1024:72*1024**2))res.destroy(Error('Bounded Desktop source response required'));else chunks.push(chunk)});res.once('error',reject);res.once('end',()=>resolve({status:res.statusCode||0,bytes:Buffer.concat(chunks),etag:typeof res.headers.etag==='string'?res.headers.etag:undefined}));
   });
   const abort=()=>req.destroy(Error('Desktop source receiver closed'));signal.addEventListener('abort',abort,{once:true});req.once('close',()=>signal.removeEventListener('abort',abort));req.once('error',reject);req.setTimeout(10000,()=>req.destroy(Error('Desktop source launcher unavailable')));req.end(payload);
  });
 };
 const notify=async(kind:'desktop-source-staged'|'desktop-source-ready'|'desktop-source-failed',generationSha256:string)=>{const result=await request('status',{kind,pid:process.pid,generationSha256});if(![200,204].includes(result.status))throw Error('Desktop source acknowledgement refused')};
 const receive=async()=>{
  const response=await request('desktop-source');if([304,404].includes(response.status))return;if(response.status!==200)throw Error('Desktop source unavailable');
  const envelope=JSON.parse(response.bytes.toString('utf8'));if(!envelope||Object.keys(envelope).sort().join(',')!=='payload,signature'||typeof envelope.payload!=='string'||typeof envelope.signature!=='string')throw Error('Signed Desktop source required');
  const payload=Buffer.from(envelope.payload),signature=Buffer.from(envelope.signature,'base64');if(payload.length>64*1024**2||signature.length!==64||signature.toString('base64')!==envelope.signature||!verify(null,payload,key,signature))throw Error('Desktop source signature changed');
  const value=JSON.parse(envelope.payload);if(!value||Object.keys(value).sort().join(',')!=='generation,initial,kind,revision,session'||value.kind!=='aglit-host-desktop-source-snapshot-v1'||value.session!==capability.sessionId||typeof value.initial!=='boolean'||!Number.isSafeInteger(value.revision)||value.revision<1||value.revision<revision)throw Error('Closed Desktop source snapshot required');
  const nextEtag='"'+createHash('sha256').update(payload).digest('hex')+'"';if((revision===value.revision&&etag!==undefined&&etag!==nextEtag)||response.etag!==nextEtag)throw Error('Desktop source receipt changed');
  const generation=parseDevelopmentGeneration(value.generation),guest=await deps.resolveOriginalGuest();if(!guest)return;
  await assertDevelopment();await guest.assertLive();
  const connection={...guest,signal,assertDevelopment};
  let phase='sharing the Desktop source with the mini computer';
  try{
   const staged=await stageCustomerDesktopDevelopmentGeneration({...connection,generation,initial:value.initial});await notify('desktop-source-staged',generation.generationSha256);
   phase='starting the mini computer development runtime';
   await deps.startOriginalDevelopmentRuntime(staged,guest,signal);
   phase='checking the mini computer development runtime';
   const current=await requestCustomerDesktopDevelopmentGeneration({...connection,action:'status'});
   phase='activating the Desktop source generation';
   if(current.generationSha256!==generation.generationSha256)await requestCustomerDesktopDevelopmentGeneration({...connection,action:'replace',generationSha256:generation.generationSha256});
   phase='confirming the Desktop source generation is ready';
   await guest.assertLive();await notify('desktop-source-ready',generation.generationSha256);settle(identity(guest.enrollment));revision=value.revision;etag=nextEtag;
  }catch(error){const detail=error instanceof Error&&/^[A-Za-z][A-Za-z0-9 ;.,()-]{0,240}$/.test(error.message)?'; '+error.message:'';const failure=Error('Desktop development stopped while '+phase+detail);activeFailure=failure;settle(identity(guest.enrollment),failure);if(!signal.aborted){console.error(failure.message);await notify('desktop-source-failed',generation.generationSha256);revision=value.revision;etag=nextEtag;}throw error}
 };
 const poll=()=>{if(closed||quiescing||signal.aborted)return;activeFailure=undefined;active=receive().then(()=>{reported=false}).catch(()=>{if(!signal.aborted&&!reported)console.error('Desktop source handoff unavailable; preserving the original running guest');reported=true}).finally(()=>{active=undefined;if(!closed&&!quiescing&&!signal.aborted)timer=setTimeout(poll,500)})};
 poll();return{
  async quiesce(){quiescing=true;clearTimeout(timer);await active;return()=>{if(!closed&&!signal.aborted){quiescing=false;poll();}};},
  async waitForReady(enrollment,callerSignal){
   const id=identity(enrollment);callerSignal.throwIfAborted();await assertDevelopment();if(ready.has(id)){const guest=await deps.resolveOriginalGuest();if(guest&&identity(guest.enrollment)===id){try{await requestCustomerDesktopDevelopmentGeneration({...guest,signal:AbortSignal.any([signal,callerSignal]),assertDevelopment,action:'status'});return}catch{}}ready.delete(id);etag=undefined;}
   // A new setup/readiness request retries the same admitted source after its
   // prior failure (for example, after freeing guest disk space). Background
   // polling still consumes a failed snapshot once; it cannot loop launches.
   // Keep the revision floor so retry never admits an older source snapshot.
   const priorFailure=failures.get(id);
   if(priorFailure){
    failures.delete(id);
    if(!active||activeFailure!==priorFailure)etag=undefined;
    else if(activeFailure===priorFailure){
     // This attempt already rejected its waiters and is only acknowledging
     // failure. A newer in-flight attempt instead owns our new waiter below.
     void active.then(()=>{
      if(!closed&&!signal.aborted&&!ready.has(id))etag=undefined;
     });
    }
   }
   await new Promise<void>((resolve,reject)=>{let timer:ReturnType<typeof setTimeout>;const finish=(error?:Error)=>{clearTimeout(timer);callerSignal.removeEventListener('abort',abort);signal.removeEventListener('abort',close);waiters.get(id)?.delete(waiter);if(!waiters.get(id)?.size)waiters.delete(id);if(error)reject(error);else resolve()};const abort=()=>finish(Error('Desktop source readiness was cancelled')),close=()=>finish(Error('Desktop source receiver closed')),waiter={resolve:()=>finish(),reject:(error:Error)=>finish(error)};timer=setTimeout(()=>finish(Error('Desktop source runtime did not become ready in time')),120000);if(!waiters.has(id))waiters.set(id,new Set());waiters.get(id)!.add(waiter);callerSignal.addEventListener('abort',abort,{once:true});signal.addEventListener('abort',close,{once:true});if(callerSignal.aborted)abort();else if(signal.aborted)close()});
  },
  async close(){closed=true;clearTimeout(timer);for(const id of [...waiters.keys()])settle(id,Error('Desktop source receiver closed'));
   // Let the original guest transaction finish or roll back before closing its
   // SSH transport. A local aborted SSH child is not a guest completion receipt.
   await active;cancellation.abort();}
 };
}
