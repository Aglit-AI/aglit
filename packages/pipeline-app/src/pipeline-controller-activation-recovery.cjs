'use strict';
// Recover stranded prepared intents through original committed custody or the
// owner-free replacement path. Never synthesize an execution grant or handoff.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {performance}=require('node:perf_hooks');
const {nativeProcessIdentity}=require('../scripts/package-cd-dispatcher.cjs');
const {validateManifest,verifyManifest}=require('./pipeline-controller-manifest.cjs');
const files=require('../../../scripts/deploy/package-receipt-files.cjs');
const sha=value=>crypto.createHash('sha256').update(value).digest('hex');
const json=value=>JSON.stringify(value),same=(a,b)=>json(a)===json(b);
const need=value=>{if(!value)throw Error('Prepared controller activation recovery custody unavailable');};
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const closed=(value,keys)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===keys.slice().sort().join(',');
function held(file,maximum=2*1024*1024){
 files.canonical(file);const s=fs.lstatSync(file,{bigint:true}),stamp=x=>[x.dev,x.ino,x.uid,x.gid,x.mode,x.nlink,x.size,x.mtimeNs,x.ctimeNs].join(':');
 need(s.isFile()&&!s.isSymbolicLink()&&s.uid===BigInt(process.getuid())&&s.nlink===1n&&!(s.mode&0o077n)&&s.size>0n&&s.size<=BigInt(maximum));
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
 try{need(stamp(s)===stamp(fs.fstatSync(fd,{bigint:true})));const buffer=Buffer.alloc(Number(s.size)+1),length=fs.readSync(fd,buffer,0,buffer.length,0),bytes=buffer.subarray(0,length);need(BigInt(length)===s.size&&stamp(s)===stamp(fs.fstatSync(fd,{bigint:true}))&&stamp(s)===stamp(fs.lstatSync(file,{bigint:true})));return {bytes,value:JSON.parse(bytes),sha256:sha(bytes),assertCurrent(){const current=held(file,maximum);need(current.stamp===stamp(s)&&current.bytes.equals(bytes));},stamp:stamp(s)};}finally{fs.closeSync(fd);}
}
function absent(file){files.canonical(file);try{fs.lstatSync(file);need(false);}catch(error){if(error.code!=='ENOENT')throw error;}}
function identity(pid){const actual=nativeProcessIdentity(pid);need(typeof actual.birth==='string'&&actual.birth);return actual;}
function exited(pid){try{process.kill(pid,0);return false;}catch(error){return error.code==='ESRCH';}}
function previousBoot(parent){
 try{
  if(!/^[A-Za-z]{3} [A-Za-z]{3}\s+\d{1,2} \d{2}:\d{2}:\d{2} \d{4}$/.test(parent.birth))return false;
  const value=require('node:child_process').execFileSync('/usr/sbin/sysctl',['-n','kern.boottime'],{encoding:'utf8',timeout:3000,maxBuffer:1024}).trim();
  const match=/^\{ sec = (\d+), usec = \d+ \} .+$/.exec(value),birth=Date.parse(parent.birth),boot=match&&Number(match[1])*1000;
  return Number.isFinite(birth)&&Number.isSafeInteger(boot)&&boot<=Date.now()&&birth+1000<boot;
 }catch{return false;}
}
// Parents record themselves under <stateRoot>/controller-parents (the
// production state root is the shared custody root itself). A parent from
// before per-profile records wrote only the shared root, so a non-production
// profile also proves every shared held record that names a worker inside
// this profile, or names no worker at all, exactly as its own records.
function priorParentsClosed(stateRoot,current){
 const custody=require('./pipeline-controller-custody.cjs');
 const own=custody.profileControllerParentRoot(stateRoot),shared=custody.sharedControllerParentRoot();
 const deadline=performance.now()+5000;
 const records=[];
 const scan=(root,select)=>{
  files.directory(root,true);const names=fs.readdirSync(root);need(names.length<=(root===own?512:4096));
  for(const name of names){
   need(performance.now()<=deadline);
   need(/^\d+-[a-f0-9]{64}\.json$/.test(name));const record=held(path.join(root,name),32768).value;
   if(!select||select(record))records.push({name,record});
  }
 };
 if(own===shared)scan(own);
 else{
  // An absent own directory only means no parent of this profile has written
  // one yet; the shared pass below still covers parents from before the split.
  let present=true;try{fs.lstatSync(own);}catch(error){if(error.code!=='ENOENT')throw error;present=false;}
  if(present)scan(own);
  const profile=path.resolve(stateRoot,'..','..')+path.sep;
  scan(shared,record=>record?.phase!=='closed'&&(!record?.worker||typeof record.worker.entry!=='string'||path.resolve(record.worker.entry).startsWith(profile)));
 }
 for(const {name,record} of records){
  need(performance.now()<=deadline);
  need(record.version===1&&closed(record.parent,['pid','birth'])&&Number.isSafeInteger(record.parent.pid)&&record.parent.pid>1&&typeof record.parent.birth==='string'&&record.parent.birth.length>0&&record.parent.birth.length<=96&&!/[\x00-\x1f\x7f]/.test(record.parent.birth)&&name===record.parent.pid+'-'+sha(record.parent.birth)+'.json');
  need(record.phase==='closed'?closed(record,['version','parent','phase']):record.phase==='held'&&closed(record,['version','parent','phase','worker']));
  if(same(record.parent,current))continue;
  need(['held','closed'].includes(record.phase)&&performance.now()<=deadline);const prior=nativeProcessIdentity(record.parent.pid);
  need(performance.now()<=deadline&&prior.birth!==record.parent.birth);
  // A worker cannot survive its parent's prior OS boot. Its PID may now belong
  // to an unrelated system service; retain same-boot and unknown occurrences.
  if(record.phase==='held')need(closed(record.worker,['pid','entry','manifestSha256'])&&Number.isSafeInteger(record.worker.pid)&&record.worker.pid>1&&path.isAbsolute(record.worker.entry)&&/^[a-f0-9]{64}$/.test(record.worker.manifestSha256)&&(exited(record.worker.pid)||previousBoot(record.parent)));
 }
}
function emptyCatalog(stateRoot,state,binding){
 need(closed(state,['version','repositories','pipelines','controllerActivation','controllerDrain'])&&state.version===1);
 need(closed(state.repositories,[])&&closed(state.pipelines,[]));
 const drain=state.controllerDrain,prior=state.controllerActivation;
 need(closed(drain,['drainId','requestedAt'])&&uuid.test(drain.drainId)&&typeof drain.requestedAt==='string'&&Number.isFinite(Date.parse(drain.requestedAt)));
 need(closed(prior,['version','id','manifestSha256','previousStateSha256'])&&prior.version===1&&uuid.test(prior.id)&&prior.id!==binding.id&&/^[a-f0-9]{64}$/.test(prior.manifestSha256)&&/^[a-f0-9]{64}$/.test(prior.previousStateSha256));
 absent(path.join(stateRoot,'controller-handoffs',drain.drainId+'.json'));
 const external=path.join(stateRoot,'external/index.json');let snapshot;
 try{snapshot=held(external);}catch(error){if(error.code!=='ENOENT')throw error;}
 if(snapshot){const value=snapshot.value;need(Object.keys(value).every(key=>['version','authorizations','requests','active','bindings'].includes(key))&&value.version===1&&closed(value.authorizations,[])&&closed(value.requests,[])&&Array.isArray(value.active)&&!value.active.length&&(!Object.hasOwn(value,'bindings')||closed(value.bindings,[])));}
 return ()=>{absent(path.join(stateRoot,'controller-handoffs',drain.drainId+'.json'));if(snapshot)snapshot.assertCurrent();else absent(external);};
}
function prepared(selection){
 need(closed(selection,['version','phase','candidate','handoff','activation','stateSha256'])&&selection.version===1&&selection.phase==='prepared'&&selection.handoff===null);
 need(closed(selection.candidate,['root','manifest'])&&path.isAbsolute(selection.candidate.root));
 const manifest=validateManifest(selection.candidate.manifest),binding=selection.activation;
 need(closed(binding,['version','id','manifestSha256','previousStateSha256'])&&binding.version===1&&uuid.test(binding.id)&&binding.manifestSha256===sha(json(manifest))&&binding.previousStateSha256===selection.stateSha256);
 return binding;
}
function recoveryRecord(proof){
 need(closed(proof,['version','kind','previousSelection','previousSelectionSha256','catalogSha256','parent','worker','manifestSha256'])&&proof.version===1&&proof.kind==='unclosed-prepared-controller-activation');
 for(const key of ['previousSelectionSha256','catalogSha256','manifestSha256'])need(typeof proof[key]==='string'&&/^[a-f0-9]{64}$/.test(proof[key]));
 for(const key of ['parent','worker'])need(closed(proof[key],['pid','birth'])&&Number.isSafeInteger(proof[key].pid)&&proof[key].pid>1&&typeof proof[key].birth==='string'&&proof[key].birth.length>0&&proof[key].birth.length<=96&&!/[\x00-\x1f\x7f]/.test(proof[key].birth));
 need(proof.parent.pid!==proof.worker.pid);
 const old=prepared(proof.previousSelection);need(sha(json(proof.previousSelection))===proof.previousSelectionSha256&&old.previousStateSha256===proof.catalogSha256&&old.manifestSha256!==proof.manifestSha256);
}
// Reopen an earlier committed activation of the SAME installed worker only for
// its normal drain/owner handoff. The newer prepared intent never reached the
// catalog. Nonempty history and admitted owners belong to the worker protocol;
// they must not be replaced by the empty-catalog activation recovery below.
function committedPreparedActivation(stateRoot,selected){
 need(process.platform==='darwin');
 if(selected.handoff!==null)return;
 files.directory(stateRoot,true);
 const selection=held(path.join(stateRoot,'controller-selection.json')),catalog=held(path.join(stateRoot,'state.json'));
 need(same(selection.value,selected)&&selection.bytes.equals(Buffer.from(json(selected))));
 const intent=prepared(selected),state=catalog.value,prior=state.controllerActivation;
 if(!state.controllerDrain||same(prior,intent))return;
 need(intent.previousStateSha256===catalog.sha256);
 need(closed(prior,['version','id','manifestSha256','previousStateSha256'])&&prior.version===1&&uuid.test(prior.id)&&prior.id!==intent.id&&
  prior.manifestSha256===intent.manifestSha256&&/^[a-f0-9]{64}$/.test(prior.previousStateSha256));
 const drain=state.controllerDrain;
 need(closed(drain,['drainId','requestedAt'])&&uuid.test(drain.drainId)&&typeof drain.requestedAt==='string'&&Number.isFinite(Date.parse(drain.requestedAt)));
 const parent=identity(process.pid);
 const assertCurrent=()=>{
  selection.assertCurrent();catalog.assertCurrent();
  need(verifyManifest(selected.candidate.root,selected.candidate.manifest).manifestSha256===intent.manifestSha256);
  absent(path.join(stateRoot,'controller-handoffs',drain.drainId+'.json'));
  need(same(identity(process.pid),parent));priorParentsClosed(stateRoot,parent);
 };
 assertCurrent();return {binding:prior,stateSha256:catalog.sha256,assertCurrent};
}
function prepareReplacement(stateRoot,selected,candidate){
 need(process.platform==='darwin');
 // Ordinary prepared activations retain their original reconciliation path.
 if(selected.handoff!==null)return;
 files.directory(stateRoot,true);
 const selection=held(path.join(stateRoot,'controller-selection.json')),catalog=held(path.join(stateRoot,'state.json'));
 need(same(selection.value,selected)&&selection.bytes.equals(Buffer.from(json(selected))));
 if(!Object.hasOwn(catalog.value,'controllerDrain'))return;
 const old=prepared(selected),parent=identity(process.pid);
 need(verifyManifest(selected.candidate.root,selected.candidate.manifest).manifestSha256===old.manifestSha256);
 verifyManifest(candidate.root,candidate.manifest);
 // The catalog commit can precede the parent's ready checkpoint. Reopen that
 // exact worker and close its saved drain normally; it is not an uncommitted
 // activation and must never receive a replacement activation over this state.
 if(same(catalog.value.controllerActivation,old))return;
 need(old.previousStateSha256===catalog.sha256&&old.manifestSha256===catalog.value.controllerActivation?.manifestSha256);
 const assertEmpty=emptyCatalog(stateRoot,catalog.value,old);priorParentsClosed(stateRoot,parent);
 const nextManifest=validateManifest(candidate.manifest);need(sha(json(nextManifest))!==old.manifestSha256);
 // A failed checkpoint is durable uncertainty, not permission to issue another
 // activation UUID over the same original catalog on every background tick.
 const history=path.join(stateRoot,'controller-activation-recoveries');
 if(fs.existsSync(history)){files.directory(history,true);const names=fs.readdirSync(history),deadline=performance.now()+5000;need(names.length<=512);for(const name of names){need(performance.now()<=deadline);need(uuid.test(name.slice(0,-5))&&name.endsWith('.json'));const prior=held(path.join(history,name),4*1024*1024).value;recoveryRecord(prior);need(prior.catalogSha256!==catalog.sha256&&prior.previousSelectionSha256!==selection.sha256&&performance.now()<=deadline);}}

 const assertCurrent=()=>{selection.assertCurrent();catalog.assertCurrent();verifyManifest(selected.candidate.root,selected.candidate.manifest);verifyManifest(candidate.root,candidate.manifest);assertEmpty();need(same(identity(process.pid),parent));priorParentsClosed(stateRoot,parent);};
 return {selectionBytes:selection.bytes,assertCurrent,record(next,binding){
  assertCurrent();need(next.verified.manifestSha256===binding.manifestSha256&&binding.previousStateSha256===catalog.sha256);
  const worker=identity(next.child.pid);need(worker.pid!==parent.pid);
  const root=path.join(stateRoot,'controller-activation-recoveries');try{fs.mkdirSync(root,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}files.directory(root,true);
  files.exclusive(path.join(root,binding.id+'.json'),json({version:1,kind:'unclosed-prepared-controller-activation',previousSelection:selected,previousSelectionSha256:selection.sha256,catalogSha256:catalog.sha256,parent,worker,manifestSha256:binding.manifestSha256}));assertCurrent();
 }};
}
function recoverPreparedActivation(stateRoot,binding,state){
 need(process.platform==='darwin'&&typeof process.send==='function'&&process.connected===true&&process.ppid>1);
 const worker=identity(process.pid),parent=identity(process.ppid),selection=held(path.join(stateRoot,'controller-selection.json')),catalog=held(path.join(stateRoot,'state.json'));
 const actual=prepared(selection.value);need(same(actual,binding)&&catalog.sha256===binding.previousStateSha256&&catalog.bytes.equals(Buffer.from(json(state))));
 const checkpoint=held(path.join(stateRoot,'controller-activation-recoveries',binding.id+'.json'),4*1024*1024),proof=checkpoint.value;
 need(closed(proof,['version','kind','previousSelection','previousSelectionSha256','catalogSha256','parent','worker','manifestSha256'])&&proof.version===1&&proof.kind==='unclosed-prepared-controller-activation'&&same(proof.parent,parent)&&same(proof.worker,worker)&&proof.manifestSha256===binding.manifestSha256&&proof.catalogSha256===catalog.sha256);
 const old=prepared(proof.previousSelection);verifyManifest(proof.previousSelection.candidate.root,proof.previousSelection.candidate.manifest);need(sha(json(proof.previousSelection))===proof.previousSelectionSha256&&old.previousStateSha256===catalog.sha256&&old.manifestSha256===state.controllerActivation?.manifestSha256);
 const entry=path.join(selection.value.candidate.root,selection.value.candidate.manifest.entry);need(path.resolve(process.argv[1])===entry&&fs.realpathSync(entry)===entry);
 const verified=verifyManifest(selection.value.candidate.root,selection.value.candidate.manifest);need(verified.manifestSha256===binding.manifestSha256);
 const retention=held(path.join(stateRoot,'controller-parents',parent.pid+'-'+sha(parent.birth)+'.json'),32768),record=retention.value;
 need(record.version===1&&record.phase==='held'&&same(record.parent,parent)&&closed(record.worker,['pid','entry','manifestSha256'])&&record.worker.pid===worker.pid&&record.worker.entry===entry&&record.worker.manifestSha256===binding.manifestSha256);
 const assertEmpty=emptyCatalog(stateRoot,state,binding);
 const assertCurrent=()=>{selection.assertCurrent();catalog.assertCurrent();checkpoint.assertCurrent();retention.assertCurrent();verifyManifest(proof.previousSelection.candidate.root,proof.previousSelection.candidate.manifest);verifyManifest(selection.value.candidate.root,selection.value.candidate.manifest);assertEmpty();need(process.connected===true&&same(identity(process.pid),worker)&&same(identity(process.ppid),parent));priorParentsClosed(stateRoot,parent);};
 assertCurrent();return {commit(next){need(same(next,{...state,controllerActivation:binding,controllerDrain:undefined}));assertCurrent();const before=files.read(path.join(stateRoot,'state.json'));need(before.sha256===catalog.sha256);files.replace(path.join(stateRoot,'state.json'),json(next),before,assertCurrent);}};
}
// Read-only native proof. The supervisor supplies its own actual occurrence;
// the explicit argument also permits bounded diagnostics, never an admission.
function assertPriorControllerParentsClosed(stateRoot,current=identity(process.pid)){
 need(process.platform==='darwin'&&closed(current,['pid','birth'])&&same(current,identity(current.pid)));
 priorParentsClosed(stateRoot,current);
}
module.exports={committedPreparedActivation,prepareReplacement,recoverPreparedActivation,assertPriorControllerParentsClosed};
