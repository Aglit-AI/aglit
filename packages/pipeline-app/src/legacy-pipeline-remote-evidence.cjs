'use strict';
// Read-only migration evidence. These production selectors never authorize work.
const fs=require('node:fs'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
const {resolveCloudflareDeployToken}=require('../../../scripts/deploy/cloudflare-deploy-auth.cjs');
const {packageCdGateKey,packageCdGateStages,parsePackageCdGate,parsePipelineCurrent,parsePipelineRunIndex,parsePipelineRunPacket,parsePipelineLogPacket,pipelineCurrentKey,pipelineRunKey,pipelineLogKey}=require('./package-cd-report.cjs');
const account='8ccd8a0c0c37fbe50594937c55680004',namespace='99aecf1a9c394b069baf7342883406de';
const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
function privateRead(file,encoding){
 const before=fs.lstatSync(file);
 if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size<1||before.size>16384||typeof process.getuid!=='function'||before.uid!==process.getuid()||before.mode&0o077||fs.realpathSync(file)!==file)throw Error('Protected Cloudflare credential unavailable');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{const bytes=fs.readFileSync(fd),after=fs.lstatSync(file),held=fs.fstatSync(fd);if(['dev','ino','size','mtimeMs','ctimeMs'].some(key=>before[key]!==held[key]||held[key]!==after[key]))throw Error('Protected credential changed');return bytes.toString(encoding);}finally{fs.closeSync(fd);}
}
function targets(configuration){
 if(!configuration||configuration.report?.key!=='package-cd:agle'||configuration.branch!=='master'||!Array.isArray(configuration.targets)||!configuration.targets.length||configuration.targets.length>32)throw Error('Original evidence configuration required');
 const seen=new Set();
 return configuration.targets.map(target=>{
  if(!target||!/^[a-z0-9][a-z0-9-]{0,63}$/.test(target.id)||seen.has(target.id)||!/^packages\/[a-z0-9-]+$/.test(target.package))throw Error('Invalid original evidence target');
  seen.add(target.id);return target;
 });
}
function createLegacyPipelineRemoteEvidenceReader(){
 async function session(){
  const token=resolveCloudflareDeployToken({readFile:privateRead,execute:(command,args,options)=>execFileSync(command,args,{...options,timeout:2000,maxBuffer:16384})});
  const started=Date.now();let total=0;
  async function get(suffix,maximum){
   if(Date.now()-started>60000)throw Error('Bounded canonical evidence read expired');
   const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),8000);let response;
   try{
    response=await fetch('https://api.cloudflare.com/client/v4/accounts/'+account+'/storage/kv/namespaces/'+namespace+suffix,{method:'GET',headers:{Authorization:'Bearer '+token},signal:controller.signal,redirect:'error'});
    if(response.status===404&&suffix.startsWith('/values/'))return null;
    if(!response.ok)throw Error('Canonical evidence storage unavailable');
    const reader=response.body?.getReader();if(!reader)throw Error('Canonical evidence response unavailable');
    const chunks=[];let bytes=0;
    try{while(true){const part=await reader.read();if(part.done)break;bytes+=part.value.byteLength;total+=part.value.byteLength;if(bytes>maximum||total>60*1024*1024){await reader.cancel();throw Error('Canonical evidence byte limit exceeded');}chunks.push(Buffer.from(part.value));}}
    finally{reader.releaseLock();}
    return Buffer.concat(chunks).toString('utf8');
   }catch{throw Error('Canonical evidence read failed or exceeded its bound');}finally{clearTimeout(timer);}
  }
  const namespaceProof=JSON.parse(await get('',16384));
  if(namespaceProof.success!==true||namespaceProof.result?.id!==namespace)throw Error('Canonical evidence namespace unavailable');
  return {get,read:key=>get('/values/'+encodeURIComponent(key),2*1024*1024)};
 }
 async function read({configuration,includeHistory,snapshot}){
  const configured=targets(configuration),io=await session(),gates=[],runs=[],logs=[],archiveReferences=[];
  const reference=(target,body)=>archiveReferences.push({packagePath:target.package,targetId:target.id,...body});
  for(const target of configured)for(const stage of [...new Set(packageCdGateStages(target))]){
   const value=await io.read(packageCdGateKey('package-cd:agle',target.id,stage));parsePackageCdGate(value);
   gates.push({reportKey:'package-cd:agle',targetId:target.id,stage,value});if(gates.length>512)throw Error('Original gate selector bound exceeded');
  }
  if(!includeHistory)return {gates};
  if(!snapshot||!Array.isArray(snapshot.executions))throw Error('Exact native snapshot required for history evidence');
  const selected=new Map(),indexes=new Map(),currents=new Map();let indexCount=0;
  function select(target,id){pipelineRunKey(id);const old=selected.get(id);if(old&&old.id!==target.id)throw Error('Remote history identity conflict');selected.set(id,target);if(selected.size>1000)throw Error('Remote history run bound exceeded');}
  for(const item of snapshot.executions){const run=item.execution?.run,target=configured.find(target=>run?.pipelineId==='agle:'+target.id);if(!target)throw Error('Native snapshot target escaped configured evidence');select(target,run.id);}
  for(const target of configured){
   const key=pipelineCurrentKey('agle:'+target.id),text=await io.read(key);
   if(text===null)reference(target,{kind:'canonical-current',key,available:false});
   else{
    const current=parsePipelineCurrent(JSON.parse(text));if(current.runnerId!=='agle'||current.targetId!==target.id)throw Error('Current evidence target differs');
    select(target,current.runId);currents.set(current.runId,current);reference(target,{kind:'canonical-current',key,available:true,sha256:hash(text),record:current});
   }
   const prefix='pipeline-run-index:agle:'+target.id+':';let cursor;
   do{
    if(indexCount>=1000){reference(target,{kind:'canonical-history',prefix,complete:false,...(cursor?{cursor}:{}),reason:'Bounded history limit reached'});break;}
    const query=new URLSearchParams({prefix,limit:String(Math.min(100,1000-indexCount)),...(cursor?{cursor}:{})});
    const raw=await io.get('/keys?'+query.toString(),1024*1024),page=JSON.parse(raw);
    if(page.success!==true||!Array.isArray(page.result)||page.result.length>100||typeof page.result_info?.cursor!=='string')throw Error('Canonical history listing unavailable');
    for(const row of page.result){
     indexCount++;
     if(typeof row.name!=='string'||!row.name.startsWith(prefix))throw Error('History selector escaped original target');
     const rawIndex=row.metadata===undefined?await io.read(row.name):JSON.stringify(row.metadata);
     if(rawIndex===null){reference(target,{kind:'canonical-history-index',key:row.name,available:false});continue;}
     const index=parsePipelineRunIndex(JSON.parse(rawIndex));
     const expected=prefix+String(9999999999999-Date.parse(index.createdAt)).padStart(13,'0')+':'+index.runId;
     if(index.pipelineId!=='agle:'+target.id||row.name!==expected)throw Error('History index binding differs');
     select(target,index.runId);indexes.set(index.runId,index);
    }
    const next=page.result_info.cursor;
    if(!next){reference(target,{kind:'canonical-history',prefix,complete:true,listed:indexCount});break;}
    if(next===cursor)throw Error('Canonical history cursor failed to advance');cursor=next;
   }while(true);
  }
  for(const [id,target]of selected){
   const key=pipelineRunKey(id),text=await io.read(key);
   if(text===null){reference(target,{kind:'canonical-run',key,runId:id,available:false});continue;}
   const packet=parsePipelineRunPacket(text),run=packet.execution.run,index=indexes.get(id),current=currents.get(id);
   if(packet.runnerId!=='agle'||packet.targetId!==target.id||run.id!==id||index&&(run.sourceCommit!==index.sourceCommit||run.createdAt!==index.createdAt)||current&&(run.createdAt!==current.createdAt||packet.updatedAt!==current.updatedAt))throw Error('Canonical run source binding differs');
   runs.push(packet);
   if(packet.execution.attemptsTruncated)reference(target,{kind:'canonical-run',key,runId:id,available:true,sha256:hash(text),attemptsComplete:false});
   for(const attempt of packet.execution.attempts){
    if(attempt.logRef!==attempt.id){reference(target,{kind:'canonical-log',runId:id,attemptId:attempt.id,available:false,reason:'Native attempt has no bound log reference'});continue;}
    if(logs.length>=4096)throw Error('Remote log evidence bound exceeded');
    const key=pipelineLogKey(id,attempt.id),raw=await io.read(key);
    if(raw===null){reference(target,{kind:'canonical-log',key,runId:id,attemptId:attempt.id,available:false});continue;}
    const log=parsePipelineLogPacket(raw);
    if(log.runnerId!=='agle'||log.targetId!==target.id||log.runId!==id||log.stepAttemptId!==attempt.id||log.sourceCommit!==run.sourceCommit)throw Error('Canonical log source binding differs');
    logs.push(log);
   }
  }
  if(archiveReferences.length>1000)throw Error('Remote evidence provenance bound exceeded');
  return {gates,runs,logs,archiveReferences};
 }
 async function readLog(selector,configuration){
  const configured=targets(configuration),target=configured.find(target=>target.id===selector.targetId);
  if(!target||selector.pipelineId!=='agle:'+target.id)throw Error('Original log target required');
  const io=await session(),raw=await io.read(pipelineRunKey(selector.runId));
  if(raw===null)return null;
  const packet=parsePipelineRunPacket(raw),attempt=packet.execution.attempts.find(attempt=>attempt.id===selector.attemptId);
  if(packet.runnerId!=='agle'||packet.targetId!==target.id||packet.execution.run.id!==selector.runId||!attempt||attempt.logRef!==selector.attemptId)throw Error('Original log occurrence binding differs');
  const text=await io.read(pipelineLogKey(selector.runId,selector.attemptId));if(text===null)return null;
  const log=parsePipelineLogPacket(text);
  if(log.runnerId!=='agle'||log.targetId!==target.id||log.runId!==selector.runId||log.stepAttemptId!==selector.attemptId||log.sourceCommit!==packet.execution.run.sourceCommit)throw Error('Original log source binding differs');
  return log;
 }
 return {read,readLog};
}
module.exports={createLegacyPipelineRemoteEvidenceReader};
