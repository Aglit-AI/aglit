import fs from 'node:fs';
import path from 'node:path';
import {performance} from 'node:perf_hooks';

const stages = ['observer-start','capability-query','scope-query','ingress','admission-check','admitted','prepare','prepared','ticket-begin','ticket-ready','qualify','qualified','http-headers','http-end','sender-check','sender-ready','complete','continuity','body-scope','scope-check','ipc-result','failed'] as const;
const reasons = ['none','admission-failed','unqualified-connection','identity-unavailable','connection-changed','invalid-identity','continuity-changed','invalid-json','invalid-body-scope','sender-rejected','response-limit','request-error','response-error','request-timeout','post-response-failed','scope-changed'] as const;
type Stage = typeof stages[number];
type Reason = typeof reasons[number];
type Facts = {status?:number;bodyBytes?:number;sameConnection?:boolean;sameHeldConnection?:boolean;sameEpoch?:boolean;sameNamespace?:boolean;sameIdentity?:boolean;protectedIntent?:boolean;streaming?:boolean;pendingCount?:number;streamCount?:number;admissionCount?:number;supportReply?:boolean;scopePresent?:boolean};
type Step = Facts & {stage:Stage;reason:Reason;elapsedMs:number};
type Record = {kind:'aglit-protected-chat-read-observation-v1';steps:Step[]};
export type CustomerHostChatReadObservation = {mark(stage:Stage,reason?:Reason,facts?:Facts):void;finish():void};
const limit = 64 * 1024, maximumSteps = 32, maximumQueued = 16;
const allowed = new Set(['stage','reason','elapsedMs','status','bodyBytes','sameConnection','sameHeldConnection','sameEpoch','sameNamespace','sameIdentity','protectedIntent','streaming','pendingCount','streamCount','admissionCount','supportReply','scopePresent']);
const validStep = (v:any):v is Step => v && typeof v==='object' && !Array.isArray(v) &&
  Object.keys(v).every(k=>allowed.has(k)) && stages.includes(v.stage) && reasons.includes(v.reason) &&
  Number.isSafeInteger(v.elapsedMs) && v.elapsedMs>=0 && v.elapsedMs<=3600000 &&
  (v.status===undefined || Number.isInteger(v.status)&&v.status>=100&&v.status<=599) &&
  (v.bodyBytes===undefined || Number.isSafeInteger(v.bodyBytes)&&v.bodyBytes>=0&&v.bodyBytes<=67108864) &&
  ['sameConnection','sameHeldConnection','sameEpoch','sameNamespace','sameIdentity','protectedIntent','streaming','supportReply','scopePresent'].every(k=>v[k]===undefined||typeof v[k]==='boolean') &&
  ['pendingCount','admissionCount'].every(k=>v[k]===undefined||Number.isInteger(v[k])&&v[k]>=0&&v[k]<=16) &&
  (v.streamCount===undefined||Number.isInteger(v.streamCount)&&v.streamCount>=0&&v.streamCount<=8);
const validRecord = (v:any):v is Record => v && Object.keys(v).sort().join(',')==='kind,steps' &&
  v.kind==='aglit-protected-chat-read-observation-v1' && Array.isArray(v.steps) &&
  v.steps.length>0 && v.steps.length<=maximumSteps && v.steps.every(validStep);

/** Passive Mac Host observations only. No body, identity, token, namespace, raw
 * error, request parameters or renderer capability crosses this boundary.
 * One terminal record contains its own milestones, so concurrent reads need no IDs.
 * Windows remains a no-op until its native ACL writer is independently qualified. */
export function createCustomerHostChatReadObserver(profile:string) {
  let queued=0,scheduled=false,disabled=typeof profile!=='string',index=0;
  const queue:string[]=[],directory=disabled?'':path.join(profile,'protected-chat-read-observations-v1');
  let profileStamp:string|undefined,directoryStamp:string|undefined;
  const stamp=(s:fs.Stats)=>[s.dev,s.ino,s.uid,s.mode].join(':');
  function privateDirectory(p:string,original?:string){
    const s=fs.lstatSync(p);
    if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid?.()||(s.mode&0o077)||
       fs.realpathSync(p)!==path.resolve(p)||original&&stamp(s)!==original)throw Error('Private observation custody required');
    return stamp(s);
  }
  function open(leaf:string){
    const file=path.join(directory,leaf);
    try{const fd=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);fs.closeSync(fd);}
    catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
    const named=fs.lstatSync(file);
    if(!named.isFile()||named.isSymbolicLink()||named.uid!==process.getuid?.()||named.nlink!==1||
       (named.mode&0o777)!==0o600||named.size>limit)throw Error('Private observation file required');
    const fd=fs.openSync(file,fs.constants.O_RDWR|fs.constants.O_APPEND|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
    try{
      const opened=fs.fstatSync(fd);
      if(stamp(opened)!==stamp(named)||opened.nlink!==1||opened.size!==named.size||
         opened.mtimeMs!==named.mtimeMs||opened.ctimeMs!==named.ctimeMs)throw Error('Observation file changed');
      const buffer=Buffer.alloc(limit+1);let length=0,count=0;
      while(length<buffer.length&&(count=fs.readSync(fd,buffer,length,buffer.length-length,length))>0)length+=count;
      const bytes=buffer.subarray(0,length);
      if(bytes.length!==opened.size||bytes.length&&(!bytes.toString().endsWith('\n')||
          bytes.toString().trimEnd().split('\n').some(line=>!validRecord(JSON.parse(line)))))throw Error('Unknown observation bytes preserved');
      const after=fs.lstatSync(file);
      if(stamp(after)!==stamp(opened)||after.size!==opened.size||after.mtimeMs!==opened.mtimeMs||after.ctimeMs!==opened.ctimeMs)throw Error('Observation file changed');
      return {fd,file,size:opened.size,identity:stamp(opened)};
    }catch(error){fs.closeSync(fd);throw error;}
  }
  function unchanged(held:{fd:number;file:string;size:number;identity:string}){
    const opened=fs.fstatSync(held.fd),named=fs.lstatSync(held.file);
    if(!opened.isFile()||!named.isFile()||named.isSymbolicLink()||opened.nlink!==1||named.nlink!==1||
       stamp(opened)!==held.identity||stamp(named)!==held.identity||opened.size!==held.size||named.size!==held.size||
       opened.mtimeMs!==named.mtimeMs||opened.ctimeMs!==named.ctimeMs)throw Error('Observation file changed');
  }
  function append(bytes:string){
    profileStamp=privateDirectory(profile,profileStamp);
    try{fs.mkdirSync(directory,{mode:0o700});}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
    directoryStamp=privateDirectory(directory,directoryStamp);
    let held=open('events-'+index+'.jsonl');
    try{
      if(held.size+Buffer.byteLength(bytes)>limit){
        fs.closeSync(held.fd);held={fd:-1,file:'',size:0,identity:''};index=1-index;
        held=open('events-'+index+'.jsonl');
        // Rotate only the validated private metadata file; never rename/delete
        // unknown paths or truncate a link. Both files remain capped at 64 KiB.
        unchanged(held);fs.ftruncateSync(held.fd,0);held.size=0;
      }
      privateDirectory(profile,profileStamp);privateDirectory(directory,directoryStamp);unchanged(held);
      const buffer=Buffer.from(bytes);let offset=0;
      while(offset<buffer.length){const count=fs.writeSync(held.fd,buffer,offset,buffer.length-offset);if(count<=0)throw Error('Observation write unavailable');offset+=count;}
      held.size+=buffer.length;unchanged(held);
    }finally{if(held.fd>=0)fs.closeSync(held.fd);}
  }
  function drain(){
    scheduled=false;
    const bytes=queue.shift();if(bytes===undefined)return;
    try{if(!disabled)append(bytes);}catch{disabled=true;queue.length=0;queued=1;}
    queued--;
    if(queue.length){scheduled=true;setImmediate(drain);}
  }
  return {begin():CustomerHostChatReadObservation{
    const started=performance.now(),steps:Step[]=[];let finished=false;
    return {
      mark(stage,reason='none',facts={}){
        try{
          if(finished||steps.length>=maximumSteps)return;
          const step={...facts,stage,reason,elapsedMs:Math.min(3600000,Math.max(0,Math.round(performance.now()-started)))};
          if(validStep(step))steps.push(step);
        }catch{/* Observation never changes the product result. */}
      },
      finish(){
        if(finished)return;finished=true;
        try{
          if(process.platform!=='darwin'||disabled||queued>=maximumQueued)return;
          const record:Record={kind:'aglit-protected-chat-read-observation-v1',steps};
          if(!validRecord(record))return;
          const bytes=JSON.stringify(record)+'\n';if(Buffer.byteLength(bytes)>8192)return;
          queue.push(bytes);queued++;
          if(!scheduled){scheduled=true;setImmediate(drain);}
        }catch{/* No diagnostic failure can authorize, retry, or reject a read. */}
      },
    };
  }};
}
