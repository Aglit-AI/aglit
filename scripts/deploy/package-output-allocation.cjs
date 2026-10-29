'use strict';
// Only new normal Mac package outputs use this original allocation contract.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const files=require('./package-receipt-files.cjs');
const {artifactRoot}=require('./pipeline-build-workspace.cjs');
const UUID=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const need=files.need;
function stamp(s){return ['dev','ino','mode','uid','gid','nlink','size','birthtimeNs','mtimeNs','ctimeNs'].map(k=>String(s[k]));}
function directoryIdentity(p){files.directory(p);const s=fs.lstatSync(p,{bigint:true});return ['ino','mode','uid','gid','birthtimeNs'].map(k=>String(s[k]));}
function configuration(sourceRoot,home,selectedFile){
 const file=selectedFile||process.env.AGLIT_PIPELINE_RUNNER_CONFIG||path.join(home,'.aglit-ai/pipeline/config.json');files.canonical(file);
 let held;try{held=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);}catch(error){
  need(error.code==='ENOENT'&&!process.env.AGLIT_PIPELINE_RUNNER_CONFIG,'Original package output configuration unavailable');
  return {file,absent:true,selectedRoot:artifactRoot({repo:sourceRoot,stateDirectory:path.join(home,'.aglit-ai/pipeline'),releasePipelineDirectory:require('./pipeline-storage-paths.cjs').buildRoot(home)})};
 }
 try{
  const before=fs.fstatSync(held,{bigint:true});need(before.isFile()&&before.uid===BigInt(process.getuid())&&before.nlink===1n&&!(before.mode&0o077n)&&before.size>0n&&before.size<=1048576n,'Private original package output configuration required');
  const raw=fs.readFileSync(held);need(BigInt(raw.length)===before.size&&JSON.stringify(stamp(before))===JSON.stringify(stamp(fs.fstatSync(held,{bigint:true})))&&JSON.stringify(stamp(before))===JSON.stringify(stamp(fs.lstatSync(file,{bigint:true}))),'Package output configuration changed');
  const value=JSON.parse(raw);need(value&&typeof value==='object'&&!Array.isArray(value)&&typeof value.stateDirectory==='string'&&path.isAbsolute(value.stateDirectory),'Original Pipeline artifact contract required');
  const selectedRoot=artifactRoot(value);files.canonical(selectedRoot);need(selectedRoot!==sourceRoot&&!sourceRoot.startsWith(selectedRoot+path.sep)&&!selectedRoot.startsWith(sourceRoot+path.sep),'Package payloads must remain outside source');
  return {file,absent:false,sha256:files.hash(raw),identity:stamp(before),selectedRoot};
 }finally{fs.closeSync(held);}
}
function device(root){
 const run=(program,args,maximum)=>{const r=spawnSync(program,args,{encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:10000,maxBuffer:maximum});need(!r.error&&!r.signal&&r.status===0&&!r.stderr,'Original package output device unavailable');return r.stdout;};
 const volume=JSON.parse(run('/usr/bin/python3',[path.join(__dirname,'pipeline-output-volume.py'),root],4096)).volumeUuid;
 const hardware=/"IOPlatformUUID"\s*=\s*"([A-Fa-f0-9-]{36})"/.exec(run('/usr/sbin/ioreg',['-rd1','-c','IOPlatformExpertDevice'],1048576))?.[1];
 need(UUID.test(volume)&&hardware&&UUID.test(hardware.toLowerCase()),'Original package output native binding unavailable');return {volumeUuid:volume,hardwareUuid:hardware.toUpperCase(),uid:process.getuid()};
}
function plan({sourceRoot,packageName,platform,id,outputSuffix,capsule,home=os.homedir()}){
 need(process.platform==='darwin'&&platform==='mac'&&['desktop-app','host-app'].includes(packageName)&&UUID.test(id)&&UUID.test(outputSuffix),'Original new Mac package allocation required');
 files.directory(sourceRoot);files.directory(home);files.directory(capsule,true);
 const selected=configuration(sourceRoot,home),base=selected.selectedRoot;
 need(base!==sourceRoot&&!sourceRoot.startsWith(base+path.sep)&&!base.startsWith(sourceRoot+path.sep),'Package payloads must remain outside source');
 files.canonical(base);fs.mkdirSync(base,{recursive:true,mode:0o700});files.directory(base,true);
 const parent=path.join(base,'native-packages'),payload=path.join(parent,packageName+'-'+platform+'-'+process.arch);
 files.canonical(parent);files.canonical(payload);
 const workspace=path.join(base,'workspaces',packageName+'-'+platform+'-'+process.arch);
 const binding=device(base);need(device(capsule).volumeUuid===binding.volumeUuid,'Original package capsule and payload must share the same native volume');
 const outputs={workspace,outputDirectory:path.join(payload,'artifacts'),customerOutput:packageName==='host-app'?path.join(payload,'customer'):null,controllerOutput:packageName==='host-app'?path.join(payload,'controller'):null};
 return {kind:'aglit-normal-package-output-allocation-v1',version:2,id,sourceRoot,packageName,platform,outputSuffix,capsule,home,configuration:selected,artifactRoot:base,artifactRootIdentity:directoryIdentity(base),device:binding,parent,payloadRoot:payload,outputs};
}
function original(capsule,expectedSha256){
 files.directory(capsule,true);const raw=files.read(path.join(capsule,'allocation.json'));need(raw&&raw.sha256===expectedSha256,'Original immutable package allocation changed');
 const a=JSON.parse(raw.bytes);need(a.kind==='aglit-normal-package-output-allocation-v1'&&[1,2].includes(a.version)&&UUID.test(a.id)&&UUID.test(a.outputSuffix)&&a.capsule===capsule&&path.basename(capsule)===a.id&&['desktop-app','host-app'].includes(a.packageName)&&a.platform==='mac'&&path.basename(path.dirname(capsule))==='.package-operations-'+a.packageName,'Original package allocation contract required');
 need(a.parent===path.join(a.artifactRoot,'native-packages')&&a.payloadRoot===(a.version===1?path.join(a.parent,'github-build-'+a.outputSuffix):path.join(a.parent,a.packageName+'-'+a.platform+'-'+process.arch))&&a.outputs.workspace===(a.version===1?path.join(capsule,'build-logs'):path.join(a.artifactRoot,'workspaces',a.packageName+'-'+a.platform+'-'+process.arch))&&a.outputs.outputDirectory===path.join(a.payloadRoot,'artifacts')&&a.outputs.customerOutput===(a.packageName==='host-app'?path.join(a.payloadRoot,'customer'):null)&&a.outputs.controllerOutput===(a.packageName==='host-app'?path.join(a.payloadRoot,'controller'):null),'Original exact package output paths changed');
 return a;
}
function unchanged(a){
 need(process.platform==='darwin','Original Mac output binding required');files.directory(a.artifactRoot,true);
 need(JSON.stringify(directoryIdentity(a.artifactRoot))===JSON.stringify(a.artifactRootIdentity)&&JSON.stringify(device(a.artifactRoot))===JSON.stringify(a.device),'Original package output root/device changed');
 const current=configuration(a.sourceRoot,a.home,a.configuration.file);
 // Configuration selection is immutable for this operation. A changed selected
 // config never changes or adopts an already allocated payload path.
 need(JSON.stringify(current)===JSON.stringify(a.configuration),'Original package output root selection changed');
}
function allocate(a){
 unchanged(a);
 // A normal build replaces its own fixed slot. No pool scan or cleanup job.
 // Keep active native readers and original package input admission intact.
 const paths=[a.payloadRoot,a.outputs.workspace].filter(p=>fs.existsSync(p));
 let previousLock;
 try{
  if(fs.existsSync(a.payloadRoot)){
   files.directory(a.payloadRoot,true);
   const pointer=files.read(path.join(a.payloadRoot,'allocation-owner.json'));
   need(pointer,'Existing fixed package slot has no build owner');
   const owner=JSON.parse(pointer.bytes),previous=original(owner.capsule,owner.allocationSha256);
   need(previous.version===2&&previous.id===owner.id&&previous.payloadRoot===a.payloadRoot&&previous.packageName===a.packageName,'Fixed package slot belongs to another producer');
   const use=require('./package-output-use.cjs');
   previousLock=use.lock(previous.capsule);
   need(use.inspectUses(previous.capsule).active.length===0,'Fixed package slot has an active reader');
   const operation=files.read(path.join(previous.capsule,'operation.json'));
   need(operation,'Previous fixed package build owner is unavailable');
   const prior=JSON.parse(operation.bytes);let ownerExited=false;
   try{process.kill(prior.owner.pid,0);}catch(error){if(error.code==='ESRCH')ownerExited=true;else throw error;}
   need(['built','build-attention'].includes(prior.state)||ownerExited,'Previous fixed package build is active');
  }
  if(paths.length){
   const ps=spawnSync('/bin/ps',['-axo','pid=,ppid=,args='],{encoding:'utf8',timeout:10000,maxBuffer:16*1024*1024});
   const open=spawnSync('/usr/sbin/lsof',['-nP','-Fpn'],{encoding:'utf8',timeout:60000,maxBuffer:64*1024*1024});
   need(!ps.error&&ps.status===0&&!ps.stderr&&!open.error&&open.status===0&&!open.stderr,'Native fixed-slot use is unavailable');
   const names=open.stdout.split('\n').filter(line=>line.startsWith('n')).map(line=>line.slice(1));
   const rows=ps.stdout.split('\n').map(line=>/^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)).filter(Boolean).map(row=>({pid:Number(row[1]),parent:Number(row[2]),args:row[3]}));
   const ancestors=new Set([process.pid]);let pid=process.ppid;
   for(let i=0;i<64&&pid>0&&!ancestors.has(pid);i++){ancestors.add(pid);pid=rows.find(row=>row.pid===pid)?.parent??0;}
   need(!paths.some(p=>rows.some(row=>!ancestors.has(row.pid)&&row.args.includes(p))||names.some(name=>name===p||name.startsWith(p+path.sep))),'Fixed package slot is in native use');
   for(const p of paths){files.directory(p,true);fs.rmSync(p,{recursive:true,force:false});}
  }
  fs.mkdirSync(path.dirname(a.outputs.workspace),{recursive:true,mode:0o700});
  files.exclusiveDirectory(a.outputs.workspace);
  try{files.exclusiveDirectory(a.parent);}catch(error){if(error.code!=='EEXIST')throw error;files.directory(a.parent,true);}
  files.exclusiveDirectory(a.payloadRoot);
  const pointer={kind:'aglit-normal-package-output-owner-v1',id:a.id,capsule:a.capsule,allocationSha256:files.read(path.join(a.capsule,'allocation.json')).sha256};
  files.exclusive(path.join(a.payloadRoot,'allocation-owner.json'),JSON.stringify(pointer)+'\n');
  files.exclusive(path.join(a.capsule,'allocated.json'),JSON.stringify({kind:'aglit-normal-package-output-created-v1',id:a.id,payloadIdentity:directoryIdentity(a.payloadRoot),device:a.device})+'\n');
  return a.outputs;
 }finally{previousLock?.close();}
}

function assertReservedOutput(output,sourceRoot,field){
 const lifecycle=require('./package-output-lifecycle.cjs'),reference=lifecycle.parseReference(process.env.AGLIT_PACKAGE_BUILD_RESERVATION);
 const c=lifecycle.context(reference);need(c&&c.record.sourceRoot===sourceRoot,'Original active customer output reservation required');
 const a=original(c.capsule,c.record.allocationSha256);need(a.sourceRoot===sourceRoot&&a.outputs[field]===output&&!fs.existsSync(output),'Exact new customer output reservation required');
 lifecycle.assertAllocation(reference);unchanged(a);return true;
}
function assertCustomerOutput(output,sourceRoot){return assertReservedOutput(output,sourceRoot,'customerOutput');}
function assertControllerOutput(output,sourceRoot){return assertReservedOutput(output,sourceRoot,'controllerOutput');}
function assertTimingsFile(file,sourceRoot){
 const lifecycle=require('./package-output-lifecycle.cjs'),reference=lifecycle.parseReference(process.env.AGLIT_PACKAGE_BUILD_RESERVATION),c=lifecycle.context(reference);
 need(c&&c.record.sourceRoot===sourceRoot,'Original active package timing reservation required');const a=original(c.capsule,c.record.allocationSha256);
 need(file===path.join(a.outputs.workspace,'timings.jsonl'),'Exact original package timing path required');lifecycle.assertAllocation(reference);return true;
}
function releasedDirectory(directory,sourceRoot,source){
 files.directory(directory);const payload=path.dirname(directory),pointerFile=path.join(payload,'allocation-owner.json');
 const pointer=files.read(pointerFile);need(pointer,'Original generated package output owner required');const owner=JSON.parse(pointer.bytes);
 need(owner.kind==='aglit-normal-package-output-owner-v1'&&Object.keys(owner).sort().join(',')==='allocationSha256,capsule,id,kind'&&UUID.test(owner.id)&&/^[a-f0-9]{64}$/.test(owner.allocationSha256),'Original generated package output binding required');
 const a=original(owner.capsule,owner.allocationSha256),raw=files.read(path.join(owner.capsule,'original-operation.json'));need(raw,'Original generated package producer required');const r=JSON.parse(raw.bytes);
 need(a.id===owner.id&&a.sourceRoot===sourceRoot&&a.payloadRoot===payload&&a.outputs.outputDirectory===directory&&r.kind==='aglit-native-package-build-operation-v1'&&r.version===1&&r.outputLifecycleVersion===1&&r.id===a.id&&r.sourceRoot===sourceRoot&&r.source===source&&r.allocationSha256===owner.allocationSha256&&r.state==='building'&&r.platform==='mac'&&r.packageName===a.packageName,'Exact original completed package output required');
 need(JSON.stringify(device(a.artifactRoot))===JSON.stringify(a.device)&&JSON.stringify(directoryIdentity(a.artifactRoot))===JSON.stringify(a.artifactRootIdentity),'Original released package output device changed');
 const made=files.read(path.join(a.capsule,'allocated.json'));need(made,'Original created package output custody required');const created=JSON.parse(made.bytes);need(created.id===a.id&&created.kind==='aglit-normal-package-output-created-v1'&&JSON.stringify(created.payloadIdentity)===JSON.stringify(directoryIdentity(payload)),'Original created package output identity changed');
 const current=files.read(path.join(a.capsule,'operation.json')),built=files.read(path.join(a.capsule,'built-package-receipt.json'));need(current&&built,'Completed original package output unavailable');
 const state=JSON.parse(current.bytes),receipt=JSON.parse(built.bytes);need(state.id===r.id&&state.source===r.source&&state.sourceRoot===r.sourceRoot&&state.state==='built'&&state.builtReceiptSha256===built.sha256&&receipt.source===source&&receipt.directory===directory&&receipt.platform==='mac','Completed original package output differs');
 const lifecycle=require('./package-output-lifecycle.cjs'),c=lifecycle.frozenContext(a.capsule,sourceRoot),execution=files.read(path.join(c.execution,'root.json'));need(execution,'Original native package close unavailable');const terminal=JSON.parse(execution.bytes);
 need(terminal.state==='closed'&&terminal.nativeRecordedProcessGroupsClosedVerified===true&&terminal.nativeDescendantClosureVerified===false&&lifecycle.inspectGroups(c).closed,'Original package native groups remain unclosed');
 return {allocation:a,original:r,originalSha256:raw.sha256};
}
module.exports={configuration,plan,original,unchanged,allocate,directoryIdentity,device,assertCustomerOutput,assertControllerOutput,assertTimingsFile,releasedDirectory};
