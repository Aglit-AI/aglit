'use strict';
// Original new-format package readers and retirement share one admission lock.
// This is an input-scope contract, not a claim about descendant genealogy.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const files=require('./package-receipt-files.cjs');
const allocation=require('./package-output-allocation.cjs');
const lifecycle=require('./package-output-lifecycle.cjs');
const {execFileSync}=require('node:child_process');
const {need,hash}=files;
const UUID=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const CONSUMERS=Object.freeze({
 'github-publication-input':'package-publication-stage.cjs',
 'github-existing-publication-input':'github-package-release.cjs',
 'npm-staging-publication-input':'npm-desktop-runtime-release.cjs',
 'r2-customer-input':'desktop-release-storage.cjs',
 'public-cohort-zip-input':'verify-package-release-cohort.cjs',
 'pipeline-controller-archive-input':'pipeline-release-archive-copy.cjs',
 'pipeline-controller-app-input':'pipeline-artifacts.cjs',
 'pipeline-customer-download-input':'pipeline-customer-download-release.cjs',
 'pipeline-host-native-input':'pipeline-host-producer.cjs',
 'pipeline-host-admission-publication-input':'pipeline-host-producer-admission.cjs',
 'host-cd-native-input':'packages/desktop-app/scripts/cd-native-inputs.cjs',
});
// CLOSED v1 scopes from these exact reviewed implementations retain their
// input-scope semantics after source checkout advancement/removal. This list
// never releases an active, missing-terminal or malformed scope.
const HISTORICAL_HOST_INPUT_READER='packages/host-app/scripts/cd-native-inputs.cjs';
const CLOSED_V1=Object.freeze({
 'github-publication-input':['b16056c2b5e1cce5f383d45c45942f1c807ec38427a4ff232d4225b679b29771'],
 'github-existing-publication-input':['eda58bf6f623be84110d911558faad85e1c8e82de7f2cb4be3a7e501a5df4f54','b4ece1a6b12531b21cee59b18b58252632c34680e8639d07f14d5285dc2b35ee'],
 'r2-customer-input':['80d51c3fdb2ffa2edd9a1f6123a8d310042d303e9411509eca20c5a2b4515099'],
 'public-cohort-zip-input':['af2c3346e2f731abc1c319af52d442f16c6b0fd4bd3be10737e271ea4722a6f2'],
 'pipeline-controller-archive-input':['2dda83afb8fe9785f9de6fc5b2e0f3bec55ff481ef68e2bdc025e3331100e2f6'],
 'pipeline-controller-app-input':['ad4e06e08d68a5ecb32f4772602710186c9600d28d9c8e932641a28ef9e7ea50'],
});
// Future reviewed helper versions may add exact compatible v2 helper digests.
const CLOSED_V2_HELPERS=Object.freeze(['2fbbbe68ed115541d9e566f3b4492bec137d2df21654d627d683c89fd3e20e8e','43b89c08461f2c7823ee88d333bd997bc2fc42232b9fdde8be9fd6e725a30c0b','5b302f9715249d67c68303f8772f9e0ab7fa8f0bf12634f055192cf0add08e49','90a67a075c44f6e8d149a644e989976fcd9f7c1e1805ba729cfaa1edb0c8418b','0f6eb0a488fc4acd9f7bac7aa35755c79e1a2578f0f09d8b0f40dfc59a61b75b','b655c8b03576ad58da2990dedb2cedee8488cda096e7829468da8c4dec2614ee']);
const gitCache=new Map();let gitCacheBytes=0;
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function nativeOwner(v){return v&&Object.keys(v).sort().join(',')==='pgid,pid,ppid,startMicroseconds,startSeconds,uid'&&['pid','ppid','pgid','uid'].every(k=>Number.isSafeInteger(v[k]))&&v.pid>1&&v.ppid>=0&&v.pgid>0&&v.uid===process.getuid()&&/^[1-9]\d{0,19}$/.test(v.startSeconds)&&/^\d{1,6}$/.test(v.startMicroseconds)&&Number(v.startMicroseconds)<1000000;}
function read(file){const raw=files.read(file);need(raw,'Original package reader record unavailable');return {raw,value:JSON.parse(raw.bytes)};}
function locate(input){
 if(process.platform!=='darwin')return null;
 files.canonical(input);let parent=fs.lstatSync(input).isDirectory()?input:path.dirname(input);
 for(let i=0;i<12;i++){
  const pointer=files.read(path.join(parent,'allocation-owner.json'));
  if(pointer){
   const owner=JSON.parse(pointer.bytes);
   need(owner.kind==='aglit-normal-package-output-owner-v1'&&Object.keys(owner).sort().join(',')==='allocationSha256,capsule,id,kind'&&UUID.test(owner.id)&&/^[a-f0-9]{64}$/.test(owner.allocationSha256),'Original package input owner changed');
   const a=allocation.original(owner.capsule,owner.allocationSha256);
   need(a.id===owner.id&&a.payloadRoot===parent&&(input===a.outputs.outputDirectory||input.startsWith(a.outputs.outputDirectory+path.sep)||a.packageName==='host-app'&&[a.outputs.customerOutput,a.outputs.controllerOutput].some(root=>input===root||input.startsWith(root+path.sep))),'Exact original package input scope required');
   const c=lifecycle.frozenContext(a.capsule,a.sourceRoot);need(c&&c.record.allocationSha256===owner.allocationSha256,'Original package input custody changed');
   need(equal(allocation.directoryIdentity(a.artifactRoot),a.artifactRootIdentity)&&equal(allocation.device(a.artifactRoot),a.device),'Original package input root/device changed');
   const made=read(path.join(a.capsule,'allocated.json')).value;
   need(made.kind==='aglit-normal-package-output-created-v1'&&made.id===a.id&&equal(made.payloadIdentity,allocation.directoryIdentity(a.payloadRoot)),'Original package input allocation changed');
   return {allocation:a,context:c,allocationSha256:owner.allocationSha256};
  }
  if(parent===path.dirname(parent))break;parent=path.dirname(parent);
 }
 // This reader does not adopt an unowned legacy output into retirement.
 return null;
}
function sameDirectory(a,b){return ['dev','ino','mode','uid','gid','birthtimeNs'].every(k=>a[k]===b[k]);}
function createLock(capsule){
 files.directory(capsule,true);need(UUID.test(path.basename(capsule)),'Original package operation identity required');const directory=path.join(capsule,'.output-admission-lock');
 files.exclusiveDirectory(directory);const created=fs.lstatSync(directory,{bigint:true});let fd,owner;
 try{
  fd=fs.openSync(directory,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  const held=fs.fstatSync(fd,{bigint:true});
  owner={kind:'aglit-normal-package-admission-lock-v1',version:1,id:path.basename(capsule),capsule,owner:lifecycle.occurrence(process.pid),createdAt:new Date().toISOString()};
  files.exclusive(path.join(directory,'owner.json'),JSON.stringify(owner)+'\n');const record=files.read(path.join(directory,'owner.json'));let closed=false;
  return {directory,owner,
   assertHeld(){need(!closed&&sameDirectory(fs.fstatSync(fd,{bigint:true}),held)&&sameDirectory(fs.lstatSync(directory,{bigint:true}),held),'Original package admission lock changed');files.unchanged(path.join(directory,'owner.json'),record);need(lifecycle.sameOccurrence(lifecycle.occurrence(process.pid),owner.owner),'Original package admission owner changed');},
   close(){
    if(closed)return;try{this.assertHeld();need(equal(fs.readdirSync(directory).sort(),['owner.json']),'Package admission lock has unknown members');
    fs.unlinkSync(path.join(directory,'owner.json'));files.syncDirectory(directory);fs.rmdirSync(directory);files.syncDirectory(capsule);
    }finally{closed=true;if(fd!==undefined)fs.closeSync(fd);fd=undefined;}
   },
  };
 }catch(error){
  if(fd!==undefined)fs.closeSync(fd);
  // Only this initializer's still-empty inode can be removed on failure.
  // A recorded owner or another directory remains protected.
  try{if(sameDirectory(created,fs.lstatSync(directory,{bigint:true}))&&fs.readdirSync(directory).length===0){fs.rmdirSync(directory);files.syncDirectory(capsule);}}catch{}
  throw error;
 }
}
// Only abandoned admission metadata is moved. Reader-use records and payloads
// remain untouched, and a missing terminal reader record continues to protect inputs.
function admissionOwnerAbsent(owner){
 need(nativeOwner(owner),'Original admission owner occurrence required');
 const snapshot=lifecycle.nativeSnapshot();
 // A reused PID is deliberately deferred too; no live numeric actor is touched.
 if(snapshot.rows.some(row=>row.pid===owner.pid))throw Object.assign(Error('Original admission owner is live or PID is reused'),{code:'EEXIST'});
 return snapshot.sha256;
}
function recoveryGate(capsule){
 need(process.platform==='darwin','Native admission recovery required');
 const file=path.join(capsule,'.output-admission-recovery.lock');files.canonical(file);
 const fd=fs.openSync(file,fs.constants.O_RDWR|fs.constants.O_CREAT|fs.constants.O_NOFOLLOW,0o600);
 try{
  const held=fs.fstatSync(fd,{bigint:true});
  need(held.isFile()&&held.nlink===1n&&held.uid===BigInt(process.getuid())&&!(held.mode&0o077n)&&held.size===0n&&sameDirectory(held,fs.lstatSync(file,{bigint:true})),'Original private admission recovery gate required');
  // Darwin flock belongs to this shared open-file description. The short child
  // exits naturally; this parent retains the kernel lock until fd is closed.
  try{execFileSync('/usr/bin/python3',['-I','-S','-c','import fcntl,os,stat; s=os.fstat(3); assert stat.S_ISREG(s.st_mode) and s.st_uid==os.getuid() and s.st_nlink==1 and not s.st_flags and not s.st_mode&0o077 and s.st_size==0; fcntl.flock(3, fcntl.LOCK_EX | fcntl.LOCK_NB)'],{stdio:['ignore','ignore','pipe',fd],timeout:5000,maxBuffer:4096});}
  catch{throw Object.assign(Error('Admission recovery serialization unavailable'),{code:'EEXIST'});}
  need(sameDirectory(held,fs.fstatSync(fd,{bigint:true}))&&sameDirectory(held,fs.lstatSync(file,{bigint:true})),'Admission recovery gate changed');
  return ()=>fs.closeSync(fd);
 }catch(error){fs.closeSync(fd);throw error;}
}
// Fence an incomplete initializer only after its original producer and every
// registered reader are closed. Keep the original directory, never its payload.
function recoverIncompleteLock(capsule){
 const closeGate=recoveryGate(capsule);let fd;
 try{
  files.directory(capsule,true);
  const directory=path.join(capsule,'.output-admission-lock');files.directory(directory,true);
  fd=fs.openSync(directory,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  const held=fs.fstatSync(fd,{bigint:true});
  const operation=files.read(path.join(capsule,'operation.json'));
  need(operation,'Original incomplete lock producer required');const o=JSON.parse(operation.bytes);
  need(o.id===path.basename(capsule)&&o.sourceRoot&&['built','build-attention'].includes(o.state),'Incomplete lock producer remains active');
  const c=lifecycle.frozenContext(capsule,o.sourceRoot);
  const root=files.read(path.join(c.execution,'root.json'));need(root,'Original native closure required');
  const n=JSON.parse(root.bytes);
  const assertClosed=()=>{
   need(n.state==='closed'&&n.nativeRecordedProcessGroupsClosedVerified===true&&
    n.nativeDescendantClosureVerified===false&&lifecycle.inspectGroups(c).closed,'Original native groups remain open');
   const uses=inspectUses(capsule);
   need(uses.complete&&uses.active.length===0&&uses.unknownReaders.length===0,'Incomplete lock has retained readers');
   files.unchanged(path.join(capsule,'operation.json'),operation);
   files.unchanged(path.join(c.execution,'root.json'),root);
   need(sameDirectory(held,fs.fstatSync(fd,{bigint:true}))&&
    sameDirectory(held,fs.lstatSync(directory,{bigint:true}))&&fs.readdirSync(directory).length===0,'Incomplete lock changed');
   // A stopped initializer with an open directory handle remains protected.
   let output='';
   try{output=execFileSync('/usr/sbin/lsof',['-nP','-Fpn','+D',directory],{encoding:'utf8',timeout:10000,maxBuffer:65536});}
   catch(error){need(error.status===1&&!error.stdout&&!error.stderr,'Incomplete lock native use unavailable');}
   need(!output.split('\n').some(line=>line.startsWith('p')&&line!=='p'+process.pid),'Incomplete lock is in native use');
  };
  assertClosed();
  const history=path.join(capsule,'admission-lock-recoveries');
  try{files.exclusiveDirectory(history);}catch(error){if(error.code!=='EEXIST')throw error;}files.directory(history,true);
  need(fs.readdirSync(history).length<96,'Incomplete lock recovery history bound reached');
  const id=crypto.randomUUID(),claimed=path.join(history,id);
  const intent={kind:'aglit-incomplete-package-lock-fence-v1',id,capsule,originalDirectory:directory,
   claimedDirectory:claimed,operationSha256:operation.sha256,nativeRootSha256:root.sha256,
   originalDirectoryIdentity:['dev','ino','mode','uid','gid','birthtimeNs'].map(key=>String(held[key])),
   payloadsTouched:false,descendantClosureInferred:false,createdAt:new Date().toISOString()};
  files.exclusive(path.join(history,id+'.intent.json'),JSON.stringify(intent)+'\n');
  assertClosed();fs.renameSync(directory,claimed);files.syncDirectory(capsule);files.syncDirectory(history);
  need(sameDirectory(held,fs.lstatSync(claimed,{bigint:true})),'Fenced incomplete lock changed');
  files.exclusive(path.join(history,id+'.complete.json'),JSON.stringify({kind:'aglit-incomplete-package-lock-fence-complete-v1',id,capsule,intentSha256:hash(JSON.stringify(intent)+'\n'),payloadsTouched:false,completedAt:new Date().toISOString()})+'\n');
  return {id,intent:path.join(history,id+'.intent.json'),complete:path.join(history,id+'.complete.json')};
 }finally{if(fd!==undefined)fs.closeSync(fd);closeGate();}
}
function recoverAbandonedLock(capsule){
 const directory=path.join(capsule,'.output-admission-lock');
 const first=files.read(path.join(directory,'owner.json'));
 if(!first)return recoverIncompleteLock(capsule);const initial=JSON.parse(first.bytes);
 need(initial&&Object.keys(initial).sort().join(',')==='capsule,createdAt,id,kind,owner,version'&&initial.kind==='aglit-normal-package-admission-lock-v1'&&initial.version===1&&initial.id===path.basename(capsule)&&initial.capsule===capsule&&nativeOwner(initial.owner)&&Number.isFinite(Date.parse(initial.createdAt)),'Unknown admission lock remains protected');
 admissionOwnerAbsent(initial.owner);const closeGate=recoveryGate(capsule);let held;
 try{
  files.directory(directory,true);held=fs.openSync(directory,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);const original=fs.fstatSync(held,{bigint:true});
  need(sameDirectory(original,fs.lstatSync(directory,{bigint:true}))&&equal(fs.readdirSync(directory).sort(),['owner.json']),'Admission lock namespace changed');
  files.unchanged(path.join(directory,'owner.json'),first);const beforeInventorySha256=admissionOwnerAbsent(initial.owner);
  const history=path.join(capsule,'admission-lock-recoveries');try{files.exclusiveDirectory(history);}catch(error){if(error.code!=='EEXIST')throw error;files.directory(history,true);}
  const names=fs.readdirSync(history);need(names.length<96&&names.every(name=>/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}(?:[.](?:intent|complete)[.]json)?$/.test(name)),'Admission recovery history bound or schema changed');
  const id=crypto.randomUUID(),claimed=path.join(history,id),identity=['dev','ino','mode','uid','gid','birthtimeNs'].map(key=>String(original[key]));
  const intent={kind:'aglit-normal-package-admission-recovery-v1',version:1,id,capsule,originalDirectory:directory,claimedDirectory:claimed,originalDirectoryIdentity:identity,originalOwnerSha256:first.sha256,originalOwner:initial.owner,beforeNativeInventorySha256:beforeInventorySha256,recoverer:lifecycle.occurrence(process.pid),createdAt:new Date().toISOString(),descendantClosureInferred:false};
  files.exclusive(path.join(history,id+'.intent.json'),JSON.stringify(intent)+'\n');
  files.unchanged(path.join(directory,'owner.json'),first);need(sameDirectory(original,fs.fstatSync(held,{bigint:true}))&&sameDirectory(original,fs.lstatSync(directory,{bigint:true})),'Original admission directory changed');admissionOwnerAbsent(initial.owner);
  // The stable kernel gate serializes all recovery implementations. Legacy
  // clients cannot remove another owner's lock and can only win a fresh mkdir
  // after this move; the subsequent ordinary createLock preserves that winner.
  fs.renameSync(directory,claimed);files.syncDirectory(capsule);files.syncDirectory(history);
  need(sameDirectory(original,fs.fstatSync(held,{bigint:true}))&&sameDirectory(original,fs.lstatSync(claimed,{bigint:true})),'Claimed original admission directory changed');const moved=files.read(path.join(claimed,'owner.json'));need(moved&&moved.stamp===first.stamp&&moved.bytes.equals(first.bytes),'Claimed original owner changed');
  const afterNativeInventorySha256=admissionOwnerAbsent(initial.owner);files.exclusive(path.join(history,id+'.complete.json'),JSON.stringify({kind:'aglit-normal-package-admission-recovery-complete-v1',version:1,id,capsule,intentSha256:hash(JSON.stringify(intent)+'\n'),afterNativeInventorySha256,completedAt:new Date().toISOString(),descendantClosureInferred:false,payloadsTouched:false})+'\n');
  return {id,intent:path.join(history,id+'.intent.json'),complete:path.join(history,id+'.complete.json')};
 }finally{if(held!==undefined)fs.closeSync(held);closeGate();}
}
function lock(capsule){
 try{return createLock(capsule);}catch(error){if(error.code!=='EEXIST')throw error;}
 const recovery=recoverAbandonedLock(capsule),admission=createLock(capsule);
 return Object.assign(admission,{abandonedLockRecovery:recovery});
}
async function waitLock(capsule,waitMs=10000){
 const deadline=Date.now()+waitMs;
 for(;;){try{return lock(capsule);}catch(error){if(error.code!=='EEXIST'||Date.now()>=deadline)throw error;await new Promise(resolve=>setTimeout(resolve,25));}}
}
function sourceRelative(name){
 need(['package-output-use.cjs',HISTORICAL_HOST_INPUT_READER,...Object.values(CONSUMERS)].includes(name),'Closed package reader source path required');
 return name.includes('/')?name:'scripts/deploy/'+name;
}
function ownedSource(basename){
 const file=path.join(__dirname,'../..',sourceRelative(basename));files.canonical(file);const before=fs.lstatSync(file,{bigint:true});
 need(before.isFile()&&before.nlink===1n&&before.uid===BigInt(process.getuid())&&!(before.mode&0o022n)&&before.size>0n&&before.size<=2n*1024n*1024n,'Original package reader source required');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{const stamp=s=>['dev','ino','mode','uid','gid','nlink','size','mtimeNs','ctimeNs'].map(k=>String(s[k]));const bytes=fs.readFileSync(fd);need(equal(stamp(before),stamp(fs.fstatSync(fd,{bigint:true})))&&equal(stamp(before),stamp(fs.lstatSync(file,{bigint:true})))&&BigInt(bytes.length)===before.size,'Package reader source changed');return {bytes,sha256:hash(bytes),ctimeNs:before.ctimeNs,birthtimeNs:before.birthtimeNs};}finally{fs.closeSync(fd);}
}
function sourceHash(consumer){const basename=CONSUMERS[consumer];need(basename,'Closed original package reader contract required');return ownedSource(basename).sha256;}
function gitSource(args){
 const env={...process.env,GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0',GCM_INTERACTIVE:'never'};for(const key of ['GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE'])delete env[key];
 return execFileSync('git',['-c','core.fsmonitor=false','-c','diff.autoRefreshIndex=false','-c','credential.interactive=false',...args],{cwd:path.resolve(__dirname,'../..'),env,timeout:5000,maxBuffer:2*1024**2,stdio:['ignore','pipe','pipe']});
}
function gitBlob(source,basename){
 need(/^[a-f0-9]{40}$/.test(source),'Exact reader source blob required');const key=source+':'+sourceRelative(basename);if(gitCache.has(key))return gitCache.get(key);
 const bytes=gitSource(['show',key]);need(bytes.length>0&&bytes.length<=2*1024**2,'Bounded original reader blob required');
 if(gitCache.size<64&&gitCacheBytes+bytes.length<=8*1024**2){gitCache.set(key,bytes);gitCacheBytes+=bytes.length;}return bytes;
}
function readerProvenance(consumer,consumerSourceSha256){
 const readerSourceRoot=path.resolve(__dirname,'../..'),helper=ownedSource('package-output-use.cjs'),readerHelperSha256=helper.sha256;let readerSource=null,readerSourceQualified=false;
 try{const native=lifecycle.occurrence(process.pid),started=BigInt(native.startSeconds)*1000000000n+BigInt(native.startMicroseconds)*1000n,reader=ownedSource(CONSUMERS[consumer]);need(helper.ctimeNs<=started&&helper.birthtimeNs<=started&&reader.ctimeNs<=started&&reader.birthtimeNs<=started&&reader.sha256===consumerSourceSha256,'Reader source changed after original process began');const source=gitSource(['rev-parse','HEAD']).toString('utf8').trim();need(/^[a-f0-9]{40}$/.test(source),'Exact reader revision required');need(hash(gitBlob(source,CONSUMERS[consumer]))===consumerSourceSha256&&hash(gitBlob(source,'package-output-use.cjs'))===readerHelperSha256&&gitSource(['rev-parse','HEAD']).toString('utf8').trim()===source,'Reader bytes differ from original committed source');readerSource=source;readerSourceQualified=true;}catch{/* Git-less/staged tooling still reads under a protected exact source scope. */}
 return {readerSourceRoot,readerSource,readerHelperSha256,readerSourceQualified};
}
function closedCompatible(v){
 if(v.version===1)return CLOSED_V1[v.consumer]?.includes(v.consumerSourceSha256)===true;
 if(v.readerSourceQualified!==true)return false;
 const helper=ownedSource('package-output-use.cjs').sha256;
 if(v.readerHelperSha256!==helper&&!CLOSED_V2_HELPERS.includes(v.readerHelperSha256))return false;
 if(v.readerHelperSha256===helper&&sourceHash(v.consumer)===v.consumerSourceSha256)return true;
 try{if(hash(gitBlob(v.readerSource,'package-output-use.cjs'))!==v.readerHelperSha256)return false;}catch{return false;}
 const paths=v.consumer==='host-cd-native-input'?[CONSUMERS[v.consumer],HISTORICAL_HOST_INPUT_READER]:[CONSUMERS[v.consumer]];
 return paths.some(file=>{try{return hash(gitBlob(v.readerSource,file))===v.consumerSourceSha256;}catch{return false;}});
}
function beginHeld(located,input,consumer,held,preparedReference){
 const {allocation:a,context:c,allocationSha256}=located;
 let result;
 try{
  held.assertHeld();const consumerSourceSha256=sourceHash(consumer);need(equal(locate(input).allocation,a),'Original package input allocation changed');
  const execution=read(path.join(c.execution,'root.json')).value;
  need(execution.state==='closed'&&execution.nativeRecordedProcessGroupsClosedVerified===true&&execution.nativeDescendantClosureVerified===false&&lifecycle.inspectGroups(c).closed,'Original package producer remains active');
  const current=read(path.join(a.capsule,'operation.json')).value;
  need(current.kind==='aglit-native-package-build-operation-v1'&&current.id===a.id&&current.outputLifecycleVersion===1&&current.allocationSha256===allocationSha256,'Original package input operation required');
  if(preparedReference){
   need(['github-existing-publication-input','r2-customer-input','pipeline-customer-download-input'].includes(consumer)&&equal(preparedReference,c.reference)&&current.state==='building','Exact original build-to-reader reservation required');
   const bound=require('./package-build-receipt.cjs').assertBuildReservation(preparedReference,a.packageName,'mac',a.sourceRoot,c.record.source,c.record.resourceJobId??undefined);
   need(bound.allocation&&equal(bound.allocation,a),'Original prepared package input allocation changed');
  }else need(current.state==='built','Original completed package input required');
  files.canonical(input);need(fs.existsSync(input),'Original package input was retired');
  const uses=path.join(a.capsule,'reader-uses');try{files.exclusiveDirectory(uses);}catch(error){if(error.code!=='EEXIST')throw error;files.directory(uses,true);}
  const names=fs.readdirSync(uses);need(names.length<4096&&names.every(name=>UUID.test(name)),'Original package reader evidence bound reached');
  const id=crypto.randomUUID(),directory=path.join(uses,id);files.exclusiveDirectory(directory);
  const value={kind:'aglit-normal-package-reader-use-v2',version:2,...readerProvenance(consumer,consumerSourceSha256),id,operationId:a.id,allocationSha256,originalOperationSha256:c.reference.sha256,consumer,consumerSourceSha256,inputPaths:[input],owner:lifecycle.occurrence(process.pid),createdAt:new Date().toISOString()};
  files.exclusive(path.join(directory,'use.json'),JSON.stringify(value)+'\n');const original=files.read(path.join(directory,'use.json'));let closed=false;
  const complete=admission=>{
   try{
    need(!closed,'Original package reader input scope already closed');admission.assertHeld();files.unchanged(path.join(directory,'use.json'),original);need(lifecycle.sameOccurrence(lifecycle.occurrence(process.pid),value.owner),'Original package reader owner changed');
    files.exclusive(path.join(directory,'terminal.json'),JSON.stringify({kind:'aglit-normal-package-reader-terminal-v2',version:2,id,operationId:a.id,useSha256:original.sha256,owner:value.owner,inputScopeClosed:true,nativeDescendantClosureVerified:false,completedAt:new Date().toISOString()})+'\n');closed=true;
   }finally{admission.close();}
  };
  result={async close(){return complete(await waitLock(a.capsule));},closeSync(){return complete(waitLockSync(a.capsule));}};
 }finally{held.close();}
 return result;
}
function waitLockSync(capsule,waitMs=10000){
 const deadline=Date.now()+waitMs;for(;;){try{return lock(capsule);}catch(error){if(error.code!=='EEXIST'||Date.now()>=deadline)throw error;Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,25);}}
}
async function begin(input,consumer){const located=locate(input);return located?beginHeld(located,input,consumer,await waitLock(located.allocation.capsule)):null;}
async function beginOwnedPaths(inputs,consumer){
 need(Object.hasOwn(CONSUMERS,consumer),'Closed original package reader contract required');
 const uses=[],seen=new Set();let closed=false,busy=false;
 const scope={
  async add(paths){
   need(!closed&&!busy&&Array.isArray(paths)&&paths.length<=32,'Bounded open package input scope required');busy=true;
   try{
    const pending=[...new Set(paths)].sort();need(pending.every(input=>typeof input==='string'),'Canonical package input paths required');
    for(const input of pending)files.canonical(input);
    need(seen.size+pending.filter(input=>!seen.has(input)).length<=32,'Package input scope path bound reached');
    // Each registration is durable under its original output lock before the
    // caller may read that path. No two admission locks are held together.
    for(const input of pending)if(!seen.has(input)){const use=await begin(input,consumer);if(use)uses.push(use);seen.add(input);}
   }finally{busy=false;}
  },
  async close(){
   need(!closed&&!busy,'Original package input scope is not closable');closed=true;
   const errors=[];for(const use of uses.slice().reverse())try{await use.close();}catch(error){errors.push(error);}
   if(errors.length)throw Error('Original package reader terminal evidence incomplete; inputs remain protected');
  },
 };
 try{await scope.add(inputs);return scope;}catch(error){try{await scope.close();}catch{/* Preserve incomplete registrations. */}throw error;}
}
async function beginPrepared(input,consumer,reference){need(reference&&Object.keys(reference).sort().join(',')==='evidence,id,sha256'&&UUID.test(reference.id)&&/^[a-f0-9]{64}$/.test(reference.sha256),'Original prepared package reservation required');const located=locate(input);need(located,'Original prepared package input required');return beginHeld(located,input,consumer,await waitLock(located.allocation.capsule),reference);}
function beginSync(input,consumer){const located=locate(input);return located?beginHeld(located,input,consumer,waitLockSync(located.allocation.capsule)):null;}
function withReadSync(input,consumer,callback){
 const use=beginSync(input,consumer);let unresolved=false;try{const value=callback();if(value&&typeof value.then==='function'){unresolved=true;throw Error('Synchronous package reader returned unresolved work; input scope preserved');}return value;}finally{if(use&&!unresolved)try{use.closeSync();}catch{console.warn('[PackageOutput] Input scope completed; original reader cleanup evidence deferred.');}}
}
async function withRead(input,consumer,callback){
 const use=await begin(input,consumer);
 try{return await callback();}finally{if(use)try{await use.close();}catch{console.warn('[PackageOutput] Input scope completed; original reader cleanup evidence deferred.');}}
}
// A validated v2 terminal closes the registered input scope. Historical source
// qualification stays unchanged; once both recorded native actors are absent,
// it must not reserve an unselected payload forever. Retirement still requires
// fresh selectors and the component's independent native file/inode checks.
function closedReaderActorsAbsent(value,closed,rows){
 if(!closed||value?.version!==2||!nativeOwner(value.owner)||!Array.isArray(rows)||rows.length===0||rows.some(row=>!Number.isSafeInteger(row.pid)||row.pid<1||!Number.isSafeInteger(row.pgid)||row.pgid<0))return false;
 return !rows.some(row=>row.pid===value.owner.pid||row.pgid===value.owner.pgid);
}
function inspectUses(capsule){
 const directory=path.join(capsule,'reader-uses'),initial=files.read(path.join(capsule,'original-operation.json'));need(initial,'Original package operation unavailable');const operation=JSON.parse(initial.bytes);
 if(!fs.existsSync(directory))return {complete:true,uses:[],active:[],unknownReaders:[],controls:[],sha256:hash('[]')};
 files.directory(directory,true);const names=fs.readdirSync(directory).sort();need(names.length<=4096&&names.every(n=>UUID.test(n)),'Bounded original package reader inventory required');
 const uses=[],active=[],unknownReaders=[],controls=[];
 for(const id of names){
  const root=path.join(directory,id);files.directory(root,true);const entry=read(path.join(root,'use.json')),v=entry.value;
  need(([1,2].includes(v.version))&&Object.keys(v).sort().join(',')===(v.version===1?'allocationSha256,consumer,consumerSourceSha256,createdAt,id,inputPaths,kind,operationId,originalOperationSha256,owner,version':'allocationSha256,consumer,consumerSourceSha256,createdAt,id,inputPaths,kind,operationId,originalOperationSha256,owner,readerHelperSha256,readerSource,readerSourceQualified,readerSourceRoot,version')&&nativeOwner(v.owner)&&Number.isFinite(Date.parse(v.createdAt))&&v.kind==='aglit-normal-package-reader-use-v'+v.version&&v.id===id&&v.operationId===operation.id&&v.originalOperationSha256===initial.sha256&&v.allocationSha256===operation.allocationSha256&&Object.hasOwn(CONSUMERS,v.consumer)&&/^[a-f0-9]{64}$/.test(v.consumerSourceSha256)&&Array.isArray(v.inputPaths)&&v.inputPaths.length===1&&path.isAbsolute(v.inputPaths[0])&&path.normalize(v.inputPaths[0])===v.inputPaths[0],'Unknown package reader record protected');
  if(v.version===2)need(typeof v.readerSourceRoot==='string'&&path.isAbsolute(v.readerSourceRoot)&&path.normalize(v.readerSourceRoot)===v.readerSourceRoot&&/^[a-f0-9]{64}$/.test(v.readerHelperSha256)&&typeof v.readerSourceQualified==='boolean'&&(v.readerSourceQualified?/^[a-f0-9]{40}$/.test(v.readerSource):v.readerSource===null),'Unknown original reader provenance protected');
  const leafs=fs.readdirSync(root).sort();need(equal(leafs,['use.json'])||equal(leafs,['terminal.json','use.json']),'Unknown package reader evidence protected');
  const terminal=files.read(path.join(root,'terminal.json'));let closed=false;
  if(terminal){const t=JSON.parse(terminal.bytes);need(Object.keys(t).sort().join(',')==='completedAt,id,inputScopeClosed,kind,nativeDescendantClosureVerified,operationId,owner,useSha256,version'&&Number.isFinite(Date.parse(t.completedAt))&&t.kind==='aglit-normal-package-reader-terminal-v'+v.version&&t.version===v.version&&t.id===id&&t.operationId===operation.id&&t.useSha256===entry.raw.sha256&&equal(t.owner,v.owner)&&t.inputScopeClosed===true&&t.nativeDescendantClosureVerified===false,'Unknown package reader close protected');closed=true;}
  controls.push({path:path.join(root,'use.json'),sha256:entry.raw.sha256,terminalSha256:terminal?.sha256||null});const row={id,inputPaths:v.inputPaths,owner:v.owner,consumer:v.consumer,closed};uses.push(row);if(!closed)active.push(row);if(closed&&!closedCompatible(v)){
   const native=lifecycle.nativeSnapshot();
   if(closedReaderActorsAbsent(v,closed,native.rows))controls.push({path:path.join(root,'use.json'),historicalSourceQualification:false,nativeClosedInputScope:{owner:v.owner,ownerAbsent:true,groupAbsent:true,descendantGenealogyClaimed:false}});
   else unknownReaders.push({id,consumer:v.consumer,reason:'reader-source-version-unqualified'});
  }
 }
 need(equal(names,fs.readdirSync(directory).sort()),'Package reader registrations changed');return {complete:unknownReaders.length===0,uses,active,unknownReaders,controls,sha256:hash(JSON.stringify({controls,unknownReaders}))};
}
function adoptedConsumers({includeNativeInputReaders=false}={}){
 need(typeof includeNativeInputReaders==='boolean','Explicit native input adoption inventory required');
 // The public cohort verifier was removed in 2d877038997277de0bb78df1be521daa52ec2256.
 // Keep its historical consumer/closed-scope contracts above, but do not require
 // a deleted executable as current adoption. Selected legacy copies are still
 // explicitly protected by the reference projection.
 const nativeInputs=new Set(['pipeline-host-native-input','pipeline-host-admission-publication-input','host-cd-native-input']);
 return Object.entries(CONSUMERS).filter(([consumer])=>consumer!=='public-cohort-zip-input'&&(includeNativeInputReaders||!nativeInputs.has(consumer))).map(([consumer,basename])=>{const file=path.join(__dirname,'../..',sourceRelative(basename));try{const bytes=fs.readFileSync(file),adopted=bytes.includes(Buffer.from("'"+consumer+"'"))&&bytes.includes(Buffer.from('package-output-use.cjs'));return {consumer,file,sourceSha256:sourceHash(consumer),adopted};}catch{return {consumer,file,adopted:false};}});
}
module.exports={locate,lock,waitLock,waitLockSync,begin,beginOwnedPaths,beginPrepared,beginSync,withRead,withReadSync,inspectUses,closedReaderActorsAbsent,adoptedConsumers,CONSUMERS};
