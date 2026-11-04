'use strict';
// Read-only migration evidence. These production selectors never authorize work.
const fs=require('node:fs'),crypto=require('node:crypto');
const {packageCdGateKey,packageCdGateStages,parsePackageCdGate,parsePipelineCurrent,parsePipelineRunIndex,parsePipelineRunPacket,parsePipelineLogPacket,pipelineCurrentKey,pipelineRunKey,pipelineLogKey}=require('./package-cd-report.cjs');
const account='8ccd8a0c0c37fbe50594937c55680004',namespace='99aecf1a9c394b069baf7342883406de';
const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
function originalSource(configuration){
 if(configuration?.report?.key==='package-cd:agle'&&!configuration.report.runner)return {runnerId:'agle',reportKey:'package-cd:agle'};
 if(configuration?.report?.runner==='eglit'&&(configuration.report.key===undefined||configuration.report.key==='package-cd:eglit')&&
   configuration.targets?.length===1&&configuration.targets[0]?.id==='desktop-app-win'&&configuration.targets[0]?.package==='packages/desktop-app')return {runnerId:'eglit',reportKey:'package-cd:eglit'};
 throw Error('Original evidence source required');
}
function targets(configuration){
 originalSource(configuration);
 if(!configuration||configuration.branch!=='master'||!Array.isArray(configuration.targets)||!configuration.targets.length||configuration.targets.length>32)throw Error('Original evidence configuration required');
 const seen=new Set();
 return configuration.targets.map(target=>{
  if(!target||!/^[a-z0-9][a-z0-9-]{0,63}$/.test(target.id)||seen.has(target.id)||!/^packages\/[a-z0-9-]+$/.test(target.package))throw Error('Invalid original evidence target');
  seen.add(target.id);return target;
 });
}
async function mapFour(items, operation) {
 const result=new Array(items.length);let next=0,failure;
 await Promise.all(Array.from({length:Math.min(4,items.length)},async()=>{
  while(next<items.length&&!failure){const index=next++;try{result[index]=await operation(items[index],index);}catch(error){failure=error;}}
 }));if(failure)throw failure;return result;
}
function createLegacyPipelineRemoteEvidenceReader(){
 async function session(){
  const file=require('node:path').join(require('node:os').homedir(),'.aglit-ai/pipelines/legacy-cloud-archive/kv.json');
  const before=fs.lstatSync(file);
  if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size<1||before.size>128*1024*1024||process.platform!=='win32'&&(before.uid!==process.getuid()||before.mode&0o077)||fs.realpathSync(file)!==file)throw Error('Private local Pipeline archive required');
  const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));let bytes;
  try{const held=fs.fstatSync(fd);bytes=fs.readFileSync(fd);const after=fs.lstatSync(file);if(['dev','ino','size','mtimeMs','ctimeMs'].some(key=>before[key]!==held[key]||held[key]!==after[key]))throw Error('Local Pipeline archive changed');}finally{fs.closeSync(fd);}
  const archive=JSON.parse(bytes.toString('utf8'));
  if(archive.version!==1||archive.accountId!==account||archive.namespaceId!==namespace||!Array.isArray(archive.records)||archive.records.length>20000)throw Error('Original local Pipeline archive required');
  const records=new Map();
  for(const record of archive.records){if(!record||typeof record.name!=='string'||records.has(record.name)||record.value!==null&&typeof record.value!=='string')throw Error('Invalid local Pipeline archive record');records.set(record.name,record);}
  async function get(suffix,maximum){
   let value;
   if(suffix==='')value=JSON.stringify({success:true,result:{id:namespace}});
   else if(suffix.startsWith('/values/'))value=records.get(decodeURIComponent(suffix.slice(8)))?.value??null;
   else if(suffix.startsWith('/keys?')){
    const query=new URLSearchParams(suffix.slice(6)),prefix=query.get('prefix'),limit=Number(query.get('limit')),cursor=query.get('cursor');
    if(!prefix?.startsWith('pipeline-run-index:')||!Number.isSafeInteger(limit)||limit<1||limit>100)throw Error('Invalid local history selector');
    // Older opaque Cloudflare cursors restart this immutable local enumeration.
    // Appending validates original bindings and deduplicates retained rows; no
    // saved history is removed and no network request is made.
    let after='';if(cursor?.startsWith('local:')){after=Buffer.from(cursor.slice(6),'base64url').toString('utf8');if(!after.startsWith(prefix)||'local:'+Buffer.from(after).toString('base64url')!==cursor)throw Error('Invalid local history cursor');}
    const selected=[...records.values()].filter(row=>row.name.startsWith(prefix)&&row.name>after).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
    const page=selected.slice(0,limit),next=selected.length>page.length?'local:'+Buffer.from(page.at(-1).name).toString('base64url'):'';
    value=JSON.stringify({success:true,result:page.map(({name,metadata})=>({name,...(metadata===undefined?{}:{metadata})})),result_info:{cursor:next}});
   }else throw Error('Unsupported local archive selector');
   if(value!==null&&Buffer.byteLength(value)>maximum)throw Error('Local evidence byte limit exceeded');return value;
  }
  return {get,read:key=>get('/values/'+encodeURIComponent(key),2*1024*1024)};
 }
 async function read({configuration,includeHistory,snapshot,historyPage}){
  const {runnerId,reportKey}=originalSource(configuration),configured=targets(configuration),io=await session(),gates=[],runs=[],logs=[],archiveReferences=[];
  const reference=(target,body)=>archiveReferences.push({packagePath:target.package,targetId:target.id,...body});
  const gateSelectors=configured.flatMap(target=>[...new Set(['build',...packageCdGateStages(target)])].map(stage=>({target,stage})));
  if(gateSelectors.length>512)throw Error('Original gate selector bound exceeded');
  gates.push(...await mapFour(gateSelectors,async({target,stage})=>{
   const value=await io.read(packageCdGateKey(reportKey,target.id,stage));parsePackageCdGate(value);
   return {reportKey,targetId:target.id,stage,value};
  }));
  if(!includeHistory)return {gates};
  // Archive paging reads bound canonical records only; it cannot certify a native handoff.
  if((!historyPage&&!snapshot)||(snapshot&&!Array.isArray(snapshot.executions)))throw Error('Exact native snapshot required for adoption evidence');
  if(historyPage&&(!configured.some(target=>target.id===historyPage.targetId)||
    Object.keys(historyPage).some(key=>!['targetId','cursor','limit'].includes(key))||
    historyPage.cursor!==undefined&&(typeof historyPage.cursor!=='string'||!historyPage.cursor.length||historyPage.cursor.length>4096||/[\0\r\n]/.test(historyPage.cursor))||
    historyPage.limit!==undefined&&(!Number.isInteger(historyPage.limit)||historyPage.limit<10||historyPage.limit>100)))throw Error('Invalid original history page');
  const selected=new Map(),indexes=new Map(),currents=new Map();let indexCount=0;
  function select(target,id){pipelineRunKey(id);const old=selected.get(id);if(old&&old.id!==target.id)throw Error('Remote history identity conflict');selected.set(id,target);if(selected.size>1000)throw Error('Remote history run bound exceeded');}
  for(const item of snapshot?.executions||[]){const run=item.execution?.run,target=configured.find(target=>run?.pipelineId===runnerId+':'+target.id);if(!target)throw Error('Native snapshot target escaped configured evidence');if(!historyPage||target.id===historyPage.targetId)select(target,run.id);}
  for(const target of configured.filter(target=>!historyPage||target.id===historyPage.targetId)){
   const key=pipelineCurrentKey(runnerId+':'+target.id),text=await io.read(key);
   if(text===null)reference(target,{kind:'canonical-current',key,available:false});
   else{
    const current=parsePipelineCurrent(JSON.parse(text));if(current.runnerId!==runnerId||current.targetId!==target.id)throw Error('Current evidence target differs');
    select(target,current.runId);currents.set(current.runId,current);reference(target,{kind:'canonical-current',key,available:true,sha256:hash(text),record:current});
   }
   const prefix='pipeline-run-index:'+runnerId+':'+target.id+':';let cursor=historyPage?.cursor;const startCursor=cursor??null;
   do{
    if(indexCount>=1000){reference(target,{kind:'canonical-history',prefix,startCursor,complete:false,...(cursor?{cursor}:{}),reason:'Bounded history limit reached'});break;}
    const query=new URLSearchParams({prefix,limit:String(Math.min(historyPage?.limit||100,1000-indexCount)),...(cursor?{cursor}:{})});
    const raw=await io.get('/keys?'+query.toString(),1024*1024),page=JSON.parse(raw);
    if(page.success!==true||!Array.isArray(page.result)||page.result.length>100||typeof page.result_info?.cursor!=='string')throw Error('Canonical history listing unavailable');
    for(const row of page.result){
     indexCount++;
     if(typeof row.name!=='string'||!row.name.startsWith(prefix))throw Error('History selector escaped original target');
     const rawIndex=row.metadata===undefined?await io.read(row.name):JSON.stringify(row.metadata);
     if(rawIndex===null){reference(target,{kind:'canonical-history-index',key:row.name,available:false});continue;}
     const index=parsePipelineRunIndex(JSON.parse(rawIndex));
     const expected=prefix+String(9999999999999-Date.parse(index.createdAt)).padStart(13,'0')+':'+index.runId;
     if(index.pipelineId!==runnerId+':'+target.id||row.name!==expected)throw Error('History index binding differs');
     select(target,index.runId);indexes.set(index.runId,index);
     reference(target,{kind:'canonical-history-index',key:row.name,available:true,sha256:hash(rawIndex),record:index});
    }
    const next=page.result_info.cursor;
    if(!next){reference(target,{kind:'canonical-history',prefix,startCursor,complete:true,listed:indexCount});break;}
    if(next===cursor)throw Error('Canonical history cursor failed to advance');cursor=next;
    if(historyPage){reference(target,{kind:'canonical-history',prefix,startCursor,complete:false,cursor,listed:indexCount,reason:'Additional bounded history page remains'});break;}
   }while(true);
  }
  let logCount=0;
  const packets=await mapFour([...selected],async([id,target])=>{
   const references=[],reference=body=>references.push({packagePath:target.package,targetId:target.id,...body});
   const key=pipelineRunKey(id),text=await io.read(key);
   if(text===null){reference({kind:'canonical-run',key,runId:id,available:false,...(indexes.has(id)?{index: indexes.get(id)}:{})});return {references,logs:[]};}
   const packet=parsePipelineRunPacket(text),run=packet.execution.run,index=indexes.get(id),current=currents.get(id);
   if(packet.runnerId!==runnerId||packet.targetId!==target.id||run.id!==id||index&&(run.sourceCommit!==index.sourceCommit||run.createdAt!==index.createdAt)||current&&(run.createdAt!==current.createdAt||packet.updatedAt!==current.updatedAt))throw Error('Canonical run source binding differs');
   if(packet.execution.attemptsTruncated)reference({kind:'canonical-run',key,runId:id,available:true,sha256:hash(text),attemptsComplete:false});
   logCount+=packet.execution.attempts.length;if(logCount>4096)throw Error('Remote log evidence bound exceeded');
   const observations=await mapFour(packet.execution.attempts,async attempt=>{
    if(attempt.logRef!==attempt.id)return {reference:{kind:'canonical-log',runId:id,attemptId:attempt.id,available:false,reason:'Native attempt has no bound log reference'}};
    const key=pipelineLogKey(id,attempt.id),raw=await io.read(key);
    if(raw===null)return {reference:{kind:'canonical-log',key,runId:id,attemptId:attempt.id,available:false}};
    const log=parsePipelineLogPacket(raw);
    if(log.runnerId!==runnerId||log.targetId!==target.id||log.runId!==id||log.stepAttemptId!==attempt.id||log.sourceCommit!==run.sourceCommit)throw Error('Canonical log source binding differs');
    return {log};
   });
   for(const observation of observations)if(observation.reference)reference(observation.reference);
   return {packet,references,logs:observations.flatMap(value=>value.log?[value.log]:[])};
  });
  for(const value of packets){if(value.packet)runs.push(value.packet);logs.push(...value.logs);archiveReferences.push(...value.references);}
  if(archiveReferences.length>8000)throw Error('Remote evidence provenance bound exceeded');
  return {gates,runs,logs,archiveReferences};
 }
 async function readLog(selector,configuration){
  const {runnerId}=originalSource(configuration),configured=targets(configuration),target=configured.find(target=>target.id===selector.targetId);
  if(!target||selector.pipelineId!==runnerId+':'+target.id)throw Error('Original log target required');
  const io=await session(),raw=await io.read(pipelineRunKey(selector.runId));
  if(raw===null)return null;
  const packet=parsePipelineRunPacket(raw),attempt=packet.execution.attempts.find(attempt=>attempt.id===selector.attemptId);
  if(packet.runnerId!==runnerId||packet.targetId!==target.id||packet.execution.run.id!==selector.runId||!attempt||attempt.logRef!==selector.attemptId)throw Error('Original log occurrence binding differs');
  const text=await io.read(pipelineLogKey(selector.runId,selector.attemptId));if(text===null)return null;
  const log=parsePipelineLogPacket(text);
  if(log.runnerId!==runnerId||log.targetId!==target.id||log.runId!==selector.runId||log.stepAttemptId!==selector.attemptId||log.sourceCommit!==packet.execution.run.sourceCommit)throw Error('Original log source binding differs');
  return log;
 }
 return {read,readLog};
}
module.exports={createLegacyPipelineRemoteEvidenceReader};
