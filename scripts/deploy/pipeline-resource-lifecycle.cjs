'use strict';
// Private runner evidence only. Public flags, filenames and a completion failure
// never establish publication settlement or authorize historical adoption.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const schema=require('./pipeline-resource-lifecycle.schema.json');
const {buildWorkspace,artifactRoot}=require('./pipeline-build-workspace.cjs');
const {pipelineRoot}=require('./pipeline-build-lane.cjs');
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function validate(value,rule=schema){
 if(rule.$ref)return validate(value,schema.$defs[rule.$ref.split('/').pop()]);
 if(rule.anyOf){for(const candidate of rule.anyOf)try{validate(value,candidate);return;}catch{}throw Error('Invalid resource lifecycle union');}
 if(Object.hasOwn(rule,'const')&&value!==rule.const)throw Error('Invalid resource lifecycle constant');
 if(rule.enum&&!rule.enum.includes(value))throw Error('Invalid resource lifecycle enum');
 const type=value===null?'null':Array.isArray(value)?'array':Number.isSafeInteger(value)?'integer':typeof value;
 if(rule.type&&!(Array.isArray(rule.type)?rule.type:[rule.type]).includes(type))throw Error('Invalid resource lifecycle type');
 if(typeof value==='string'&&(rule.pattern&&!new RegExp(rule.pattern).test(value)||rule.minLength&&value.length<rule.minLength||rule.maxLength&&value.length>rule.maxLength))throw Error('Invalid resource lifecycle string');
 if(typeof value==='number'&&(rule.minimum!==undefined&&value<rule.minimum||rule.maximum!==undefined&&value>rule.maximum))throw Error('Invalid resource lifecycle number');
 if(type==='array'){if(rule.maxItems&&value.length>rule.maxItems)throw Error('Unbounded resource children');for(const item of value)validate(item,rule.items);}
 if(type==='object'){if(rule.required?.some(k=>!Object.hasOwn(value,k))||rule.additionalProperties===false&&Object.keys(value).some(k=>!Object.hasOwn(rule.properties,k)))throw Error('Unknown or missing resource lifecycle fields');for(const[k,v]of Object.entries(value))validate(v,rule.properties[k]);}
}
function privatePath(file,directory=false){
 if(process.platform==='win32'){
  const native=require('./pipeline-windows-private.cjs');
  if(directory)native.admitPrivateDirectory(file);else native.heldPrivateBytes(file,1048576);
  return fs.lstatSync(file);
 }
 const s=fs.lstatSync(file);
 if(s.isSymbolicLink()||!(directory?s.isDirectory():s.isFile())||(s.mode&0o077)||process.getuid&&s.uid!==process.getuid())throw Error('Private resource custody unavailable');
 return s;
}
function read(file,maximum=65536){
 const s=privatePath(file);if(s.size>maximum)throw Error('Unbounded resource evidence');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{
  const bytes=Buffer.alloc(maximum+1);let count=0,n;
  while(count<bytes.length&&(n=fs.readSync(fd,bytes,count,bytes.length-count,null))>0)count+=n;
  const final=fs.fstatSync(fd);
  if(count>maximum||count!==s.size||final.ino!==s.ino||final.dev!==s.dev||final.size!==s.size||final.mtimeMs!==s.mtimeMs||final.ctimeMs!==s.ctimeMs)throw Error('Resource evidence changed or exceeded its bound');
  return bytes.subarray(0,count);
 }finally{fs.closeSync(fd);}
}
function manifestPath(workspace){return path.join(workspace.root,'resource-lifecycle.json');}
function canonicalResourcePath(config,target){
 const root=artifactRoot(config),relative=path.relative(root,target);
 if(relative.startsWith('..')||path.isAbsolute(relative)||path.resolve(root)!==root||fs.realpathSync(root)!==root)throw Error('Resource path escaped canonical artifacts');
 privatePath(root,true);
 let current=root;
 for(const part of relative.split(path.sep).filter(Boolean)){current=path.join(current,part);privatePath(current,true);if(fs.realpathSync(current)!==current)throw Error('Resource ancestor is not canonical');}
}
function load(workspace){
 privatePath(workspace.root,true);const value=JSON.parse(read(manifestPath(workspace)));validate(value);
 if(value.jobId!==path.basename(workspace.root)||value.outputs!==workspace.outputs)throw Error('Resource workspace binding changed');
 const c=value.completionProof,s=value.publicationSettlement;
 if(value.completionAcknowledged!==Boolean(c)||!c&&value.success!==null||c&&(c.jobId!==value.jobId||c.source!==value.source||c.resourceId!==value.resourceId||c.leaseSha256!==value.leaseSha256||c.updatedAt<value.createdAt-120000||c.observedAt<c.updatedAt-120000||c.observedAt>Date.now()+120000||value.success!==(c.state==='succeeded')))throw Error('Resource completion binding changed');
 if(value.finished!==(value.executionFinishedAt!==null)||value.executionFinishedAt!==null&&(value.executionFinishedAt<value.createdAt-120000||value.executionFinishedAt>Date.now()+120000||c&&value.executionFinishedAt<c.observedAt-120000))throw Error('Resource finish time changed');
 if(s&&(s.jobId!==value.jobId||s.source!==value.source||s.resourceId!==value.resourceId||!c||value.publication!=='settled'||!value.retainedReceipt||s.receiptDigest!==value.retainedReceipt.sha256||value.success!==(s.outcome==='settled-success')||s.verifiedAt<value.createdAt-120000||s.verifiedAt>Date.now()+120000))throw Error('Resource settlement binding changed');
 if(value.publication==='settled'&&!s)throw Error('Resource settlement unavailable');
 if(value.owner.occurrenceId!==null||value.owner.closed||value.observedChildren.some(x=>!x.occurrenceId)||value.children.some(x=>x.closed||!value.observedChildren.some(y=>y.occurrenceId===x.occurrenceId&&y.pid===x.pid&&!y.closed)))throw Error('Resource native occurrence binding changed');
 if(value.retainedReceipt){const proof=read(path.join(workspace.root,value.retainedReceipt.file),1048576),native=JSON.parse(proof);if(proof.length!==value.retainedReceipt.bytes||hash(proof)!==value.retainedReceipt.sha256||native.jobId!==value.jobId||native.sha!==value.source||native.resourceId!==value.resourceId)throw Error('Retained original resource proof changed');}
 return value;
}
function write(workspace,value,exclusive=false){validate(value);const file=manifestPath(workspace);if(exclusive){fs.writeFileSync(file,JSON.stringify(value)+'\n',{flag:'wx',mode:0o600});return;}const temp=file+'.'+process.pid+'.'+crypto.randomUUID()+'.tmp';fs.writeFileSync(temp,JSON.stringify(value)+'\n',{flag:'wx',mode:0o600});fs.renameSync(temp,file);}
function identity(pid){
 if(process.platform==='win32')return require('./pipeline-resource-windows-occurrence.cjs').identity(pid);
 if(process.platform!=='darwin'||!Number.isSafeInteger(pid)||pid<1)throw Error('Native resource process identity unavailable');
 const env={...process.env,LC_ALL:'C'};
 const birth=execFileSync('/bin/ps',['-p',String(pid),'-o','lstart='],{encoding:'utf8',timeout:3000,env}).trim();
 const command=execFileSync('/bin/ps',['-p',String(pid),'-o','command='],{encoding:'utf8',timeout:3000,env,maxBuffer:65536}).trim();
 if(!birth||!command)throw Error('Native resource process identity unavailable');
 return{pid,birth,commandSha256:hash(command),occurrenceId:null,closed:false};
}
function processAbsent(record){
 if(record.birth==='unknown'&&!record.closed)return false;
 try{process.kill(record.pid,0);}catch(error){if(error.code==='ESRCH')return true;return false;}
 // A live or reused PID is conservative protection, never absence evidence.
 try{const current=identity(record.pid);if(current.birth!==record.birth||current.commandSha256!==record.commandSha256)return false;}catch{}
 return false;
}
function ownerMatchesOrAbsent(record){
 try{process.kill(record.pid,0);}catch(error){return error.code==='ESRCH';}
 try{const v=identity(record.pid);return v.birth===record.birth&&v.commandSha256===record.commandSha256;}catch{return false;}
}
function jobProcessesAbsent(workspace,value){
 if(value.observedChildren.some(x=>!processAbsent(x)))return false;
 if(process.platform==='win32')return require('./pipeline-resource-windows-occurrence.cjs').jobProcessesAbsent([workspace.root,value.jobId]);
 const output=execFileSync('/bin/ps',['-axo','pid=,ppid=,command='],{encoding:'utf8',timeout:3000,maxBuffer:4*1024*1024});
 const processes=output.split('\n').map(line=>line.match(/^\s*(\d+)\s+(\d+)\s+(.+)$/)).filter(Boolean).map(m=>({pid:Number(m[1]),parent:Number(m[2]),command:m[3]}));
 // Job-specific output/ID references protect detached descendants. Never treat
 // every descendant of a persistent listener as belonging to this occurrence.
 return !processes.some(p=>p.pid!==process.pid&&(p.command.includes(workspace.root)||p.command.includes(value.jobId)));
}
function beginResourceLifecycle(config,job){
 const workspace=buildWorkspace(config,job.id);
 if(typeof job.lease!=='string'||!job.lease)throw Error('Authenticated resource lease required');
 const value={version:1,kind:'aglit-pipeline-resource-lifecycle-v1',jobId:job.id,source:job.sha,resourceId:job.resourceId,outputs:workspace.outputs,createdAt:Date.now(),leaseSha256:hash(job.lease),owner:identity(process.pid),children:[],observedChildren:[],sourceRoot:null,laneLock:null,publication:'unknown',completionAcknowledged:false,completionProof:null,executionFinishedAt:null,success:null,finished:false,publicationSettlement:null,retainedReceipt:null};
 validate(value);
 if(process.platform==='win32'){
  const native=require('./pipeline-windows-private.cjs');native.admitPrivateDirectory(workspace.base);
  const jobs=path.dirname(workspace.root);
  if(!fs.existsSync(jobs))native.createExclusiveDirectory(jobs);else native.admitPrivateDirectory(jobs);
  if(!fs.existsSync(workspace.root))native.createExclusiveDirectory(workspace.root);else native.admitPrivateDirectory(workspace.root);
 }else fs.mkdirSync(workspace.root,{recursive:true,mode:0o700});
 privatePath(workspace.root,true);write(workspace,value,true);return workspace;
}
function resourceLaneMatches(source,lock,sha){
 if(!path.isAbsolute(source)||path.resolve(source)!==source||!path.isAbsolute(lock)||path.resolve(lock)!==lock||path.basename(lock)!=='.build-lock')return false;
 const lane=path.dirname(lock);
 return require('./pipeline-lane-layout.cjs').laneSourceMatches(lane,source,sha);
}
function recordResourceLane(workspace,lane){const v=load(workspace),lock=path.join(lane.lane,'.build-lock');if(!resourceLaneMatches(lane.source,lock,v.source)||fs.realpathSync(lane.source)!==lane.source)throw Error('Invalid resource source lease');v.sourceRoot=lane.source;v.laneLock=lock;write(workspace,v);}
function recordResourceChild(workspace,pid,add,close){
 const v=load(workspace);
 if(add){
  if(v.children.some(x=>x.pid===pid))throw Error('Resource child occurrence already tracked');
  let native;try{native=identity(pid);}catch{native={pid,birth:'unknown',commandSha256:'0'.repeat(64),occurrenceId:null,closed:false};}
  native.occurrenceId=crypto.randomUUID();v.children.push(native);v.observedChildren.push({...native});write(workspace,v);return native.occurrenceId;
 }
 if(!close||Object.keys(close).sort().join(',')!=='exitCode,kind,occurrenceId,pid,signal'||close.kind!=='native-child-close'||close.pid!==pid||close.exitCode===null&&close.signal===null||!(close.exitCode===null||Number.isSafeInteger(close.exitCode))||!(close.signal===null||typeof close.signal==='string'&&/^SIG[A-Z0-9]+$/.test(close.signal)))throw Error('Held resource child close evidence required');
 const child=v.children.find(x=>x.pid===pid&&x.occurrenceId===close.occurrenceId);
 if(!child)throw Error('Resource child occurrence changed');
 const observed=v.observedChildren.find(x=>x.occurrenceId===child.occurrenceId);if(!observed)throw Error('Resource child history unavailable');
 observed.closed=true;v.children=v.children.filter(x=>x.occurrenceId!==child.occurrenceId);write(workspace,v);
}
function markResourcePublicationPending(workspace){const v=load(workspace);v.publication='pending';write(workspace,v);}
function retainOriginalReceipt(workspace,value){
 const nativeFile=path.join(workspace.outputs,'resource-receipt.json');if(!fs.existsSync(nativeFile))return;
 const bytes=read(nativeFile,1048576),receipt=JSON.parse(bytes);
 if(receipt.jobId!==value.jobId||receipt.sha!==value.source||receipt.resourceId!==value.resourceId)throw Error('Original resource receipt binding unavailable');
 const file=path.join(workspace.root,'resource-completion-receipt.json');
 if(fs.existsSync(file)){if(!read(file,1048576).equals(bytes))throw Error('Original retained receipt changed');}else fs.writeFileSync(file,bytes,{flag:'wx',mode:0o600});
 value.retainedReceipt={file:'resource-completion-receipt.json',sha256:hash(bytes),bytes:bytes.length};
}
function acknowledgeResourceCompletion(workspace,{success,resourceReceipt,completion,publicationSettlement=null}){
 if(typeof success!=='boolean')throw Error('Acknowledged resource result required');
 const v=load(workspace);
 const job=completion?.job;
 if(!job||job.id!==v.jobId||job.action!=='resource-release'||job.sha!==v.source||job.resourceId!==v.resourceId||typeof job.lease!=='string'||hash(job.lease)!==v.leaseSha256||!['succeeded','uncertain','failed'].includes(job.state)||success!==(job.state==='succeeded')||!Number.isSafeInteger(job.updatedAt)||job.updatedAt<v.createdAt-120000||job.updatedAt>Date.now()+120000)throw Error('Authenticated original job completion unavailable');
 if(publicationSettlement!==null)validate(publicationSettlement,schema.$defs.settlement);
 retainOriginalReceipt(workspace,v);
 if(success&&(!v.retainedReceipt||resourceReceipt?.receiptDigest!==v.retainedReceipt.sha256||job.resourceReceipt?.receiptDigest!==v.retainedReceipt.sha256))throw Error('Acknowledged original resource receipt unavailable');
 v.completionProof={jobId:job.id,source:job.sha,resourceId:job.resourceId,state:job.state,leaseSha256:v.leaseSha256,updatedAt:job.updatedAt,observedAt:Date.now()};
 v.completionAcknowledged=true;v.success=success;
 if(publicationSettlement!==null){
  validate(publicationSettlement,schema.$defs.settlement);
  const s=publicationSettlement;
  if(s.jobId!==v.jobId||s.source!==v.source||s.resourceId!==v.resourceId||!v.retainedReceipt||s.receiptDigest!==v.retainedReceipt.sha256||s.verifiedAt<v.createdAt-120000||s.verifiedAt>Date.now()+120000||success!==(s.outcome==='settled-success'))throw Error('Authoritative resource settlement mismatch');
  v.publicationSettlement=s;v.publication='settled';
 }
 write(workspace,v);
}
function finishResourceLifecycle(workspace){const v=load(workspace),current=identity(process.pid);if(current.pid!==v.owner.pid||current.birth!==v.owner.birth||current.commandSha256!==v.owner.commandSha256||v.children.length||!jobProcessesAbsent(workspace,v)||v.laneLock&&fs.existsSync(v.laneLock))throw Error('Original resource occurrence still active or uncertain');retainOriginalReceipt(workspace,v);v.finished=true;v.executionFinishedAt=Date.now();write(workspace,v);}
function inspectDownloadResourceClosure(config,job){
 if(!['customer-download-mac','customer-download-win'].includes(job.resourceId)||job.action!=='reconcile'||job.reconciliationTargetAction!=='resource-release')throw Error('Exact original customer resource inspection required');
 const workspace=buildWorkspace(config,job.targetJobId);canonicalResourcePath(config,workspace.root);canonicalResourcePath(config,workspace.outputs);
 const value=load(workspace);
 if(value.jobId!==job.targetJobId||value.source!==job.sha||value.resourceId!==job.resourceId||!value.finished||!processAbsent(value.owner)||value.children.length||value.observedChildren.some(child=>!child.closed)||value.laneLock&&fs.existsSync(value.laneLock)||!jobProcessesAbsent(workspace,value))throw Error('Original customer resource custody is active or unknown');
 return{workspace,value};
}
// An acknowledged stopped attempt can fail before any source lane or child is
// admitted. This point read establishes absence of preparation, never publication.
function inspectStoppedResourcePreflight(config,job){
 try{
  if(job.action!=='reconcile'||job.reconciliationTargetAction!=='resource-release'||!['testflight','google-play','public-worker','website'].includes(job.resourceId)||!Array.isArray(job.deviceIds)||job.deviceIds.length||!/^[a-f0-9-]{36}$/.test(job.targetJobId)||!/^[a-f0-9]{40}$/.test(job.sha)||!Number.isSafeInteger(job.expectedUpdatedAt))return false;
  const workspace=buildWorkspace(config,job.targetJobId);
  canonicalResourcePath(config,workspace.root);canonicalResourcePath(config,workspace.outputs);
  if(fs.readdirSync(workspace.root).sort().join(',')!=='outputs,resource-lifecycle.json'||fs.readdirSync(workspace.outputs).length)return false;
  const file=manifestPath(workspace),before=read(file),v=load(workspace);
  if(v.jobId!==job.targetJobId||v.source!==job.sha||v.resourceId!==job.resourceId||!v.finished||!v.completionAcknowledged||v.success!==false||v.completionProof?.updatedAt!==job.expectedUpdatedAt||!['failed','uncertain'].includes(v.completionProof.state)||v.sourceRoot!==null||v.laneLock!==null||v.children.length||v.observedChildren.length||v.publication!=='unknown'||v.publicationSettlement!==null||v.retainedReceipt!==null)return false;
  if(!processAbsent(v.owner)||!jobProcessesAbsent(workspace,v))return false;
  return read(file).equals(before)&&fs.readdirSync(workspace.outputs).length===0;
 }catch{return false;}
}
// A modern stopped attempt retains its closed lifecycle beside provenance.
// This validates native occurrence custody; the caller must still verify frozen
// source, owner and outputs. Web callers separately verify every retained bundle;
// this custody check never establishes absence or publication of those outputs.
function inspectStoppedResourcePreparation(config,job,source,closedAndroidLease=false){
 try{
  if(job.action!=='reconcile'||job.reconciliationTargetAction!=='resource-release'||!['testflight','google-play','public-worker'].includes(job.resourceId)||!Array.isArray(job.deviceIds)||job.deviceIds.length||!/^[a-f0-9-]{36}$/.test(job.targetJobId)||!/^[a-f0-9]{40}$/.test(job.sha)||!Number.isSafeInteger(job.expectedUpdatedAt))return false;
  const workspace=buildWorkspace(config,job.targetJobId);
  canonicalResourcePath(config,workspace.root);canonicalResourcePath(config,workspace.outputs);
  if(fs.readdirSync(workspace.root).sort().join(',')!=='outputs,resource-lifecycle.json,source-provenance.json')return false;
  const file=manifestPath(workspace),before=read(file),v=load(workspace);
  const acknowledged=v.completionAcknowledged&&v.success===false&&v.completionProof?.updatedAt===job.expectedUpdatedAt&&['failed','uncertain'].includes(v.completionProof.state);
  // Canonical reconciliation already requires the original target's expired lease.
  // No acknowledgement is invented: only a closed pre-upload Android occurrence
  // qualified by the caller's frozen adapter proof may use this separate case.
  const leaseLost=closedAndroidLease===true&&job.resourceId==='google-play'&&v.completionAcknowledged===false&&v.success===null&&v.completionProof===null&&Number.isSafeInteger(v.executionFinishedAt)&&v.executionFinishedAt>=v.createdAt&&job.expectedUpdatedAt>=v.executionFinishedAt;
  // A terminated Android owner can acknowledge failure after all held children
  // close, then exit before finally records executionFinishedAt. Only the exact
  // pre-upload adapter proof admits this read-only case; the caller also proves
  // empty outputs, no bundle, frozen source and no processes using the lane.
  // Preserve the unfinished record and publication uncertainty.
  const interruptedAndroidFinish=closedAndroidLease===true&&job.resourceId==='google-play'&&acknowledged&&!v.finished&&v.executionFinishedAt===null&&v.completionProof.state==='uncertain'&&v.observedChildren.length>0&&v.observedChildren.every(x=>x.closed);
  if(v.jobId!==job.targetJobId||v.source!==job.sha||v.resourceId!==job.resourceId||!(v.finished||interruptedAndroidFinish)||!(acknowledged||leaseLost)||v.sourceRoot!==source||!v.laneLock||!resourceLaneMatches(source,v.laneLock,job.sha)||!source.startsWith(pipelineRoot(config)+path.sep)||fs.existsSync(v.laneLock)||v.children.length||v.observedChildren.some(x=>!x.closed)||!['unknown','pending'].includes(v.publication)||v.publicationSettlement!==null||v.retainedReceipt!==null)return false;
  if(!processAbsent(v.owner)||!jobProcessesAbsent(workspace,v))return false;
  return read(file).equals(before);
 }catch{return false;}
}
function inspectResourcePayloads(config){
 const root=path.join(artifactRoot(config),'jobs'),rows=[],resources=[];
 if(!fs.existsSync(root))return{rows,resources};
 try{canonicalResourcePath(config,root);}catch{return{rows:[{action:'preserved',reason:'resource-job-root-custody-unavailable'}],resources};}
 for(const entry of fs.readdirSync(root,{withFileTypes:true})){
  if(!entry.isDirectory())continue;
  if(!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(entry.name)){rows.push({jobId:entry.name,action:'preserved',reason:'unknown-resource-directory'});continue;}
  const workspace=buildWorkspace(config,entry.name),file=manifestPath(workspace);if(!fs.existsSync(file))continue;
  try{canonicalResourcePath(config,workspace.root);const value=load(workspace);resources.push({workspace,value});}catch{rows.push({jobId:entry.name,action:'preserved',reason:'unknown-resource-lifecycle'});}
 }
 return{rows,resources};
}
function collectResourcePayloads(config){
 const {rows,resources}=inspectResourcePayloads(config),latest=new Map();
 for(const r of resources)if(r.value.success===true&&r.value.completionAcknowledged&&r.value.publication==='settled'&&r.value.publicationSettlement?.outcome==='settled-success'){const retained=latest.get(r.value.resourceId)||[];retained.push(r);retained.sort((a,b)=>b.value.createdAt-a.value.createdAt);latest.set(r.value.resourceId,retained.slice(0,2));}
 for(const r of resources){
  const {workspace}=r;let v=r.value;
  const preserve=reason=>rows.push({jobId:v.jobId,action:'preserved',reason});
  if(latest.get(v.resourceId)?.includes(r)){preserve('latest-resource-success');continue;}
  // A succeeded job is immutable: retries/reconciliation use a new occurrence.
  // An acknowledged failure remains uncertain and cannot retire payloads.
  if(!v.finished||!v.completionAcknowledged||v.completionProof?.state!=='succeeded'||v.publication!=='settled'||!v.publicationSettlement||!v.retainedReceipt){preserve('resource-outcome-unsettled');continue;}
  if(!v.sourceRoot||!v.laneLock||!v.sourceRoot.startsWith(pipelineRoot(config)+path.sep)||!resourceLaneMatches(v.sourceRoot,v.laneLock,v.source)||fs.existsSync(v.laneLock)){preserve('resource-source-lease-unavailable');continue;}
  if(!ownerMatchesOrAbsent(v.owner)||v.children.length){preserve('resource-process-protected');continue;}
  try{
   if(!jobProcessesAbsent(workspace,v))throw Error('Resource descendants remain');
   const proof=read(path.join(workspace.root,v.retainedReceipt.file),1048576);if(proof.length!==v.retainedReceipt.bytes||hash(proof)!==v.retainedReceipt.sha256)throw Error('Resource proof changed');
   if(!fs.existsSync(workspace.outputs))continue;
   canonicalResourcePath(config,workspace.outputs);
   if(process.platform!=='darwin')throw Error('Native resource open-file inventory unavailable');
   try{const open=execFileSync('/usr/sbin/lsof',['-nP','+D',workspace.outputs],{encoding:'utf8',timeout:5000,maxBuffer:1048576,stdio:['ignore','pipe','pipe']});if(open.trim())throw Error('Resource files open');}
   catch(error){if(error.status!==1||error.stderr?.toString().trim())throw error;}
   const fresh=load(workspace);if(JSON.stringify(fresh)!==JSON.stringify(v)||fs.existsSync(v.laneLock)||!ownerMatchesOrAbsent(v.owner)||!jobProcessesAbsent(workspace,v))throw Error('Resource ownership changed');
   canonicalResourcePath(config,workspace.outputs);
   fs.rmSync(workspace.outputs,{recursive:true});rows.push({jobId:v.jobId,action:'removed-resource-payload',resourceId:v.resourceId});
  }catch{preserve('resource-native-proof-unavailable');}
 }
 return rows;
}
module.exports={readResourceLifecycle:load,beginResourceLifecycle,recordResourceLane,recordResourceChild,markResourcePublicationPending,acknowledgeResourceCompletion,finishResourceLifecycle,inspectDownloadResourceClosure,inspectStoppedResourcePreflight,inspectStoppedResourcePreparation,inspectResourcePayloads,collectResourcePayloads};
