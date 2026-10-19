'use strict';
// Original-device maintenance only. A publication proves source provenance;
// it never qualifies a listener, reconciles a job or grants release authority.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process'),{DatabaseSync}=require('node:sqlite');
const {privateDirectory,regular,endpoint}=require('./pipeline-device-files.cjs');
const {validate}=require('./pipeline-native-recovery-contract.cjs');
const schema=require('./pipeline-device-recovery.schema.json');
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const native=(exe,args,input)=>execFileSync(exe,args,{input,encoding:'utf8',timeout:5000,maxBuffer:128000,stdio:[input===undefined?'ignore':'pipe','pipe','pipe'],env:{...process.env,LC_ALL:'C'}}).trim();
const selectorFile=()=>path.join(os.homedir(),'Library/LaunchAgents/ai.aglit.pipeline.service.plist');
function occurrence(pid){
 const rows=native('/bin/ps',['-p',String(pid),'-o','uid=,lstart=,args=']).match(/^\s*(\d+)\s+(.{24})\s+(.+)$/);
 if(!rows||Number(rows[1])!==process.getuid())throw Error('Original native service occurrence unavailable');
 return {pid,birthDigest:hash(rows[2].trim()),command:rows[3]};
}
function closed(pid,birthDigest){
 try{if(occurrence(pid).birthDigest===birthDigest)throw Error('Original service is still live');}
 catch(error){if(error.status!==1||String(error.stdout||'').trim()||String(error.stderr||'').trim())throw error;}
}
function selectedService(config,configPath){
 const bytes=regular(selectorFile(),128000,false),plist=JSON.parse(native('/usr/bin/plutil',['-convert','json','-o','-','-'],bytes)),args=plist.ProgramArguments;
 if(plist.Label!=='ai.aglit.pipeline.service'||!Array.isArray(args)||args.length!==2||typeof args[1]!=='string'||path.basename(args[1])!=='pipeline-device-service.cjs'||fs.realpathSync(args[0])!==fs.realpathSync(process.execPath)||plist.EnvironmentVariables?.AGLIT_PIPELINE_RUNNER_CONFIG!==configPath)throw Error('Original service selector required');
 const root=path.dirname(path.dirname(path.dirname(args[1])));
 if(args[1]!==path.join(root,'scripts/deploy/pipeline-device-service.cjs'))throw Error('Canonical service selector required');
 const source=require('./pipeline-listener-update.cjs').verifyDeviceServiceProfile({root,config,configPath});
 const status=native('/bin/launchctl',['print','gui/'+process.getuid()+'/ai.aglit.pipeline.service']),pid=Number(status.match(/^\s*pid = (\d+)$/m)?.[1]),actual=occurrence(pid);
 if(actual.command!==args.join(' '))throw Error('Original selected service command differs');
 return {bytes,plist,root,source,...actual};
}
function readValue(file,key){
 const s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.uid!==process.getuid()||(s.mode&0o077)||s.nlink!==1||fs.realpathSync(file)!==file)throw Error('Original existing database required');
 const db=new DatabaseSync(file,{readOnly:true});try{const row=db.prepare('SELECT value FROM _pipeline_values WHERE key=?').get(key);return row?JSON.parse(row.value):undefined;}finally{db.close();}
}
function activeState(config){
 const dir=privateDirectory(path.join(config.stateDirectory,'device-service')),first=regular(path.join(dir,'endpoint.json')),service=endpoint(config);
 if(!service.epoch)throw Error('Committed original device epoch required');
 const pointer=readValue(path.join(dir,'controller.sqlite'),'__device_active');
 if(pointer?.epoch!==service.epoch)throw Error('Original committed epoch differs');
 const file=path.join(privateDirectory(path.join(dir,'transfers',service.epoch)),'controller.sqlite'),engine=readValue(file,'__device_engine'),progress=readValue(file,'__device_progress');
 if(!engine||engine.source!==service.source||!/^[a-f0-9]{64}$/.test(engine.sha256))throw Error('Original active engine differs');
 const authority=JSON.parse(regular(path.join(dir,'authority.json')));
 if(JSON.stringify(authority)!==JSON.stringify(pointer)||progress?.phase!=='committed'||progress.transferId!==pointer.epoch||progress.manifestHash!==pointer.manifestHash||progress.chain!==pointer.chain)throw Error('Original committed import seal differs');
 const owner=occurrence(service.pid);
 if(!native('/usr/sbin/lsof',['-nP','-a','-p',String(service.pid),'-U','-Fn']).split('\n').includes('n'+service.socketPath)||!regular(path.join(dir,'endpoint.json')).equals(first))throw Error('Original endpoint owner changed');
 return {service,pointer,engine,file,owner,progress};
}
function stateObjects(config,epoch){
 const dir=privateDirectory(path.join(config.stateDirectory,'device-service')),active=privateDirectory(path.join(dir,'transfers',epoch));
 return [path.join(dir,'installation.json'),path.join(dir,'authority.json'),path.join(dir,'controller.sqlite'),path.join(dir,'controller-owner.sqlite'),path.join(active,'controller.sqlite'),path.join(active,'controller-owner.sqlite')].map(file=>{
  const s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.uid!==process.getuid()||(s.mode&0o077)||s.nlink!==1||fs.realpathSync(file)!==file)throw Error('Original state object custody unavailable');
  return {file,...Object.fromEntries(['dev','ino','uid','mode','nlink'].map(k=>[k,s[k]]))};
 });
}
function assertIdle(file){
 const db=new DatabaseSync(file,{readOnly:true});try{
  if(db.prepare("SELECT 1 FROM jobs WHERE state IN ('running','dispatching') LIMIT 1").get()||db.prepare('SELECT 1 FROM feature_leases WHERE expires_at>=? LIMIT 1').get(Date.now())||db.prepare('SELECT 1 FROM feature_holds LIMIT 1').get())throw Error('Original device work must settle before transport maintenance');
 }finally{db.close();}
}
function credentialDigests(config){return ['commandCredentialPath','buildCredentialPath','ingressCredentialPath'].map(k=>hash(regular(config[k],32768)));}
function maintenanceLease(config,root,pid,birthDigest){
 const file=path.join(os.homedir(),'.aglit-ai/deploy/aglit-ai/.deploy-locks/build.lease/owner.json'),value=JSON.parse(regular(file,32768,false)),actual=occurrence(pid),now=Date.now(),at=Date.parse(value.heartbeatAt);
 if(value.pid!==pid||value.family!=='build'||value.label!=='pipeline-device-service-update'||actual.birthDigest!==birthDigest||!Number.isFinite(at)||now<at||now-at>20000||!actual.command.includes(path.join(root,'scripts/deploy/with-heavy-deploy-lease.js'))||!actual.command.includes('--label pipeline-device-service-update'))throw Error('Fresh original machine maintenance lease required');
 return {pid,birthDigest};
}
function publishedSource({config,configPath,root,source,jobId,digest,idle=true}){
 if(!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(jobId)||!/^[a-f0-9]{64}$/.test(digest))throw Error('Exact completed publication required');
 const profile=require('./pipeline-listener-update.cjs');
 if((idle?profile.verifyUpdaterProfile({root,config,configPath}):profile.verifyDeviceServiceProfile({root,config,configPath}))!==source)throw Error('Exact immutable publication source required');
 const {openStore,read}=require('./pipeline-native-recovery-store.cjs'),store=openStore(config),bytes=read(store.jobFile(jobId)),job=store.get(jobId);
 if(hash(bytes)!==digest||job.source!==source||job.sourceRoot!==root||job.configDigest!==hash(regular(configPath))||!require('./pipeline-native-recovery-continuation.cjs').closedPublishedListenerClaim(store,job,config,source))throw Error('Aged closed original same-source publication required');
 return {jobId,digest};
}
function updateDirectory(config,source){if(!/^[a-f0-9]{40}$/.test(source))throw Error('Exact transport source required');return path.join(config.stateDirectory,'device-service','transport-updates',source);}
function transportPlan(config,source){const dir=privateDirectory(updateDirectory(config,source)),bytes=regular(path.join(dir,'intent.json')),plan=JSON.parse(bytes);validate(plan,schema.properties.plan);if(plan.source!==source)throw Error('Original transport source differs');return {dir,bytes,plan,operationId:hash(bytes)};}
function verifyTransportBaseline({config,configPath,root,source,installationBytes}){
 const installed=JSON.parse(installationBytes);
 if(Object.keys(installed).sort().join(',')!=='bundle,sha256,source,version'||installed.version!==1||!/^[a-f0-9]{40}$/.test(installed.source)||installed.bundle!==path.join(config.stateDirectory,'device-service/engines',installed.source+'.cjs')||hash(regular(installed.bundle,4*1024*1024))!==installed.sha256)throw Error('Original installed service engine unavailable');
 if(installed.source!==source){
  const held=transportPlan(config,source),p=held?.plan;
  if(!p||p.sourceRoot!==root||installed.source!==p.previousTransportSource||p.installationSha256!==hash(installationBytes)||p.authoritySha256!==hash(regular(path.join(config.stateDirectory,'device-service/authority.json')))||p.configSha256!==hash(regular(configPath))||JSON.stringify(p.credentialDigests)!==JSON.stringify(credentialDigests(config))||JSON.stringify(stateObjects(config,p.epoch))!==JSON.stringify(p.stateObjects))throw Error('Exact original transport update intent required');
  const selected=JSON.parse(native('/usr/bin/plutil',['-convert','json','-o','-','-'],regular(selectorFile(),128000,false)));
  // Normal engine updates own these two pins. Normalize only those fields;
  // createDeviceEngineSelector/restore still validate their real current values.
  const env={...selected.EnvironmentVariables,AGLIT_PIPELINE_DEVICE_ENGINE_SOURCE_ROOT:path.join(require('./pipeline-build-lane.cjs').pipelineRoot(config),'release-tooling','runner-'+p.engineSource,'source')};
  env.AGLIT_PIPELINE_DEVICE_ENGINE_NEXT_SOURCE_ROOT=p.sourceRoot;
  const normalized=Buffer.from(native('/usr/bin/plutil',['-convert','xml1','-o','-','-'],JSON.stringify({...selected,EnvironmentVariables:env}))+'\n');
  if(hash(normalized)!==p.nextSelectorSha256)throw Error('Original transport selector changed outside engine pins');
  const closure=JSON.parse(regular(path.join(held.dir,'old-closed.json')));
  if(Object.keys(closure).sort().join(',')!=='activeCustodySha256,closedAt,controlCustodySha256,operationId,version'||closure.version!==1||closure.operationId!==held.operationId||!Number.isSafeInteger(closure.closedAt)||closure.closedAt>Date.now()||closure.activeCustodySha256!==p.activeCustody.sha256||closure.controlCustodySha256!==p.controlCustody.sha256)throw Error('Original service closure receipt required');
  closed(p.pid,p.birthDigest);native('/usr/bin/git',['-C',root,'merge-base','--is-ancestor',installed.source,source]);
 }
 return installed;
}
function recoveryReceipt(record,held){
 const p=held.plan;
 return record?.version===1&&record.kind==='published-pipeline-engine-recovery'&&record.operationId===held.operationId&&record.previousSource===p.engineSource&&record.previousEngineSha256===p.engineSha256&&record.source===p.source&&record.engineSha256===p.nextEngineSha256&&record.publicationJobId===p.publicationJobId&&record.publicationDigest===p.publicationDigest&&record.epoch===p.epoch&&record.manifestHash===p.manifestHash&&record.chain===p.chain&&record.custodySha256===p.activeCustody.sha256;
}
function restoreAdmission({config,configPath,root,source,authority,progress,engine}){
 const held=transportPlan(config,source),p=held.plan;
 if(p.sourceRoot!==root||authority.epoch!==p.epoch||authority.manifestHash!==p.manifestHash||authority.chain!==p.chain||progress.phase!=='committed'||hash(JSON.stringify(progress))!==p.progressSha256||engine.source!==p.engineSource||engine.sha256!==p.engineSha256||engine.root!==p.previousTransportRoot)throw Error('Original sealed maintenance baseline differs');
 function verify(){
  // The durable, exact closed intent owns startup after the driver exits.
  // No new compilation or native stop can be admitted by this restore.
  const started=JSON.parse(regular(path.join(held.dir,'start-requested.json')));
  if(Object.keys(started).sort().join(',')!=='operationId,requestedAt,version'||started.version!==1||started.operationId!==held.operationId||!Number.isSafeInteger(started.requestedAt)||started.requestedAt>Date.now())throw Error('Original one-shot start intent required');
  publishedSource({config,configPath,root,source,jobId:p.publicationJobId,digest:p.publicationDigest});
  if(hash(regular(path.join(held.dir,'intent.json')))!==held.operationId||hash(regular(configPath))!==p.configSha256||JSON.stringify(credentialDigests(config))!==JSON.stringify(p.credentialDigests)||JSON.stringify(stateObjects(config,p.epoch))!==JSON.stringify(p.stateObjects))throw Error('Original maintenance custody changed');
  const {readonlyCustody}=require('./pipeline-device-custody.cjs'),directory=path.join(config.stateDirectory,'device-service');
  if(JSON.stringify(readonlyCustody(path.join(directory,'controller.sqlite')))!==JSON.stringify(p.controlCustody))throw Error('Original control custody changed');
 }
 verify();return {held,verify};
}
module.exports={hash,native,occurrence,closed,selectedService,activeState,readValue,stateObjects,assertIdle,credentialDigests,maintenanceLease,publishedSource,selectorFile,updateDirectory,transportPlan,verifyTransportBaseline,recoveryReceipt,restoreAdmission};
