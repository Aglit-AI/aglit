import fs from 'node:fs';
import {Worker} from 'node:worker_threads';
import type {ChildProcess} from 'node:child_process';
import type {Writable} from 'node:stream';
const workerSource:string=require('./customer-windows-openvmm-first-boot-worker.cjs');

type Context={child:ChildProcess&{stdin:Writable};enginePath:string;profile:string;sid:string;port:number;signal?:AbortSignal;
 diskIdentity:{dev:bigint;ino:bigint};recordBytes:Buffer;settingsBytes:Buffer;
 /** Only held BigInt identity and exact metadata reads; no native subprocess. */
 assertBlank():boolean;readEngineLog():string};

/** The fixed Worker owns native authorization and the entire key window. Other
 * Electron IPC can block the main thread without delaying or extending pulses. */
export async function bootCustomerWindowsOpenVmmBlankDisk(context:Context):Promise<{pulses:number;diskWritten:boolean}>{
 const {child}=context;const state=new Int32Array(new SharedArrayBuffer(4));
 const READY=1,REQUESTED=2,ARMED=3,FAILED=4,CANCELLED=5,DONE=6;
 let worker:Worker|undefined,joined:Promise<void>|undefined,resumeRequested=false,workerFailedBlank=false;
 const cancel=()=>{if(![FAILED,DONE].includes(Atomics.load(state,0)))Atomics.store(state,0,CANCELLED);};
 child.once('close',cancel);context.signal?.addEventListener('abort',cancel,{once:true});
 try{
  context.signal?.throwIfAborted();
  if(!context.assertBlank()||!Number.isSafeInteger(child.pid)||(child.pid??0)<2||child.exitCode!==null)throw Error('Original paused blank child required');
  worker=new Worker(workerSource,{eval:true,workerData:{
   state:state.buffer,engine:child.pid,parent:process.pid,enginePath:fs.realpathSync(context.enginePath),parentPath:fs.realpathSync(process.execPath),
   profile:fs.realpathSync(context.profile),sid:context.sid,port:context.port,diskDev:context.diskIdentity.dev.toString(),diskIno:context.diskIdentity.ino.toString(),
   record:context.recordBytes.toString('base64'),settings:context.settingsBytes.toString('base64'),
  }});
  joined=new Promise<void>(resolve=>worker!.once('exit',()=>resolve()));
  const result=await new Promise<{pulses:number;diskWritten:boolean}>((resolve,reject)=>{
   let settled=false;
   const finish=(error?:Error,value?:{pulses:number;diskWritten:boolean})=>{if(settled)return;settled=true;clearTimeout(timer);if(error){cancel();reject(error);}else resolve(value!);};
   const timer=setTimeout(()=>finish(Error('First-boot Worker completion unavailable; computer preserved')),100000);
   worker!.once('error',()=>finish(Error('First-boot Worker unavailable; computer preserved')));
   worker!.once('exit',()=>{if(!settled)finish(Error('First-boot Worker closed without completion; computer preserved'));});
   worker!.on('message',(message:unknown)=>{
    if(settled)return;
    try{
     if(!message||typeof message!=='object'||Array.isArray(message))throw Error('Closed first-boot Worker result required');
     const v=message as Record<string,unknown>,keys=Object.keys(v).sort().join(',');
     if(v.type==='ready'&&keys==='type'){
      context.signal?.throwIfAborted();
      if(resumeRequested||child.exitCode!==null||!context.assertBlank()||Atomics.compareExchange(state,0,READY,REQUESTED)!==READY)throw Error('Original first-boot Worker readiness expired');
      // One synchronous main-thread turn: no IPC/PowerShell can interleave this
      // owned stdin write with arming the already-authenticated Worker.
      resumeRequested=true;
      child.stdin.write('resume\n',error=>{if(error)finish(Error('Owned first-boot resume unavailable; computer preserved'));});
      if(Atomics.compareExchange(state,0,REQUESTED,ARMED)!==REQUESTED)throw Error('First-boot authority changed during resume; computer preserved');
     }else if(v.type==='done'&&keys==='diskWritten,pulses,type'&&typeof v.diskWritten==='boolean'&&Number.isSafeInteger(v.pulses)&&Number(v.pulses)>=0&&Number(v.pulses)<=8){
      if(!resumeRequested||Atomics.load(state,0)!==DONE)throw Error('Original resumed first-boot completion required');
      finish(undefined,{pulses:Number(v.pulses),diskWritten:v.diskWritten});
     }else if(v.type==='error'&&keys==='bootFailedBlank,message,type'&&typeof v.bootFailedBlank==='boolean'&&typeof v.message==='string'&&v.message.length<=240){
      workerFailedBlank=v.bootFailedBlank;finish(Error(v.message));
     }else throw Error('Closed first-boot Worker result required');
    }catch(error){finish(error instanceof Error?error:Error('First-boot Worker result unavailable'));}
   });
  });
  await joined;return result;
 }catch(error){
  cancel();if(joined)await joined;
  let safeToQuit=!resumeRequested;
  if(resumeRequested&&workerFailedBlank){try{safeToQuit=context.assertBlank();}catch{safeToQuit=false;}}
  if(safeToQuit&&child.exitCode===null&&child.signalCode===null){
   await new Promise<void>((resolve,reject)=>{
    const finish=(failure?:Error)=>{clearTimeout(timer);child.off('close',closed);failure?reject(failure):resolve();};
    const closed=()=>{try{finish(context.readEngineLog().includes('quitting')?undefined:Error('Owned first-boot quit was not acknowledged; computer preserved'));}catch{finish(Error('Owned first-boot quit evidence unavailable; computer preserved'));}};
    const timer=setTimeout(()=>finish(Error('Owned first-boot cleanup remains unconfirmed; computer preserved')),5000);
    child.once('close',closed);child.stdin.write('quit\n',writeError=>{if(writeError)finish(Error('Owned first-boot cleanup unavailable; computer preserved'));});
   });
  }
  throw error;
 }finally{cancel();if(joined)await joined;child.off('close',cancel);context.signal?.removeEventListener('abort',cancel);}
}
