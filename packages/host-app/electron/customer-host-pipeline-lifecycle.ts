import fs from 'node:fs';
import path from 'node:path';
import {spawn,type ChildProcess} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {admitCustomerHostPipelineResources} from './customer-host-pipeline-resources';
import {generationDirectory} from './customer-host-generation-native';
import {startCustomerHostPipelineWorker} from './customer-host-pipeline-worker';
import type {CustomerHostProductConnection} from './customer-host-product-connection';
import {parseCustomerHostPipelineOwner,type CustomerHostPipelineOwner,type CustomerHostPipelineObservation,type CustomerHostPipelineCommand} from '../../host-setup-shared/src/contracts/customer-host-pipeline-exchange';

type Readiness={available:false;reason:string}|{available:true;packet:{owner:CustomerHostPipelineOwner;launchContext:{executable:string}}};
/** An anonymous, main-process-only bridge to the original standalone Node.
 * IPC loss never kills the durable supervisor or manufactures a new occurrence. */
export function mountCustomerHostPipelineLifecycle(deps:{profile:string;active():boolean;connection():CustomerHostProductConnection|null;assertOwner():Promise<void>;identity(connection:object):Promise<{deviceId:string;deviceFingerprint:string;vmId:string;hostBinding:string;enrollmentSha256:string}>}){
  if(process.platform!=='win32'||process.arch!=='x64')throw Error('Original physical Windows lifecycle required');
  let child:ChildProcess|undefined,failed=false,stopping=false,closed=false,busy=false,readiness:Readiness|undefined,worker:ReturnType<typeof startCustomerHostPipelineWorker>|undefined,timer:ReturnType<typeof setTimeout>|undefined;
  let current:{id:string;resolve:(value:unknown)=>void;reject:(error:Error)=>void;timer:ReturnType<typeof setTimeout>;checkpoint?:()=>Promise<void>;command?:CustomerHostPipelineCommand}|undefined;
  const unavailable=()=>Error('Original physical pipeline operation unavailable or unconfirmed');
  const settleFailure=()=>{failed=true;if(current){clearTimeout(current.timer);current.reject(unavailable());current=undefined;}};
  function request(method:string,input:unknown,checkpoint?:()=>Promise<void>,command?:CustomerHostPipelineCommand):Promise<unknown>{
    if(current||!child?.connected||failed)return Promise.reject(unavailable());
    const id=randomUUID();return new Promise((resolve,reject)=>{
      const timeout=setTimeout(()=>{if(current?.id===id)settleFailure();},180000);timeout.unref();current={id,resolve,reject,timer:timeout,checkpoint,command};
      child!.send({version:1,kind:'request',id,method,input},error=>{if(error&&current?.id===id)settleFailure();});
    });
  }
  async function owner(){
    await deps.assertOwner();if(!readiness?.available)throw unavailable();
    const connection=deps.connection();if(!connection||connection.isLive?.()===false)throw unavailable();
    const actual=await deps.identity(connection),expected=parseCustomerHostPipelineOwner(readiness.packet.owner);
    if(actual.deviceId!==expected.deviceId||actual.deviceFingerprint!==expected.publicKeyFingerprint||actual.vmId!==expected.vmId||actual.hostBinding!==expected.hostBinding||actual.enrollmentSha256!==expected.enrollmentSha256||connection!==deps.connection())throw unavailable();return expected;
  }
  function startPolling(leaseId:string){
    worker=startCustomerHostPipelineWorker({leaseId,connection:deps.connection,active:()=>!closed&&!stopping&&!failed&&deps.active(),owner,
      advance:async(command,checkpoint)=>await request('advance',{command},checkpoint,command) as CustomerHostPipelineObservation|null});
  }
  async function initialize(){
    const entry=await admitCustomerHostPipelineResources(deps.profile,deps.assertOwner);await deps.assertOwner();
    const env:NodeJS.ProcessEnv={};for(const key of ['SystemRoot','WINDIR','USERPROFILE','APPDATA','LOCALAPPDATA','ProgramData','ProgramFiles','ProgramFiles(x86)','ProgramW6432','TEMP','TMP','USERNAME','USERDOMAIN','HOMEDRIVE','HOMEPATH','PATH','PATHEXT','COMSPEC'])if(process.env[key]!==undefined)env[key]=process.env[key];
    child=spawn('C:\\Program Files\\nodejs\\node.exe',[entry],{env,windowsHide:true,stdio:['ignore','ignore','ignore','ipc']});
    child.on('error',settleFailure);child.on('exit',()=>{settleFailure();});
    child.on('message',raw=>{
      if(!raw||typeof raw!=='object'||Buffer.byteLength(JSON.stringify(raw))>2*1024*1024){settleFailure();return;}
      const message=raw as {version?:number;kind?:string;id?:string;ok?:boolean;result?:unknown;receiptId?:string;admissionSha256?:string};const waiting=current;
      if(message.version!==1||!waiting||message.id!==waiting.id)return;
      if(message.kind==='checkpoint'){
        if(!waiting.checkpoint||message.receiptId!==waiting.command?.receiptId||message.admissionSha256!==waiting.command?.admissionSha256){settleFailure();return;}
        const checkpoint=waiting.checkpoint;waiting.checkpoint=undefined;
        void(async()=>{let accepted=false;try{if(stopping||failed||closed||!deps.active())throw unavailable();await checkpoint();await owner();accepted=!stopping&&!failed&&!closed&&deps.active();}catch{}if(child?.connected)child.send({version:1,kind:'checkpoint-result',id:waiting.id,accepted},error=>{if(error)settleFailure();});})();return;
      }
      if(message.kind!=='reply'||typeof message.ok!=='boolean'){settleFailure();return;}
      clearTimeout(waiting.timer);current=undefined;message.ok?waiting.resolve(message.result):waiting.reject(unavailable());
    });
    readiness=await request('initialize',{profile:deps.profile}) as Readiness;
  }
  async function tick(){
    if(closed||stopping||failed||busy)return;busy=true;
    try{
      if(!child)await initialize();
      if(!worker){if(!readiness?.available)readiness=await request('readiness',{}) as Readiness;
        if(readiness?.available&&deps.active()&&deps.connection()&&fs.existsSync(path.join(deps.profile,'pipelines','original-eglit-handoff.json'))){
          await owner();for(const directory of [path.join(deps.profile,'pipelines'),path.join(deps.profile,'pipelines','native-state')])await generationDirectory(directory);
          const opened=await request('open',{}) as {leaseId:string};if(!/^[a-f0-9-]{36}$/.test(opened?.leaseId))throw unavailable();startPolling(opened.leaseId);
        }
      }
    }catch{/* No command/grant is created by readiness failures; retry only unopened readiness. */}
    finally{busy=false;if(!closed){timer=setTimeout(()=>{void tick();},15000);timer.unref();}}
  }
  void tick();
  return {async dispose(){
    if(closed)return;stopping=true;clearTimeout(timer);
    // Join only bounded IPC/polls; rejected closure keeps the physical worker,
    // its SQL lease and observation path alive. No kill or guessed ownership.
    try{await worker?.dispose();worker=undefined;if(busy||current||failed)throw unavailable();
      if(child?.connected){await request('close',{});await new Promise<void>((resolve,reject)=>{if(child?.exitCode!==null)return resolve();const timeout=setTimeout(()=>reject(unavailable()),15000);child!.once('exit',()=>{clearTimeout(timeout);resolve();});});}
      closed=true;
    }catch(error){stopping=false;if(readiness?.available&&!failed&&child?.connected){try{const opened=await request('open',{}) as {leaseId:string};startPolling(opened.leaseId);}catch{}}
      timer=setTimeout(()=>{void tick();},15000);timer.unref();throw error;
    }
  }};
}
