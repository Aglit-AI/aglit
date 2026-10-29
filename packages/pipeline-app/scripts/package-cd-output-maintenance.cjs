'use strict';
// Normal PackageCD ownership only. This scheduler grants no retirement authority;
// each collector must independently admit its original native custody/readers.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawn}=require('node:child_process');
const {acquireRunnerLock,readCapacityOwnership}=require('./package-cd-capacity-status.cjs');
const {acquirePackageLane,canonicalPackageOwner}=require('./package-cd-dispatcher.cjs');
const files=require('../../../scripts/deploy/package-receipt-files.cjs');
const admission=require('../../../scripts/deploy/heavy-deploy-lease-disk-admission.cjs');
const sourceRoot=path.resolve(__dirname,'../../..');
const UUID=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const json=value=>Buffer.from(JSON.stringify(value)+'\n');
const SUCCESS_INTERVAL=3600000,RETRY_INTERVAL=60000;
function scheduling(stateDirectory){
 const file=path.join(stateDirectory,'package-output-maintenance.json'),prior=files.read(file);let value;
 if(prior){
  value=JSON.parse(prior.bytes);
  if(!value||Object.keys(value).sort().join(',')!=='attemptedAt,finishedAt,kind,nextEligibleAt,outcome,version'||!prior.bytes.equals(json(value))||value.kind!=='aglit-package-cd-output-maintenance-cadence-v1'||value.version!==1||!['running','completed','deferred'].includes(value.outcome)||!Number.isSafeInteger(value.attemptedAt)||value.attemptedAt<1||value.attemptedAt>Date.now()+60000||value.nextEligibleAt!==value.attemptedAt+(value.outcome==='completed'?SUCCESS_INTERVAL:RETRY_INTERVAL)||(value.outcome==='running'?value.finishedAt!==null:!Number.isSafeInteger(value.finishedAt)||value.finishedAt<value.attemptedAt))throw Error('Unknown output maintenance cadence preserved');
 }
 let due=!value||Date.now()>=value.nextEligibleAt;
 // Pressure may bypass a successful hourly visit, not the bounded retry
 // throttle. Match the original pnpm idle prune's actual home-volume pressure.
 if(!due&&value.outcome==='completed'&&Date.now()>=value.attemptedAt+RETRY_INTERVAL){
  const disk=fs.statfsSync(fs.realpathSync(os.userInfo().homedir)),free=disk.bavail*disk.bsize;
  if(!Number.isSafeInteger(free)||free<0)throw Error('Actual native maintenance capacity required');
  due=free<admission.RESERVE_BYTES+admission.DEFAULT_ALLOWANCE_BYTES;
 }
 return {due,begin(){
  const attemptedAt=Date.now(),record={kind:'aglit-package-cd-output-maintenance-cadence-v1',version:1,attemptedAt,nextEligibleAt:attemptedAt+RETRY_INTERVAL,outcome:'running',finishedAt:null};
  files.replace(file,json(record),prior);const started=files.read(file);
  return {finish(outcome){if(!['completed','deferred'].includes(outcome))throw Error('Known maintenance outcome required');files.replace(file,json({...record,outcome,finishedAt:Date.now(),nextEligibleAt:attemptedAt+(outcome==='completed'?SUCCESS_INTERVAL:RETRY_INTERVAL)}),started);}};
 }};
}
async function scratch(){
 const deploy=path.join(sourceRoot,'scripts/deploy');
 const env={...process.env};
 for(const name of ['AGLIT_HEAVY_DEPLOY_LOCK_ROOT','AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID','AGLIT_HEAVY_DEPLOY_RELEASE_SIGNAL_PATH'])delete env[name];
 return new Promise((resolve,reject)=>{
  const child=spawn(process.execPath,[path.join(deploy,'with-heavy-deploy-lease.js'),'--label','ios-upload-scratch-retention','--wait-ms','0','--disk-mode','maintenance','--',process.execPath,path.join(deploy,'ios-upload-scratch.cjs'),'--collect'],{env,stdio:['ignore','pipe','pipe']});
  let output='',failure;
  child.once('error',error=>{failure=error;});
  const capture=piece=>{if(Buffer.byteLength(output)+piece.length<=131072)output+=piece.toString('utf8');else failure ||= Error('Bounded scratch maintenance output required');};
  child.stdout.on('data',capture);child.stderr.on('data',capture);
  child.once('close',(code,signal)=>{if(failure||code!==0||signal)reject(failure||Error('Original scratch maintenance deferred'));else{
   // The collector records actual free blocks separately from logical payload
   // bytes. Preserve that bounded result in the normal runner's output.
   const lines=output.trim().split('\n').filter(line=>!line.startsWith('[HeavyDeployLease] '));
   try{if(lines.length!==1)throw Error('Unambiguous scratch result required');const result=JSON.parse(lines[0]);if(!['removed','deferred','empty','preserved'].includes(result?.disposition))throw Error('Original scratch result required');resolve(result);}catch(error){reject(error);}
  }});
 });
}
async function nativePnpm(config){
 const configPath=path.join(os.homedir(),'.aglit-ai/package-cd/config.json');
 const original=files.read(configPath);if(!original||JSON.stringify(JSON.parse(original.bytes))!==JSON.stringify(config))throw Error('Original idle config required');
 const env={...process.env};
 for(const name of ['AGLIT_HEAVY_DEPLOY_LOCK_ROOT','AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID','AGLIT_HEAVY_DEPLOY_RELEASE_SIGNAL_PATH'])delete env[name];
 return new Promise((resolve,reject)=>{
  // Same runner/all-package lanes remain held while the original global heavy
  // maintenance owner serializes legacy lanes, native CAS and metadata writers.
  const child=spawn(process.execPath,[path.join(sourceRoot,'scripts/deploy/with-heavy-deploy-lease.js'),'--label','pipeline-retention-native-pnpm','--wait-ms','0','--disk-mode','maintenance','--',process.execPath,path.join(sourceRoot,'scripts/deploy/native-pnpm-maintenance.cjs'),'--prune',configPath],{env,stdio:['ignore','pipe','pipe']});
  let output='',failure;
  child.once('error',error=>{failure=error;});
  const capture=piece=>{if(Buffer.byteLength(output)+piece.length<=262144)output+=piece.toString('utf8');else failure ||= Error('Bounded native pnpm result required');};
  child.stdout.on('data',capture);child.stderr.on('data',capture);
  child.once('close',(code,signal)=>{
   try{
    if(failure||code!==0||signal){
     // Forward only the closed native refusal grammar. Never dump captured
     // command output, arguments, paths, environment or provider responses.
     for(const line of output.trim().split('\n').filter(line=>line.startsWith('{'))){
      try{const v=JSON.parse(line);if(Object.keys(v).sort().join(',')==='code,kind,phase'&&v.kind==='aglit-native-pnpm-refusal-v1'&&typeof v.phase==='string'&&typeof v.code==='string'&&/^[a-z][a-z0-9-]{0,63}$/.test(v.phase)&&/^[a-z][a-z0-9-]{0,63}$/.test(v.code))console.error(JSON.stringify({nativePnpmMaintenanceRefusal:{phase:v.phase,code:v.code}}));}catch{/* Unknown child output remains private. */}
     }
     throw failure||Error('Native pnpm maintenance deferred');
    }
    const rows=output.trim().split('\n').filter(line=>line.startsWith('{')).map(line=>JSON.parse(line));
    const selected=rows.filter(row=>row?.nativePnpmStoreRetention);
    if(selected.length!==1||selected[0].nativePnpmStoreRetention.state!=='completed'||!files.read(configPath)?.bytes.equals(original.bytes))throw Error('Positive native pnpm maintenance required');
    resolve(selected[0].nativePnpmStoreRetention);
   }catch(error){reject(error);}
  });
 });
}
async function retryMac(packageName,stopped){
 const root=path.join(os.homedir(),'.aglit-ai/release-artifacts/.package-operations-'+packageName);
 try{files.directory(root,true);}catch(error){if(error.code==='ENOENT')return {state:'empty'};throw error;}
 const names=fs.readdirSync(root);
 if(names.length>65536||names.some(name=>!UUID.test(name)))throw Error('Unknown original package pool preserved');
 const retention=require('../../../scripts/deploy/package-output-retention.cjs');
 let selected;const deadline=Date.now()+10000;
 for(const name of names){
  if(stopped())return {state:'deferred',reason:'stopping'};
  if(Date.now()>deadline)throw Error('Original package inventory budget reached');
  const capsule=path.join(root,name);
  try{
   const candidate=retention.original(capsule);
   if(candidate.allocation.packageName!==packageName||!files.read(path.join(capsule,'native-output-custody.json')))continue;
   // Never backfill a missing creation-time witness or invent terminal state.
   if(!selected||candidate.original.value.createdAt>selected.original.value.createdAt)selected=candidate;
  }catch{ /* Active, legacy and unknown custody stays protected. */ }
 }
 if(selected&&!stopped()){
  retention.groupClosure(selected);const result=await retention.afterBuild(selected.allocation.capsule);
  if(typeof result.evidence!=='string'||path.dirname(result.evidence)!==path.join(selected.allocation.capsule,'collection-runs')||!UUID.test(path.basename(result.evidence,'.json'))||!result.evidence.endsWith('.json'))return {state:'deferred',result};
  const completion=files.read(result.evidence),value=completion&&JSON.parse(completion.bytes);
  if(value?.kind!=='aglit-normal-package-output-collection-v1'||value.version!==1||value.triggerId!==selected.allocation.id||!Number.isFinite(Date.parse(value.finishedAt)))return {state:'deferred',result};
  if(!Array.isArray(value.deferred)||value.deferred.length||!Array.isArray(value.rows)||value.rows.some(row=>row.disposition==='deferred-original-custody-or-reference-change'||row.disposition==='preserved-references-or-adoption'&&(!row.referenceDeferral||row.referenceDeferral.unknownReaderCount!==0)))return {state:'deferred',result};
  return {state:'completed',result};
 }
 return {state:names.length?'deferred':'empty',reason:'no-adopted-terminal-trigger'};
}
async function runClosedOutputMaintenance({config,shouldStop=()=>false}){
 if(process.platform!=='darwin'||shouldStop())return {state:'deferred'};
 let runner,attempt;const lanes=[];
 try{
  files.directory(sourceRoot);files.directory(config.stateDirectory,true);
  if(!scheduling(config.stateDirectory).due)return {state:'deferred'};
  runner=acquireRunnerLock(config.stateDirectory);if(!runner)return {state:'busy'};
  const owners=[...new Set(config.targets.filter(target=>!target.platform||target.platform===process.platform).map(canonicalPackageOwner))].sort();
  if(!owners.length||readCapacityOwnership(config.stateDirectory,owners).size)return {state:'owned-work-protected'};
  const nativeStoreWriters=owners.some(name=>['mobile-app','desktop-app','public-api','web-app','model-proxy-service'].includes(name));
  if(!nativeStoreWriters&&!owners.includes('host-app'))return {state:'unsupported'};
  // Includes finite coordinators: absence of a runner/PID is not lane closure.
  for(const owner of owners){const lane=acquirePackageLane(config.stateDirectory,owner);if(lane.busy)return {state:'busy'};lanes.push(lane);}
  if(shouldStop()||readCapacityOwnership(config.stateDirectory,owners).size)return {state:'owned-work-protected'};
  const schedule=scheduling(config.stateDirectory);if(!schedule.due)return {state:'deferred'};attempt=schedule.begin();
  const rows=[];let deferred=false;
  if(owners.includes('mobile-app')&&!shouldStop())try{const result=await scratch();rows.push({collector:'ios-upload-scratch',result});if(result.disposition==='deferred'||result.disposition==='preserved'||result.rows?.some(row=>row.disposition==='deferred'))deferred=true;}catch{deferred=true;rows.push({collector:'ios-upload-scratch',state:'deferred'});}
  for(const name of ['desktop-app','host-app'])if(owners.includes(name)&&!shouldStop())try{const result=await retryMac(name,shouldStop);rows.push({collector:name,result});if(result.state==='deferred')deferred=true;}catch{deferred=true;rows.push({collector:name,state:'deferred'});}
  if(nativeStoreWriters&&!shouldStop())try{rows.push({collector:'native-pnpm-store',result:await nativePnpm(config)});}catch{deferred=true;rows.push({collector:'native-pnpm-store',state:'deferred'});}
  const outcome=deferred||shouldStop()?'deferred':'completed';attempt.finish(outcome);attempt=null;
  console.log(JSON.stringify({packageCDOutputMaintenance:{state:outcome,rows,nativeDescendantClosureVerified:false}}));
  return {state:outcome,nativeDescendantClosureVerified:false};
 }catch{
  try{attempt?.finish('deferred');}catch{ /* Unknown scheduling records remain protected. */ }
  console.error('Package CD closed-output maintenance deferred; original work preserved.');
  return {state:'deferred'};
 }finally{for(const lane of lanes.reverse())lane.close();runner?.close();}
}
module.exports={runClosedOutputMaintenance};
