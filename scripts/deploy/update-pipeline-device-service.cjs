#!/usr/bin/env node
'use strict';
// Fixed original9e74 transport migration. This never replaces listeners,
// reconciles jobs, changes policy, or restarts a native occurrence twice.
const fs=require('node:fs'),path=require('node:path');
const {regular,privateDirectory,atomicBytes}=require('./pipeline-device-files.cjs');
const recovery=require('./pipeline-device-recovery.cjs');
const {hash,native,occurrence,closed,selectedService,activeState,readValue,stateObjects,assertIdle,credentialDigests,maintenanceLease,publishedSource,selectorFile,updateDirectory,transportPlan,recoveryReceipt}=recovery;
const {readonlyCustody}=require('./pipeline-device-custody.cjs');
const {buildDeviceEngine}=require('./pipeline-device-build.cjs');
const {validate}=require('./pipeline-native-recovery-contract.cjs');
const schema=require('./pipeline-device-recovery.schema.json');
const label='gui/'+process.getuid()+'/ai.aglit.pipeline.service';
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const pause=()=>new Promise(resolve=>setTimeout(resolve,250));
function exclusive(file,bytes){
 const fd=fs.openSync(file,fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_WRONLY|fs.constants.O_NOFOLLOW,0o600);
 try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
 const parent=fs.openSync(path.dirname(file),'r');try{fs.fsyncSync(parent);}finally{fs.closeSync(parent);}
}
const receipt=(file,value)=>exclusive(file,Buffer.from(JSON.stringify(value)+'\n'));
function ownerReleased(p){
 for(const item of p.stateObjects.filter(item=>path.basename(item.file)==='controller-owner.sqlite')){
  try{native('/usr/sbin/lsof',['-nP','-t','--',item.file]);throw Error('Original SQLite lifetime owner is still open');}
  catch(error){if(error.status!==1||String(error.stdout||'').trim()||String(error.stderr||'').trim())throw error;}
 }
}
function unchanged(config,configPath,p){
 const directory=path.join(config.stateDirectory,'device-service');
 if(hash(regular(configPath))!==p.configSha256||!same(credentialDigests(config),p.credentialDigests)||!same(stateObjects(config,p.epoch),p.stateObjects)||hash(regular(path.join(directory,'installation.json')))!==p.installationSha256||hash(regular(path.join(directory,'authority.json')))!==p.authoritySha256)throw Error('Original native state custody changed');
}
function sealed(config,p){
 const directory=path.join(config.stateDirectory,'device-service');
 assertIdle(path.join(directory,'transfers',p.epoch,'controller.sqlite'));
 if(!same(readonlyCustody(path.join(directory,'controller.sqlite')),p.controlCustody)||!same(readonlyCustody(path.join(directory,'transfers',p.epoch,'controller.sqlite'),''),p.activeCustody))throw Error('Original logical state changed across closure; retained intent requires inspection');
}
async function plan({config,configPath,root,source,jobId,digest}){
 const selected=selectedService(config,configPath),active=activeState(config),directory=path.join(config.stateDirectory,'device-service');
 if(selected.source!=='9e74e82d0a1fd405ddea8a1973c06d24b62eb0a5'||active.service.pid!==selected.pid||active.owner.birthDigest!==selected.birthDigest||active.engine.source!==selected.source||active.engine.root!==selected.root)throw Error('Fixed original9e74 service and engine required');
 assertIdle(active.file);
 publishedSource({config,configPath,root,source,jobId,digest});
 native('/usr/bin/git',['-C',root,'merge-base','--is-ancestor',selected.source,source]);
 const bundle=await buildDeviceEngine({root,config,source,directory,existingOnly:true});
 const next={...selected.plist,ProgramArguments:[process.execPath,path.join(root,'scripts/deploy/pipeline-device-service.cjs')],EnvironmentVariables:{...selected.plist.EnvironmentVariables,AGLIT_PIPELINE_DEVICE_ENGINE_SOURCE_ROOT:selected.root,AGLIT_PIPELINE_DEVICE_ENGINE_NEXT_SOURCE_ROOT:root}};
 const nextBytes=Buffer.from(native('/usr/bin/plutil',['-convert','xml1','-o','-','-'],JSON.stringify(next))+'\n');
 const owner=occurrence(process.ppid);
 const value={version:1,kind:'original-pipeline-device-service-update',source,sourceRoot:root,previousTransportSource:selected.source,previousTransportRoot:selected.root,pid:selected.pid,birthDigest:selected.birthDigest,selectorSha256:hash(selected.bytes),nextSelectorSha256:hash(nextBytes),installationSha256:hash(regular(path.join(directory,'installation.json'))),configSha256:hash(regular(configPath)),credentialDigests:credentialDigests(config),epoch:active.pointer.epoch,manifestHash:active.pointer.manifestHash,chain:active.pointer.chain,stateObjects:stateObjects(config,active.pointer.epoch),engineSource:active.engine.source,engineSha256:active.engine.sha256,nextEngineSha256:bundle.sha256,progressSha256:hash(JSON.stringify(active.progress)),authoritySha256:hash(regular(path.join(directory,'authority.json'))),controlCustody:readonlyCustody(path.join(directory,'controller.sqlite')),activeCustody:readonlyCustody(active.file,''),publicationJobId:jobId,publicationDigest:digest,ownerPid:process.ppid,ownerBirthDigest:owner.birthDigest};
 validate(value,schema.properties.plan);
 unchanged(config,configPath,value);sealed(config,value);
 if(!regular(selectorFile(),128000,false).equals(selected.bytes)||selectedService(config,configPath).birthDigest!==selected.birthDigest)throw Error('Original selected occurrence changed');
 return {value,original:selected.bytes,nextBytes};
}
function observe(config,configPath,root,source){
 const held=transportPlan(config,source),p=held.plan;
 if(p.sourceRoot!==root)throw Error('Original update source differs');
 unchanged(config,configPath,p);closed(p.pid,p.birthDigest);
 const selected=selectedService(config,configPath),active=activeState(config);
 if(selected.root!==root||selected.source!==source||selected.pid===p.pid&&selected.birthDigest===p.birthDigest||active.service.pid!==selected.pid||active.service.source!==source||active.pointer.epoch!==p.epoch||active.pointer.manifestHash!==p.manifestHash||active.pointer.chain!==p.chain||active.engine.source!==source||active.engine.sha256!==p.nextEngineSha256||active.engine.root!==root)throw Error('Actual original successor is not active at the intended engine');
 const record=readValue(active.file,'__device_engine_recovery:'+held.operationId);
 if(!recoveryReceipt(record,held))throw Error('Original transactional recovery receipt unavailable');
 const plist=selected.plist,env=plist.EnvironmentVariables;
 if(env.AGLIT_PIPELINE_DEVICE_ENGINE_SOURCE_ROOT!==root||env.AGLIT_PIPELINE_DEVICE_ENGINE_NEXT_SOURCE_ROOT!==undefined)throw Error('Original engine selector finalization is incomplete');
 for(const item of p.stateObjects.filter(item=>path.basename(item.file)==='controller-owner.sqlite')){
  const owners=native('/usr/sbin/lsof',['-nP','-t','--',item.file]).split('\n');
  if(owners.length!==1||Number(owners[0])!==selected.pid)throw Error('Original successor must own both SQLite lifetime locks');
 }
 return {version:1,operationId:held.operationId,source,engineSha256:active.engine.sha256,epoch:p.epoch,pid:selected.pid,birthDigest:selected.birthDigest,receiptCommittedAt:record.committedAt,verifiedAt:Date.now()};
}
async function main(){
 const args=process.argv.slice(2),mode=args[0];
 if(!['--prepare','--plan','--apply','--observe'].includes(mode)||(['--plan','--apply'].includes(mode)?args.length!==5||args[1]!=='--publication-job'||args[3]!=='--publication-digest':args.length!==1))throw Error('Closed original service update command required');
 const root=path.resolve(__dirname,'../..'),configPath=process.env.AGLIT_PIPELINE_RUNNER_CONFIG,config=JSON.parse(regular(configPath));
 const source=require('./pipeline-listener-update.cjs').verifyDeviceServiceProfile({root,config,configPath});
 const directory=privateDirectory(path.join(config.stateDirectory,'device-service'));
 if(mode==='--observe'){console.log(JSON.stringify(observe(config,configPath,root,source)));return;}
 if(['--prepare','--apply'].includes(mode)){
  if(Number(process.env.AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID)!==process.ppid)throw Error('Direct original maintenance lease required');
  maintenanceLease(config,root,process.ppid,occurrence(process.ppid).birthDigest);
 }
 if(mode==='--prepare'){
  require('./pipeline-listener-update.cjs').verifyUpdaterProfile({root,config,configPath});
  const original=selectedService(config,configPath);
  if(original.source!=='9e74e82d0a1fd405ddea8a1973c06d24b62eb0a5')throw Error('Fixed original transport required');
  const bundle=await buildDeviceEngine({root,config,source,directory});
  console.log(JSON.stringify({prepared:true,source,engineSha256:bundle.sha256}));return;
 }
 const prepared=await plan({config,configPath,root,source,jobId:args[2],digest:args[4]});
 const bytes=Buffer.from(JSON.stringify(prepared.value)+'\n'),operationId=hash(bytes),p=prepared.value;
 if(mode==='--plan'){console.log(JSON.stringify({operationId,plan:p}));return;}
 const parent=privateDirectory(path.join(directory,'transport-updates'),true),held=updateDirectory(config,source);
 if(path.dirname(held)!==parent)throw Error('Canonical original update directory required');
 fs.mkdirSync(held,{mode:0o700});privateDirectory(held);
 exclusive(path.join(held,'original.plist'),prepared.original);exclusive(path.join(held,'next.plist'),prepared.nextBytes);exclusive(path.join(held,'intent.json'),bytes);
 const verify=()=>{
  maintenanceLease(config,root,p.ownerPid,p.ownerBirthDigest);unchanged(config,configPath,p);
  publishedSource({config,configPath,root,source,jobId:p.publicationJobId,digest:p.publicationDigest});
  if(hash(regular(path.join(held,'intent.json')))!==operationId)throw Error('Original retained intent changed');
 };
 verify();sealed(config,p);
 const before=selectedService(config,configPath);
 if(before.pid!==p.pid||before.birthDigest!==p.birthDigest||hash(before.bytes)!==p.selectorSha256)throw Error('Original stop occurrence changed');
 receipt(path.join(held,'stop-requested.json'),{version:1,operationId,requestedAt:Date.now()});
 native('/bin/launchctl',['bootout',label]);
 const deadline=performance.now()+15000;
 for(;;){try{closed(p.pid,p.birthDigest);ownerReleased(p);break;}catch(error){if(performance.now()>=deadline)throw error;await pause();}}
 verify();sealed(config,p);
 if(hash(regular(selectorFile(),128000,false))!==p.selectorSha256)throw Error('Original stopped selector changed');
 receipt(path.join(held,'old-closed.json'),{version:1,operationId,closedAt:Date.now(),activeCustodySha256:p.activeCustody.sha256,controlCustodySha256:p.controlCustody.sha256});
 atomicBytes(selectorFile(),prepared.nextBytes);
 receipt(path.join(held,'start-requested.json'),{version:1,operationId,requestedAt:Date.now()});
 native('/bin/launchctl',['bootstrap','gui/'+process.getuid(),selectorFile()]);
 const readyDeadline=performance.now()+45000;
 for(;;){
  let value;try{value=observe(config,configPath,root,source);}catch(error){if(performance.now()>=readyDeadline)throw error;await pause();continue;}
  receipt(path.join(held,'new-active.json'),value);console.log(JSON.stringify(value));return;
 }
}
main().catch(()=>{console.error('Original service update requires inspection; retained intent and native custody preserved. Use --observe; do not repeat --apply.');process.exitCode=1;});
