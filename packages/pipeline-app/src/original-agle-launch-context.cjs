'use strict';
// Exact original kernel context. Full environment bytes stay private; public
// inspection exposes names/digests only. This is not a command admission grant.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const files=require('../../../scripts/deploy/package-receipt-files.cjs');
const {assertOriginalAglePipelineIdentity}=require('./original-agle-pipeline-identity.cjs');
const sha=v=>crypto.createHash('sha256').update(typeof v==='string'||Buffer.isBuffer(v)?v:JSON.stringify(v)).digest('hex');
const need=(v,m)=>{if(!v)throw Error(m);};
const contextRoot=()=>path.join(os.homedir(),'.aglit-ai/package-cd/controller-entry/launch-contexts');
const successorRoot=()=>path.join(os.homedir(),'.aglit-ai/pipelines/native-launch-contexts/agle');
function checkedEnvironment(value){
 need(value&&typeof value==='object'&&!Array.isArray(value),'Bounded original environment required');
 const keys=Object.keys(value);need(keys.length>0&&keys.length<=512&&keys.every(k=>/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(k)&&typeof value[k]==='string'&&!value[k].includes('\0'))&&Buffer.byteLength(JSON.stringify(value))<=49152,'Bounded original environment required');
 return Object.fromEntries(keys.sort().map(k=>[k,value[k]]));
}
function kernelContextHelper(){
 const packaged=path.join(__dirname,'pipeline-resources/original-launch-context.py');
 const file=fs.existsSync(packaged)?packaged:path.resolve(__dirname,'../../../scripts/deploy/original-launch-context.py');
 const stat=fs.lstatSync(file);
 need(stat.isFile()&&!stat.isSymbolicLink()&&stat.nlink===1&&stat.size>0&&stat.size<=262144&&fs.realpathSync(file)===file&&
  (stat.uid===process.getuid()||stat.uid===0)&&!(stat.mode&0o022),'Canonical native launch-context resource unavailable');
 return file;
}
function inspectOriginalAgleLaunchContext(){
 const identity=assertOriginalAglePipelineIdentity();
 const {inspectOriginalLauncher}=require('../scripts/retire-package-cd-launcher.cjs');
 const before=inspectOriginalLauncher();need(before.binding.launcher&&before.binding.registered,'Actual registered original launcher required for capture');
 const args=before.plist.value.ProgramArguments;
 function captureKernel(){const raw=execFileSync('/usr/bin/python3',[kernelContextHelper()],{input:JSON.stringify({pid:before.binding.launcher.pid,argv:args}),stdio:['pipe','pipe','pipe'],maxBuffer:1048576,timeout:10000,env:{PATH:'/usr/bin:/bin',HOME:os.homedir(),PYTHONDONTWRITEBYTECODE:'1'}});
 try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));}finally{raw.fill(0);}}
 const kernel=captureKernel();
 const environment=checkedEnvironment(kernel.environment),overrides=checkedEnvironment(before.plist.value.EnvironmentVariables);
 need(kernel.occurrence?.pid===before.binding.launcher.pid&&kernel.occurrence.uid===process.getuid()&&JSON.stringify(kernel.argv)===JSON.stringify(args),'Original kernel launch binding changed');
 for(const [key,value] of Object.entries(overrides))need(environment[key]===value,'Retained original launch override differs from actual process');
 const after=inspectOriginalLauncher(),lastKernel=captureKernel();need(JSON.stringify(kernel.occurrence)===JSON.stringify(lastKernel.occurrence)&&sha(checkedEnvironment(lastKernel.environment))===sha(environment)&&after.bindingSha256===before.bindingSha256,'Original launcher occurrence changed during kernel capture');
 const names=Object.keys(environment),namesSha256=sha(names);
 const packet={version:1,kind:'aglit-original-agle-launch-context-v1',identity,binding:before.binding,bindingSha256:before.bindingSha256,occurrence:kernel.occurrence,executable:args[0],argv:args,workingDirectory:before.plist.value.WorkingDirectory,plistEnvironmentSha256:sha(overrides),environment,namesSha256,capturedAt:new Date().toISOString()};
 need(Buffer.byteLength(JSON.stringify(packet))<=65536,'Original launch context exceeds private receipt bound');
 return {packet,summary:{version:1,deviceId:identity.deviceId,bindingSha256:before.bindingSha256,executable:packet.executable,workingDirectory:packet.workingDirectory,environmentNames:names,namesSha256,environmentSha256:sha(environment),capturedAt:packet.capturedAt,installed:false,reviewRequired:true}};
}
async function captureOriginalAgleLaunchContext(){
 const {packet,summary}=inspectOriginalAgleLaunchContext();const root=contextRoot();await files.privateDirectory(root);
 const bytes=Buffer.from(JSON.stringify(packet));try{const digest=sha(bytes),file=path.join(root,digest+'.json');const existing=files.read(file);if(existing)need(existing.bytes.equals(bytes),'Original context receipt collision');else files.exclusive(file,bytes);
 return {...summary,installed:true,reference:{path:file,sha256:digest,namesSha256:packet.namesSha256,deviceId:packet.identity.deviceId}};
 }finally{bytes.fill(0);}
}
function readOriginalAgleLaunchContext(reference,{reviewedNamesSha256}={}){
 const identity=assertOriginalAglePipelineIdentity();
 const migrated=reference?.path===path.join(successorRoot(),String(reference?.sha256)+'.json');
 const root=migrated?successorRoot():contextRoot();
 need(reference&&reference.deviceId===identity.deviceId&&/^[a-f0-9]{64}$/.test(reference.sha256||'')&&reference.path===path.join(root,reference.sha256+'.json')&&reviewedNamesSha256===reference.namesSha256,'Reviewed original private context reference required');
 files.directory(root,true);const held=files.read(reference.path);need(held&&held.sha256===reference.sha256,'Original private launch context changed');
 try{const value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(held.bytes));const environment=checkedEnvironment(value.environment);
 need(value.version===1&&value.kind==='aglit-original-agle-launch-context-v1'&&JSON.stringify(value.identity)===JSON.stringify(identity)&&value.namesSha256===reference.namesSha256&&sha(Object.keys(environment))===reviewedNamesSha256&&sha(value.binding)===value.bindingSha256&&value.binding.deviceId===identity.deviceId&&value.executable===value.argv?.[0]&&path.isAbsolute(value.executable)&&path.isAbsolute(value.workingDirectory),'Original private launch context binding differs');
 if(migrated){
  // This private operator certificate is created only after validating the old
  // bound receipt and definitions. Keep the exact original context bytes/hash;
  // subsequent execution no longer needs the retired definitions to exist.
  const file=path.join(root,reference.sha256+'.migration.json'),proof=files.read(file);
  need(proof,'Verified private context migration required');
  const certificate=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(proof.bytes));
  need(certificate.version===1&&certificate.kind==='aglit-native-context-migration-v1'&&certificate.deviceId===identity.deviceId&&
   certificate.contextSha256===reference.sha256&&certificate.namesSha256===reviewedNamesSha256&&certificate.environmentSha256===sha(environment)&&
   certificate.bindingSha256===value.bindingSha256&&certificate.predecessorPath===path.join(contextRoot(),reference.sha256+'.json'),
   'Native context migration binding differs');
  files.unchanged(file,proof);
 }else for(const [file,digest] of [[value.binding.plistPath,value.binding.plistSha256],[value.binding.configPath,value.binding.configSha256]]){
  // Retained public definitions permit0644, unlike the private environment.
  const stat=fs.lstatSync(file);need(stat.isFile()&&!stat.isSymbolicLink()&&stat.nlink===1&&stat.uid===process.getuid()&&!(stat.mode&0o022)&&stat.size>0&&stat.size<=1048576&&fs.realpathSync(file)===file,'Retained original definition custody required');
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{const before=fs.fstatSync(fd),bytes=fs.readFileSync(fd),after=fs.lstatSync(file);need(['dev','ino','uid','mode','size','mtimeMs','ctimeMs'].every(k=>before[k]===after[k])&&sha(bytes)===digest,'Retained original launch definition changed');}finally{fs.closeSync(fd);}
 }
 files.unchanged(reference.path,held);return {environment,executable:value.executable,workingDirectory:value.workingDirectory,reference:{...reference},environmentSha256:sha(environment)};
 }finally{held.bytes.fill(0);}
}
function readOriginalAgleLaunchContextPolicy(){
 const identity=assertOriginalAglePipelineIdentity();
 // A present successor policy must validate; never fall back to the old policy
 // after corruption or a changed native identity.
 for(const root of [successorRoot(),contextRoot()]){
  const file=path.join(root,'active-policy.json'),held=files.read(file);if(!held)continue;
  try{const value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(held.bytes));need(value.version===1&&value.kind==='aglit-original-agle-launch-policy-v1'&&value.deviceId===identity.deviceId&&value.context?.kind==='original-agle'&&value.context.reference.path===path.join(root,value.context.reference.sha256+'.json'),'Original private launch policy binding differs');readOriginalAgleLaunchContext(value.context.reference,{reviewedNamesSha256:value.context.reviewedNamesSha256});files.unchanged(file,held);return value.context;}finally{held.bytes.fill(0);}
 }
 return null;
}
async function migrateOriginalAgleLaunchContextPolicy({sha256,namesSha256}){
 need(/^[a-f0-9]{64}$/.test(sha256||'')&&/^[a-f0-9]{64}$/.test(namesSha256||''),'Explicit reviewed original context and names digests required');
 const identity=assertOriginalAglePipelineIdentity(),root=successorRoot();
 const previous=readOriginalAgleLaunchContextPolicy();
 need(previous?.reference.sha256===sha256&&previous.reviewedNamesSha256===namesSha256,'Reviewed active original context required');
 if(previous.reference.path===path.join(root,sha256+'.json'))return {migrated:true,context:previous};
 const policyFile=path.join(contextRoot(),'active-policy.json'),policy=files.read(policyFile),original=files.read(previous.reference.path);
 need(policy&&original&&original.sha256===sha256,'Original selected private context required');
 try{
  const validated=readOriginalAgleLaunchContext(previous.reference,{reviewedNamesSha256:namesSha256});
  const packet=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(original.bytes));
  await files.privateDirectory(root,true);
  const file=path.join(root,sha256+'.json'),existing=files.read(file);
  if(existing)need(existing.bytes.equals(original.bytes),'Existing successor context differs');else files.exclusive(file,original.bytes);
  const proofFile=path.join(root,sha256+'.migration.json');
  if(!files.read(proofFile))files.exclusive(proofFile,Buffer.from(JSON.stringify({version:1,kind:'aglit-native-context-migration-v1',deviceId:identity.deviceId,contextSha256:sha256,namesSha256,environmentSha256:validated.environmentSha256,bindingSha256:packet.bindingSha256,predecessorPath:previous.reference.path,migratedAt:new Date().toISOString()})));
  const reference={...previous.reference,path:file},context={...previous,reference};
  readOriginalAgleLaunchContext(reference,{reviewedNamesSha256:namesSha256});
  files.unchanged(previous.reference.path,original);files.unchanged(policyFile,policy);
  const activeFile=path.join(root,'active-policy.json');
  // Publish only after all private bytes and their migration proof validate.
  // An interrupted copy remains unselected and can resume without recapture.
  files.exclusive(activeFile,Buffer.from(JSON.stringify({version:1,kind:'aglit-original-agle-launch-policy-v1',deviceId:identity.deviceId,context,boundAt:new Date().toISOString()})));
  return {migrated:true,context};
 }finally{original.bytes.fill(0);policy.bytes.fill(0);}
}

function bindOriginalAgleLaunchContextPolicy({sha256,namesSha256}){
 need(/^[a-f0-9]{64}$/.test(sha256||'')&&/^[a-f0-9]{64}$/.test(namesSha256||''),'Explicit reviewed private context and names digests required');
 const identity=assertOriginalAglePipelineIdentity(),reference={path:path.join(contextRoot(),sha256+'.json'),sha256,namesSha256,deviceId:identity.deviceId};readOriginalAgleLaunchContext(reference,{reviewedNamesSha256:namesSha256});
 const context={kind:'original-agle',reference,reviewedNamesSha256:namesSha256},file=path.join(contextRoot(),'active-policy.json'),previous=readOriginalAgleLaunchContextPolicy();if(previous){need(JSON.stringify(previous)===JSON.stringify(context),'Existing original context policy differs; preserve it for controlled review');return {bound:true,context};}
 files.exclusive(file,Buffer.from(JSON.stringify({version:1,kind:'aglit-original-agle-launch-policy-v1',deviceId:identity.deviceId,context,boundAt:new Date().toISOString()})));return {bound:true,context};
}
module.exports={inspectOriginalAgleLaunchContext,captureOriginalAgleLaunchContext,readOriginalAgleLaunchContext,readOriginalAgleLaunchContextPolicy,bindOriginalAgleLaunchContextPolicy,migrateOriginalAgleLaunchContextPolicy};
