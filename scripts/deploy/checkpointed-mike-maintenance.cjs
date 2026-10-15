'use strict';
// Operator-side coordinator, never a runtime HTTP endpoint. The trusted guest adapter
// supplies existing cryptographic device admission, authenticated SDK observation,
// bounded launchctl operations, exact-PID signals and signed restart verification.
// No callbacks or executable paths are deserialized from the checkpoint.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const DEVICE = '17c125cde5b5f413';
const ACTIVE_SOURCE = 'a783deb6bf1a0424ec7cbfa6ba98f931107c6254';
const ROLLBACK_SOURCE = 'c9f7f61c11492ac429e63cd9b8dc0c667856e060';
const LABEL = 'ai.aglit.desktop.managed';
const WATCHDOG = 'ai.aglit.desktop.managed-supervisor-watchdog';
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
const id = value => typeof value === 'string' && /^[A-Za-z0-9._:-]{1,180}$/.test(value);
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const positive = value => Number.isSafeInteger(value) && value > 0;
function exact(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !keys.includes(key))) throw Error('Unknown maintenance metadata');
}
function processRecord(value) {
  exact(value,['pid','ppid','startedAt','executable']);
  if (!positive(value.pid) || !positive(value.ppid) || typeof value.startedAt !== 'string' ||
      !value.startedAt || value.startedAt.length > 100 || typeof value.executable !== 'string' ||
      !path.isAbsolute(value.executable) || /[\r\n\0]/.test(value.executable)) throw Error('Invalid process custody');
  return {pid:value.pid,ppid:value.ppid,startedAt:value.startedAt,executable:value.executable};
}
function serviceRecord(value, label) {
  exact(value,['label','plistPath','plistSha256','registered','disabled','pid']);
  if (value.label !== label || value.plistPath !== '/Users/admin/Library/LaunchAgents/'+label+'.plist' ||
      !digest(value.plistSha256) || typeof value.registered !== 'boolean' || typeof value.disabled !== 'boolean' ||
      !(value.pid === null || positive(value.pid))) throw Error('Invalid service custody');
  return {label,plistPath:value.plistPath,plistSha256:value.plistSha256,registered:value.registered,disabled:value.disabled,pid:value.pid};
}
function normalize(value) {
  exact(value,['deviceId','uid','publicKeyFingerprint','checkedAt','service','watchdog','runtime','processes','restore']);
  if (value.deviceId !== DEVICE || value.uid !== 501 || !digest(value.publicKeyFingerprint) ||
      !Number.isSafeInteger(value.checkedAt) || Math.abs(Date.now()-value.checkedAt)>15000) throw Error('Original guest identity or freshness unavailable');
  const service=serviceRecord(value.service,LABEL), watchdog=serviceRecord(value.watchdog,WATCHDOG);
  exact(value.runtime,['controllerPid','activePid','rollbackPid','activeGenerationId','rollbackGenerationId','activeSource','rollbackSource']);
  const runtime=value.runtime;
  if (![runtime.controllerPid,runtime.activePid,runtime.rollbackPid].every(positive) ||
      new Set([runtime.controllerPid,runtime.activePid,runtime.rollbackPid]).size!==3 ||
      !id(runtime.activeGenerationId) || !id(runtime.rollbackGenerationId) || runtime.activeGenerationId===runtime.rollbackGenerationId ||
      runtime.activeSource!==ACTIVE_SOURCE || runtime.rollbackSource!==ROLLBACK_SOURCE) throw Error('Known signed runtime pair changed');
  if (!Array.isArray(value.processes) || !value.processes.length || value.processes.length>256) throw Error('Invalid owned scope');
  const processes=value.processes.map(processRecord).sort((a,b)=>a.pid-b.pid), records=new Map(processes.map(p=>[p.pid,p]));
  if(records.size!==processes.length)throw Error('Duplicate process custody');
  const roots=[runtime.controllerPid,runtime.activePid,runtime.rollbackPid];
  if(roots.some(pid=>!records.has(pid)))throw Error('Missing runtime root');
  for(const record of processes){
    let current=record.pid;const seen=new Set();
    while(!roots.includes(current)){
      if(seen.has(current)||!records.has(current))throw Error('Process has unknown ancestry');
      seen.add(current);current=records.get(current).ppid;
    }
  }
  exact(value.restore,['appPath','source','codeDirectoryHash','signatureVerified','canonicalPlistVerified']);
  const restore=value.restore;
  if(typeof restore.appPath!=='string'||!restore.appPath.startsWith('/Applications/')||path.normalize(restore.appPath)!==restore.appPath||!restore.appPath.endsWith('/Aglit AI.app')||
      restore.source!==ACTIVE_SOURCE||typeof restore.codeDirectoryHash!=='string'||!/^[a-f0-9]{40,64}$/.test(restore.codeDirectoryHash)||
      restore.signatureVerified!==true||restore.canonicalPlistVerified!==true) throw Error('Signed registered restart target unavailable');
  return {deviceId:DEVICE,uid:501,publicKeyFingerprint:value.publicKeyFingerprint,service,watchdog,runtime:{...runtime},processes,restore:{...restore}};
}
function references(value) {
  if(!Array.isArray(value)||value.length>10000)throw Error('Invalid task checkpoint');
  for(const row of value){
    exact(row,['taskId','runId','sessionId','state','ownerPid','leaseExpiresAt']);
    if(!id(row.taskId)||![row.runId,row.sessionId].every(x=>x===null||id(x))||!id(row.state)||
        !(row.ownerPid===null||positive(row.ownerPid))||!(row.leaseExpiresAt===null||Number.isSafeInteger(row.leaseExpiresAt)))throw Error('Invalid task continuation reference');
  }
  return value;
}
function privateDirectory(directory) {
  if(!path.isAbsolute(directory))throw Error('Absolute private checkpoint directory required');
  const stat=fs.lstatSync(directory);
  if(!stat.isDirectory()||stat.isSymbolicLink()||stat.uid!==process.getuid()||(stat.mode&0o077))throw Error('Checkpoint directory must be owner-private');
  if(fs.realpathSync(directory)!==directory)throw Error('Checkpoint ancestry contains a link');
}
function writePrivate(file, value) {
  const fd=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);
  try{fs.writeFileSync(fd,JSON.stringify(value)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
}
function verifyBackup(backup, service, directory) {
  exact(backup,['path','sha256']);
  if(typeof backup.path!=='string'||path.dirname(backup.path)!==directory||backup.sha256!==service.plistSha256)throw Error('Invalid private service backup');
  const fd=fs.openSync(backup.path,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try{const stat=fs.fstatSync(fd);if(!stat.isFile()||stat.uid!==process.getuid()||(stat.mode&0o077)||stat.size>1024*1024||hash(fs.readFileSync(fd))!==backup.sha256)throw Error('Service backup changed');}
  finally{fs.closeSync(fd);}
  return backup;
}
function readPrivate(file, expectedHash) {
  if(!digest(expectedHash))throw Error('Exact checkpoint digest required');
  privateDirectory(path.dirname(file));
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try{
    const stat=fs.fstatSync(fd);
    if(!stat.isFile()||stat.uid!==process.getuid()||(stat.mode&0o077)||stat.size>4*1024*1024)throw Error('Unsafe checkpoint');
    const bytes=fs.readFileSync(fd);
    if(hash(bytes)!==expectedHash)throw Error('Checkpoint bytes changed');
    return JSON.parse(bytes);
  }finally{fs.closeSync(fd);}
}
function adapterContract(adapter) {
  for(const name of ['observe','verifyLease','checkpointTasks','checkpointService','suspendService','signalExactProcess','readProcess','readDescendants','restoreService','verifyRecovery'])
    if(typeof adapter?.[name]!=='function')throw Error('Trusted bounded guest adapter required: '+name);
}
async function prepare({adapter,directory}) {
  adapterContract(adapter);privateDirectory(directory);
  // observe must verify the seeded device private/public-key fingerprint through
  // existing admission and use authenticated loopback SDK status, never claimed IDs.
  const before=normalize(await adapter.observe());
  if(!before.service.registered||before.service.disabled||before.service.pid!==before.runtime.controllerPid)throw Error('Registered controller owner mismatch');
  const taskReferences=references(await adapter.checkpointTasks());
  // These operations persist original plist bytes privately without logging environment.
  const serviceBackup=verifyBackup(await adapter.checkpointService(before.service,directory),before.service,directory);
  const watchdogBackup=verifyBackup(await adapter.checkpointService(before.watchdog,directory),before.watchdog,directory);
  if(!same(normalize(await adapter.observe()),before))throw Error('Runtime changed during checkpoint');
  const receipt={version:1,id:crypto.randomUUID(),createdAt:Date.now(),before,taskReferences,serviceBackup,watchdogBackup};
  const file=path.join(directory,'mike-maintenance-'+receipt.id+'.json');writePrivate(file,receipt);
  return {mode:'checkpoint',file,sha256:hash(fs.readFileSync(file)),id:receipt.id,processCount:before.processes.length,taskReferenceCount:taskReferences.length};
}
async function apply({adapter,file,sha256,checkpointId}) {
  adapterContract(adapter);
  const receipt=readPrivate(file,sha256);
  exact(receipt,['version','id','createdAt','before','taskReferences','serviceBackup','watchdogBackup']);
  if(receipt.version!==1||!id(checkpointId)||receipt.id!==checkpointId||!Number.isSafeInteger(receipt.createdAt)||
      Date.now()-receipt.createdAt>5*60*1000||receipt.createdAt>Date.now())throw Error('Fresh exact checkpoint required');
  references(receipt.taskReferences);
  verifyBackup(receipt.serviceBackup,receipt.before.service,path.dirname(file));
  verifyBackup(receipt.watchdogBackup,receipt.before.watchdog,path.dirname(file));
  // normalize rechecks schema using a fresh timestamp without trusting it as live evidence.
  const before=normalize({...receipt.before,checkedAt:Date.now()});
  if(!same(normalize(await adapter.observe()),before))throw Error('Maintenance compare-and-swap failed');
  const journal=path.join(path.dirname(file),receipt.id+'.apply');
  fs.mkdirSync(journal,{mode:0o700}); // Exclusive; ambiguous or failed attempts never replay.
  let phase=0;
  const note=(event,extra={})=>writePrivate(path.join(journal,String(++phase)+'.json'),{event,at:Date.now(),...extra});
  const guard=async()=>{await adapter.verifyLease({deviceId:DEVICE,checkpointId});};
  const identity = record=>({pid:record.pid,startedAt:record.startedAt,executable:record.executable});
  const matches=(current,record)=>current&&same(identity(processRecord(current)),identity(record));
  try{
    await guard();
    if(!same(normalize(await adapter.observe()),before))throw Error('Maintenance state changed before interruption');
    note('checkpoint-accepted');
    // Adapter must bootout only this exact existing service, preserve disabled
    // state, and verify its registration stopped; never bootout a whole domain.
    if(before.watchdog.registered){await adapter.suspendService(before.watchdog);note('watchdog-suspended');}
    await guard();await adapter.suspendService(before.service);note('managed-service-suspended');
    const owned=new Map(before.processes.map(record=>[record.pid,record]));
    // Service shutdown may already remove/reparent children. Match starttime+exe,
    // not current PPID, only after initial ancestry CAS proved their original owner.
    for(const record of [...before.processes].reverse()){
      await guard();
      const current=await adapter.readProcess(record.pid);
      if(current===null)continue;
      if(!matches(current,record))throw Error('PID was reused; preserve new owner');
      const descendants=await adapter.readDescendants(record.pid);
      if(!Array.isArray(descendants)||descendants.some(row=>!owned.has(row.pid)||!matches(row,owned.get(row.pid))))throw Error('New process ownership unknown; preserve descendants');
      await adapter.signalExactProcess(identity(record),'SIGTERM');
      note('owned-process-signalled',{pid:record.pid});
    }
    const deadline=Date.now()+15000;
    while(true){
      await guard();let alive=0;
      for(const record of before.processes){const current=await adapter.readProcess(record.pid);if(current&&matches(current,record))alive++;}
      if(alive===0)break;
      if(Date.now()>=deadline)throw Error('Owned process closure unverified; no escalation');
      await new Promise(resolve=>setTimeout(resolve,200));
    }
    note('original-process-scope-closed');await guard();
    // restoreService must CAS original plist hash, validate the exact signed restore
    // target again, then bootstrap only the original gui/501 service registration.
    await adapter.restoreService(before.service,receipt.serviceBackup,before.restore);
    note('managed-service-restored');
    const recovery=await adapter.verifyRecovery({deviceId:DEVICE,publicKeyFingerprint:before.publicKeyFingerprint,source:ACTIVE_SOURCE,original:before,taskReferences:receipt.taskReferences});
    if(recovery?.verified!==true)throw Error('Actual original identity/runtime recovery unverified');
    if(before.watchdog.registered){await adapter.restoreService(before.watchdog,receipt.watchdogBackup,null);note('watchdog-restored');}
    note('recovered',{source:ACTIVE_SOURCE});
    return {success:true,checkpointId,journal,source:ACTIVE_SOURCE};
  }catch(error){
    // No speculative bootstrap into an unknown surviving scope, flag clearing,
    // SIGKILL, background recovery or automatic lease reclamation.
    note('incomplete',{reason:String(error.message).slice(0,300),requiresOperatorRecovery:true});
    throw Object.assign(Error('Checkpointed maintenance incomplete; inspect private journal'),{journal,requiresOperatorRecovery:true});
  }
}
module.exports={prepare,apply};
