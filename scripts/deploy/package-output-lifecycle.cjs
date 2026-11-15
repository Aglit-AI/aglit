'use strict';
// Normal Mac package-output custody. This module never removes a payload.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const files=require('./package-receipt-files.cjs');
const {need,hash}=files;
const UUID=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const REFERENCE='AGLIT_PACKAGE_OUTPUT_OPERATION';
const NONCE='AGLIT_PACKAGE_OUTPUT_EXECUTION_NONCE';
const GROUP='AGLIT_PACKAGE_OUTPUT_GROUP';
function nativeSnapshot(){
 need(process.platform==='darwin'&&typeof process.getuid==='function','Native original Mac package custody required');
 const args=['-axo','pid=,ppid=,pgid=,uid=,comm='];
 const options={encoding:'utf8',timeout:5000,maxBuffer:2*1024*1024,env:{...process.env,LC_ALL:'C'},stdio:['ignore','pipe','pipe']};
 let result=spawnSync('/bin/ps',args,options);
 // A busy runner can delay ps. Retry only the reader and parse one complete,
 // fresh result before using it to authorize any package work.
 if(['ETIMEDOUT','EINTR','EAGAIN'].includes(result.error?.code))
  result=spawnSync('/bin/ps',args,{...options,timeout:15000});
 if(result.error||result.status!==0||result.signal||result.stderr){
  const category=result.error?.code==='ETIMEDOUT'?'timeout':result.error?'spawn-error':result.signal?'signal':result.status!==0?'nonzero-exit':'unexpected-stderr';
  const status=Number.isInteger(result.status)?result.status:'unavailable';
  const signal=typeof result.signal==='string'&&/^SIG[A-Z0-9]{1,16}$/.test(result.signal)?result.signal:'none';
  throw Error(`Complete native package process inventory required (${category}; status=${status}; signal=${signal})`);
 }
 const rows=[];
 for(const line of result.stdout.split(/\r?\n/)){
  if(!line.trim())continue;
  const match=/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(-?\d+)\s+(.+)$/.exec(line);
  need(match,'Native package process inventory is incomplete');
  const [pid,ppid,pgid,uid]=match.slice(1,5).map(Number);
  need([pid,ppid,pgid,uid].every(Number.isSafeInteger)&&pid>0&&ppid>=0&&pgid>=0&&uid>=-2147483648&&uid<=4294967295,'Native package occurrence unavailable');
  rows.push({pid,ppid,pgid,uid,commandSha256:hash(match[5])});
 }
 need(rows.length&&new Set(rows.map(row=>row.pid)).size===rows.length,'Unambiguous native package inventory required');
 return {rows,probePid:result.pid,sha256:hash(result.stdout)};
}
function occurrence(pid,snapshot=nativeSnapshot()){
 const row=snapshot.rows.find(value=>value.pid===pid);
 need(row&&row.uid===process.getuid(),'Original package process occurrence required');
 const result=spawnSync('/usr/bin/python3',[path.join(__dirname,'package-output-native-occurrence.py'),String(pid)],{encoding:'utf8',timeout:30000,maxBuffer:4096,stdio:['ignore','pipe','pipe']});
 if(result.error||result.status!==0||result.signal||result.stderr){
  const category=result.error?.code==='ETIMEDOUT'?'timeout':result.error?'spawn-error':result.signal?'signal':result.status!==0?'nonzero-exit':'unexpected-stderr';
  const status=Number.isInteger(result.status)?result.status:'unavailable';
  const signal=typeof result.signal==='string'&&/^SIG[A-Z0-9]{1,16}$/.test(result.signal)?result.signal:'none';
  throw Error(`High-precision native package occurrence required (${category}; status=${status}; signal=${signal})`);
 }
 const native=JSON.parse(result.stdout);
 need(native&&Object.keys(native).sort().join(',')==='pgid,pid,ppid,startMicroseconds,startSeconds,uid'&&['pid','ppid','pgid','uid'].every(key=>native[key]===row[key])&&/^[1-9]\d{0,19}$/.test(native.startSeconds)&&/^\d{1,6}$/.test(native.startMicroseconds)&&Number(native.startMicroseconds)<1000000,'Native package occurrence changed during inspection');
 return native;
}
const sameOccurrence=(a,b)=>a&&b&&['pid','pgid','uid','startSeconds','startMicroseconds'].every(key=>a[key]===b[key]);
function parseReference(raw){
 need(typeof raw==='string'&&Buffer.byteLength(raw)<=16384,'Bounded original package operation required');
 const reference=JSON.parse(raw);
 need(reference&&Object.keys(reference).sort().join(',')==='evidence,id,sha256'&&UUID.test(reference.id)&&/^[a-f0-9]{64}$/.test(reference.sha256),'Original package operation reference required');
 return reference;
}
function context(reference,{sourceRoot=path.resolve(__dirname,'../..'),frozen=false}={}){
 need(process.platform==='darwin','Native Mac package context required');
 need(reference&&UUID.test(reference.id)&&/^[a-f0-9]{64}$/.test(reference.sha256),'Original package allocation reservation required');
 const capsule=path.dirname(reference.evidence);files.directory(capsule,true);files.directory(path.dirname(capsule),true);
 const original=files.read(frozen?path.join(capsule,'original-operation.json'):reference.evidence);need(original&&original.sha256===reference.sha256,'Original package reservation changed');
 const record=JSON.parse(original.bytes);
 need(record.kind==='aglit-native-package-build-operation-v1'&&record.version===1&&record.id===reference.id&&['desktop-app','host-app'].includes(record.packageName)&&record.platform==='mac'&&record.sourceRoot===sourceRoot&&/^[a-f0-9]{40}$/.test(record.source)&&record.state==='building','Original active Mac package producer required');
 need(path.basename(reference.evidence)==='operation.json'&&path.basename(capsule)===record.id&&path.basename(path.dirname(capsule))==='.package-operations-'+record.packageName,'Private original package capsule required');
 // Older immutable reservations retain their existing behavior and are never
 // silently promoted into automatic physical-retirement authority.
 if(record.outputLifecycleVersion!==1)return null;
 const execution=path.join(capsule,'native-execution');
 return {reference,record,capsule,execution,sourceRoot};
}
function fromEnvironment(){
 if(process.platform!=='darwin'||process.env[REFERENCE]===undefined)return null;
 return context(parseReference(process.env[REFERENCE]));
}
function write(file,value){files.exclusive(file,JSON.stringify(value)+'\n');}
function read(file){const held=files.read(file);need(held,'Original package native record unavailable');return {held,value:JSON.parse(held.bytes)};}
function executionRecord(c){
 const result=read(path.join(c.execution,'root.json')),value=result.value;
 need(value.kind==='aglit-package-native-execution-v1'&&value.operationId===c.record.id&&value.reservationSha256===c.reference.sha256&&value.source===c.record.source&&UUID.test(value.nonce),'Package native execution binding changed');
 return result;
}
function awaitRootAdmission(c=fromEnvironment()){
 if(!c)return null;
 const deadline=Date.now()+30000;
 const pause=new Int32Array(new SharedArrayBuffer(4));
 for(;;){
  let root;
  try{root=executionRecord(c).value;}
  catch(error){
   // The parent atomically replaces the planned receipt at spawn. A reader
   // holding the original inode during that replacement must read it afresh.
   if(error.message!=='Package evidence changed')throw error;
  }
  if(root){
   need(root.nonce===process.env[NONCE]&&root.state!=='closed','Original package execution admission required');
   if(root.state==='spawned')return root;
  }
  const remaining=deadline-Date.now();
  need(remaining>0,'Original native package spawn is unconfirmed');
  Atomics.wait(pause,0,0,Math.min(20,remaining));
 }
}
function groupCommand(command,args,role){
 const c=fromEnvironment();if(!c)return {command,args};
 need(['heavy','finite'].includes(role)&&typeof command==='string'&&Array.isArray(args)&&args.every(arg=>typeof arg==='string'),'Original package workload command required');
 const root=awaitRootAdmission(c);
 const groups=path.join(c.execution,'groups');try{files.exclusiveDirectory(groups);}catch(error){if(error.code!=='EEXIST')throw error;files.directory(groups,true);}
 const id=crypto.randomUUID(),directory=path.join(groups,id);files.exclusiveDirectory(directory);
 // A durable pending slot exists before spawn. A delayed nested guardian can
 // never be missed merely because its parent command has already exited.
 write(path.join(directory,'admission.json'),{kind:'aglit-package-native-group-admission-v1',operationId:c.record.id,executionNonce:root.nonce,id,role,parent:occurrence(process.pid),createdAt:new Date().toISOString()});
 return {command:process.execPath,args:[path.join(__dirname,'package-output-native-group.cjs'),role,id,command,...args]};
}
function beginExecution(reference){
 const c=context(reference);if(!c)return null;
 files.exclusiveDirectory(c.execution);const owner=occurrence(process.pid),nonce=crypto.randomUUID();
 const root=path.join(c.execution,'root.json');
 let value={kind:'aglit-package-native-execution-v1',operationId:c.record.id,reservationSha256:reference.sha256,source:c.record.source,nonce,owner,state:'planned',createdAt:new Date().toISOString()};
 write(root,value);let expected=files.read(root),closed=false;
 const update=fields=>{need(!closed,'Original native execution already closed');value={...value,...fields};files.replace(root,JSON.stringify(value)+'\n',expected);expected=files.read(root);};
 return {
  env:{[REFERENCE]:JSON.stringify(reference),[NONCE]:nonce},
  spawned(child){need(child&&Number.isInteger(child.pid)&&child.pid>0,'Held original native package child required');update({state:'spawned',child:occurrence(child.pid)});},
  complete(result){
   need(result&&result.kind==='native-child-close'&&value.child&&result.pid===value.child.pid&&(Number.isInteger(result.exitCode)||typeof result.signal==='string'),'Held original package child close required');
   const proof=inspectGroups(c);update({state:'closed',childClose:{kind:result.kind,pid:result.pid,exitCode:result.exitCode,signal:result.signal},recordedGroups:proof.groups,recordedGroupsSha256:proof.sha256,nativeRecordedProcessGroupsClosedVerified:proof.closed,nativeDescendantClosureVerified:false,closedAt:new Date().toISOString()});closed=true;
   return {closed:proof.closed,file:root,sha256:expected.sha256};
  },
 };
}
async function beginGroup(role,id){
 const c=fromEnvironment();need(c&&['heavy','finite'].includes(role)&&UUID.test(process.env[NONCE]||''),'Original package group admission required');
 const deadline=Date.now()+30000;let root;
 for(;;){
  root=executionRecord(c).value;need(root.nonce===process.env[NONCE]&&root.state!=='closed','Original package execution changed');
  if(root.state==='spawned')break;
  need(Date.now()<deadline,'Original package execution spawn is unconfirmed');await new Promise(resolve=>setTimeout(resolve,20));
 }
 need(UUID.test(id||''),'Original pre-spawn package group identity required');
 const directory=path.join(c.execution,'groups',id);files.directory(directory,true);const admission=read(path.join(directory,'admission.json')),a=admission.value;
 need(a.kind==='aglit-package-native-group-admission-v1'&&a.operationId===c.record.id&&a.executionNonce===root.nonce&&a.id===id&&a.role===role,'Original package group admission changed');
 const snapshot=nativeSnapshot(),self=occurrence(process.pid,snapshot);need(self.pgid===self.pid&&sameOccurrence(occurrence(process.ppid,snapshot),a.parent),'Package guardian must hold its original admitted process group');
 // Every guardian is a descendant of the original held wrapper occurrence.
 let current=self;const seen=new Set();
 while(current.pid!==root.child.pid){need(!seen.has(current.pid),'Package guardian ancestry is ambiguous');seen.add(current.pid);current=snapshot.rows.find(row=>row.pid===current.ppid);need(current,'Original package wrapper ancestry unavailable');}
 need(sameOccurrence(occurrence(current.pid,snapshot),root.child),'Package guardian original wrapper changed');
 files.unchanged(path.join(directory,'admission.json'),admission.held);
 const entry={kind:'aglit-package-native-group-v1',operationId:c.record.id,executionNonce:root.nonce,id,role,admissionSha256:admission.held.sha256,guardian:self,createdAt:new Date().toISOString()};
 write(path.join(directory,'group.json'),entry);const admitted=files.read(path.join(directory,'group.json'));
 return {env:{[GROUP]:id},
  close(result){
   need(result&&result.kind==='native-child-close'&&Number.isInteger(result.pid)&&result.pid>0&&(Number.isInteger(result.exitCode)||typeof result.signal==='string'),'Held original workload child close required');
   files.unchanged(path.join(directory,'group.json'),admitted);
   const fresh=nativeSnapshot(),actual=occurrence(process.pid,fresh);need(sameOccurrence(self,actual),'Original group guardian changed');
   const others=fresh.rows.filter(row=>row.pgid===self.pgid&&row.pid!==self.pid&&row.pid!==fresh.probePid);
   if(others.length)return false;
   write(path.join(directory,'terminal.json'),{kind:'aglit-package-native-group-terminal-v1',operationId:c.record.id,executionNonce:root.nonce,id,groupSha256:admitted.sha256,guardian:self,childClose:result,nativeGroupOtherMembersAbsent:true,nativeSnapshotSha256:fresh.sha256,nativeDescendantClosureVerified:false,closedAt:new Date().toISOString()});return true;
  },
 };
}
function assertAllocation(reference){
 const c=context(reference);if(!c)return;
 const root=executionRecord(c).value,id=process.env[GROUP];need(root.state==='spawned'&&root.nonce===process.env[NONCE]&&UUID.test(id||''),'Original admitted package allocation context required');
 const group=read(path.join(c.execution,'groups',id,'group.json')).value;
 need(group.kind==='aglit-package-native-group-v1'&&group.operationId===c.record.id&&group.executionNonce===root.nonce&&group.id===id&&!fs.existsSync(path.join(c.execution,'groups',id,'terminal.json')),'Original active package group required');
 const snapshot=nativeSnapshot(),self=occurrence(process.pid,snapshot),guardian=occurrence(group.guardian.pid,snapshot);
 need(self.pgid===guardian.pgid&&sameOccurrence(guardian,group.guardian),'Allocation escaped its original native package group');
}
function inspectGroups(c){
 const groupsPath=path.join(c.execution,'groups');files.directory(groupsPath,true);const names=fs.readdirSync(groupsPath);need(names.length>0&&names.length<=1024&&names.every(name=>UUID.test(name)),'Bounded original package group inventory required');
 const root=executionRecord(c).value,snapshot=nativeSnapshot(),groups=[];let closed=true;
 for(const id of names.sort()){
  const directory=path.join(groupsPath,id);files.directory(directory,true);const admission=read(path.join(directory,'admission.json')),a=admission.value;
  need(a.kind==='aglit-package-native-group-admission-v1'&&a.operationId===c.record.id&&a.id===id&&a.executionNonce===root.nonce,'Original package group admission changed');
  let original;try{original=read(path.join(directory,'group.json'));}catch{closed=false;groups.push({id,closed:false,admissionSha256:admission.held.sha256});continue;}
  const g=original.value;need(g.kind==='aglit-package-native-group-v1'&&g.operationId===c.record.id&&g.id===id&&g.executionNonce===root.nonce&&g.admissionSha256===admission.held.sha256,'Original package group record changed');
  let terminal;try{terminal=read(path.join(directory,'terminal.json'));}catch{closed=false;groups.push({id,closed:false});continue;}
  const t=terminal.value;need(t.kind==='aglit-package-native-group-terminal-v1'&&t.operationId===c.record.id&&t.executionNonce===g.executionNonce&&t.id===id&&t.groupSha256===original.held.sha256&&sameOccurrence(t.guardian,g.guardian)&&t.nativeGroupOtherMembersAbsent===true&&t.nativeDescendantClosureVerified===false,'Original package group terminal proof changed');
  // A different live occurrence reusing the group number is unknown custody,
  // never a stale-owner exception or permission to signal that process.
  const present=snapshot.rows.filter(row=>row.pgid===g.guardian.pgid);if(present.length)closed=false;
  groups.push({id,closed:present.length===0,groupSha256:original.held.sha256,terminalSha256:terminal.held.sha256});
 }
 need(JSON.stringify(names.sort())===JSON.stringify(fs.readdirSync(groupsPath).sort()),'Package group admissions changed during closure inspection');
 return {closed,groups,sha256:hash(JSON.stringify(groups))};
}
function frozenContext(capsule,sourceRoot){
 const initial=files.read(path.join(capsule,'original-operation.json'));need(initial,'Original immutable package reservation unavailable');
 return context({id:path.basename(capsule),evidence:path.join(capsule,'operation.json'),sha256:initial.sha256},{sourceRoot,frozen:true});
}
module.exports={awaitRootAdmission,frozenContext,nativeSnapshot,occurrence,sameOccurrence,parseReference,context,fromEnvironment,groupCommand,beginExecution,beginGroup,assertAllocation,inspectGroups,REFERENCE,NONCE,GROUP};
