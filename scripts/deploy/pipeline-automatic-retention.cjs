#!/usr/bin/env node
'use strict';
// Invoked only by the existing idle build listener, inside the canonical machine
// heavy lease. No scheduler, alternate owner, process termination or rm fallback.
const fs=require('node:fs'),path=require('node:path');
const {spawnSync,execFileSync}=require('node:child_process');
const recoverCapacity=process.argv.length===3&&process.argv[2]==='--recover-capacity';
const planFailedHost=process.argv[2]==='--plan-failed-host';
const recoverFailedHost=process.argv[2]==='--recover-failed-host';
const failedHostIds=[];
if(planFailedHost||recoverFailedHost){
 const args=process.argv.slice(3);if(args.length<2||args.length>8||args.length%2)throw Error('Select one to four exact failed host jobs');
 for(let i=0;i<args.length;i+=2){if(args[i]!=='--job-id'||! /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(args[i+1])||failedHostIds.includes(args[i+1]))throw Error('Invalid failed host selection');failedHostIds.push(args[i+1]);}
}
const planLegacy=process.argv[2]==='--plan-legacy-dependencies';
const recoverLegacy=process.argv[2]==='--recover-legacy-dependencies';
const androidGradle=process.argv.length===3&&['--plan-package-android-gradle-cache','--recover-package-android-gradle-cache'].includes(process.argv[2]);
const planGradle=process.argv.length===3&&['--plan-gradle-cache','--plan-package-android-gradle-cache'].includes(process.argv[2]);
const recoverGradle=process.argv.length===3&&['--recover-gradle-cache','--recover-package-android-gradle-cache'].includes(process.argv[2]);
const planLegacyNx=process.argv.length===3&&process.argv[2]==='--plan-legacy-nx-cache';
const recoverLegacyNx=process.argv.length===3&&process.argv[2]==='--recover-legacy-nx-cache';
const planManual=process.argv[2]==='--plan-manual-dependencies';
const recoverManual=process.argv[2]==='--recover-manual-dependencies';
const manualWorktree=process.argv[4],manualHead=process.argv[6];
if(planManual||recoverManual){
 if(process.argv.length!==7||process.argv[3]!=='--worktree'||!path.isAbsolute(manualWorktree)||path.resolve(manualWorktree)!==manualWorktree||process.argv[5]!=='--expected-head'||! /^[a-f0-9]{40}$/.test(manualHead))throw Error('Select one exact absolute manual worktree and expected source');
}
const planTooling=process.argv[2]==='--plan-tooling-use';
const recoverTooling=process.argv[2]==='--recover-tooling-use';
const toolingObservation=process.argv[4];
const retireSelectedTooling=process.argv[2]==='--retire-tooling';
const toolingShas=[];
if(retireSelectedTooling){
 const args=process.argv.slice(3);if(args.length<2||args.length>4||args.length%2)throw Error('Select one or two exact tooling sources');
 for(let i=0;i<args.length;i+=2){if(args[i]!=='--source-sha'||! /^[a-f0-9]{40}$/.test(args[i+1])||toolingShas.includes(args[i+1]))throw Error('Invalid tooling source selection');toolingShas.push(args[i+1]);}
}
if(planTooling||recoverTooling){if(process.argv.length!==5||process.argv[3]!=='--owner-observation'||!path.isAbsolute(toolingObservation))throw Error('Exact private tooling owner observation required');}
if(process.argv.length!==2&&!recoverCapacity&&!planLegacy&&!recoverLegacy&&!planGradle&&!recoverGradle&&!planTooling&&!recoverTooling&&!retireSelectedTooling&&!planManual&&!recoverManual&&!planLegacyNx&&!recoverLegacyNx&&!planFailedHost&&!recoverFailedHost)throw Error('Unknown Pipeline retention arguments');
const legacyJobIds=[];
if(planLegacy||recoverLegacy){
 const args=process.argv.slice(3);
 if(args.length<2||args.length>4||args.length%2)throw Error('Select one or two exact legacy job IDs');
 for(let i=0;i<args.length;i+=2){
  if(args[i]!=='--job-id'||! /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(args[i+1])||legacyJobIds.includes(args[i+1]))throw Error('Invalid or duplicate legacy job ID');
  legacyJobIds.push(args[i+1]);
 }
}
const sourceRoot=path.resolve(__dirname,'../..');
function assertRecoveryLease(){
 if(process.platform!=='darwin')throw Error('Native macOS capacity recovery required');
 const leaseRoot=path.join(require('node:os').homedir(),'.aglit-ai/deploy/aglit-ai/.deploy-locks');
 if(process.env.AGLIT_HEAVY_DEPLOY_LOCK_ROOT&&path.resolve(process.env.AGLIT_HEAVY_DEPLOY_LOCK_ROOT)!==leaseRoot)throw Error('Canonical machine-heavy lease required');
 const file=path.join(leaseRoot,'build.lease/owner.json'),st=fs.lstatSync(file);
 if(!st.isFile()||st.isSymbolicLink()||st.uid!==process.getuid()||(st.mode&0o022)||st.size>32768)throw Error('Original heavy lease owner unavailable');
 const owner=JSON.parse(fs.readFileSync(file,'utf8'));
 if(Number(process.env.AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID)!==process.ppid||owner.pid!==process.ppid||owner.family!=='build'||!execFileSync('/bin/ps',['-p',String(process.ppid),'-o','args='],{encoding:'utf8',timeout:5000,maxBuffer:32768}).includes(path.join(sourceRoot,'scripts/deploy/with-heavy-deploy-lease.js')))throw Error('Recovery must be the original heavy lease child');
}
if(recoverCapacity||planLegacy||recoverLegacy||planGradle||recoverGradle||planTooling||recoverTooling||retireSelectedTooling||planManual||recoverManual||planLegacyNx||recoverLegacyNx||planFailedHost||recoverFailedHost)assertRecoveryLease();
const config=JSON.parse(fs.readFileSync(process.env.AGLIT_PIPELINE_RUNNER_CONFIG,'utf8'));
if(process.platform!=='darwin'||!path.isAbsolute(config.repo)||!path.isAbsolute(config.stateDirectory))throw Error('Automatic retention needs verified macOS paths');
let endpoint;
async function api(body){
 // Local native retention uses the original local guards without cloud access.
 // Require remote authority only for branches that actually call the runner.
 endpoint??=require('./pipeline-runner-endpoint.cjs').pipelineRunnerEndpoint(config);
 const token=fs.readFileSync(config.buildCredentialPath,'utf8').trim();
 const ingress=fs.readFileSync(config.ingressCredentialPath,'utf8').trim();
 const response=await fetch(endpoint,{method:'POST',headers:{Authorization:'Bearer '+token,'x-aglit-pipeline-ingress':ingress,'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(20000)});
 if(!response.ok){const error=Error('Retention authorization unavailable ('+response.status+')');error.status=response.status;throw error;}
 return response.json();
}
let routineAttempt;
(async()=>{
 if(process.argv.length===2){
  assertRecoveryLease();
  routineAttempt=require('./pipeline-retention-cadence.cjs').beginRoutineRetention(config.stateDirectory,sourceRoot,process.ppid);
  if(!routineAttempt){console.log(JSON.stringify({routinePipelineRetention:{state:'deferred',reason:'hourly-attempt-cadence'}}));return;}
  console.log(JSON.stringify({routinePipelineRetention:{state:'started',...routineAttempt.value}}));
 }
 const {nativePackageManager}=require('./native-package-manager.cjs');
 const {pipelineRoot}=require('./pipeline-build-lane.cjs');
 const store=path.join(pipelineRoot(config),'shared','package-store');
 let legacyNxDeferred=false;
 const retireLegacyNx=apply=>{
  const assertIdle=()=>{assertRecoveryLease();require('./pipeline-package-store.cjs').assertIdleLanes(pipelineRoot(config));};
  const result=require('./pipeline-legacy-nx-cache-retention.cjs').retireLegacyNxCache({config,apply,assertIdle});
  console.log(JSON.stringify({legacyNxCacheRetention:result}));
  if(result.deferred)legacyNxDeferred=true;
  return result;
 };
 if(planLegacyNx||recoverLegacyNx){if(retireLegacyNx(recoverLegacyNx).deferred)throw Error('Legacy Nx cache retirement deferred; no fallback');return;}

 if(planFailedHost||recoverFailedHost){
  const policy=require('./pipeline-package-store.cjs'),close=await policy.acquireStore({store,jobId:'idle-selected-failed-host-retention',wait:false});
  try{
   // Exact host-only output retirement cannot mutate an independent warm
   // resource lane. Keep the global store lease, and require all host lanes idle.
   const assertIdle=()=>{assertRecoveryLease();const host=path.join(pipelineRoot(config),'host-app'),stat=fs.lstatSync(host);if(!stat.isDirectory()||stat.isSymbolicLink()||fs.realpathSync(host)!==host)throw Error('Canonical host lane root required');policy.assertIdleLanes(host);};assertIdle();
   // The canonical host cursor returns four failed records per page and may
   // filter an entire protected page to zero. Empty is not end-of-inventory.
   const found=new Map();
   for(let page=0;page<32&&found.size<failedHostIds.length;page++){
    assertIdle();const {jobs}=await api({action:'retention-candidates',scope:'host-intermediates'});
    if(!Array.isArray(jobs)||jobs.length>100)throw Error('Invalid failed host candidates');
    for(const job of jobs)if(failedHostIds.includes(job.jobId)){
     if(found.has(job.jobId)&&JSON.stringify(found.get(job.jobId))!==JSON.stringify(job))throw Error('Failed host candidate changed during selection');
     found.set(job.jobId,job);
    }
   }
   const selected=failedHostIds.map(id=>found.get(id));
   if(selected.some(job=>!job))throw Error('Original failed host selection unavailable within bounded canonical pages');
   const rows=[];
   for(const job of selected){
    if(!/^[a-f0-9]{40}$/.test(job.sha)||!Number.isSafeInteger(job.updatedAt))throw Error('Invalid failed host owner');
    assertIdle();const workspace=require('./pipeline-build-workspace.cjs').buildWorkspace(config,job.jobId),stat=fs.lstatSync(workspace.manifest);
    if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size>65536||stat.uid!==process.getuid()||(stat.mode&0o077))throw Error('Original private failed host manifest required');
    const manifest=JSON.parse(fs.readFileSync(workspace.manifest,'utf8'));
    if(manifest.version!==2||manifest.jobId!==job.jobId||manifest.source!==job.sha)throw Error('Failed host canonical/native owner mismatch');
    rows.push(...await require('./pipeline-host-retention.cjs').retireFailedIntermediates(config,manifest,()=>api({action:'retention-authorize',scope:'host-intermediates',jobId:job.jobId,expectedUpdatedAt:job.updatedAt}),assertIdle,{dryRun:planFailedHost}));
   }
   console.log(JSON.stringify({selectedFailedHostRetention:{mode:planFailedHost?'plan':'apply',rows}}));
  }finally{close();}
  return;
 }

 if(planManual||recoverManual){
  const policy=require('./pipeline-package-store.cjs');
  const close=await policy.acquireStore({store,jobId:'idle-manual-worktree-dependency-retention',wait:false});
  try{
   // The selected manual sibling has its own complete native/pin guards. The
   // shared-store lease still excludes installers; unrelated warm lane work
   // cannot indefinitely postpone disposing of this exact unused installation.
   assertRecoveryLease();
   const result=spawnSync('python3',[path.join(__dirname,'pipeline-failed-candidate-retention.py'),'--repo',config.repo,'--state-directory',config.stateDirectory,'--manual-worktree',manualWorktree,'--expected-head',manualHead,...(recoverManual?['--apply']:[])],{encoding:'utf8',timeout:1200000,maxBuffer:256000});
   process.stdout.write(result.stdout||'');if(result.stderr)process.stderr.write(result.stderr.slice(-2000));
   if(result.error||result.status!==0)throw Error('Manual generated-dependency retirement deferred; no fallback');
  }finally{close();}
  return;
 }
 if(retireSelectedTooling){
  const policy=require('./pipeline-package-store.cjs');
  const before=fs.statfsSync(pipelineRoot(config));
  const evidence=path.join(config.stateDirectory,'tooling-retirement');
  const close=await policy.acquireStore({store,jobId:'idle-selected-tooling-retention',wait:false});
  let receipt={version:1,startedAt:Date.now(),sourceShas:toolingShas,freeBytesBefore:before.bavail*before.bsize,rows:[]},failure;
  const file=path.join(evidence,Date.now()+'-'+process.pid+'.json');
  const save=()=>{
   const temporary=file+'.tmp',fd=fs.openSync(temporary,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);
   try{fs.writeFileSync(fd,JSON.stringify(receipt)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}fs.renameSync(temporary,file);
   const dir=fs.openSync(evidence,fs.constants.O_RDONLY);try{fs.fsyncSync(dir);}finally{fs.closeSync(dir);}
  };
  let ready=false;
  try{
   if(!fs.existsSync(evidence))fs.mkdirSync(evidence,{mode:0o700});const st=fs.lstatSync(evidence);
   if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==process.getuid()||(st.mode&0o077)||fs.realpathSync(evidence)!==evidence)throw Error('Private original tooling retirement evidence required');ready=true;save();
   const assertIdle=()=>{assertRecoveryLease();policy.assertIdleLanes(pipelineRoot(config));};assertIdle();
   receipt.rows=require('./pipeline-tooling-retention.cjs').retireTooling(config,{sourceShas:toolingShas,assertIdle,onLedger:rows=>{receipt.rows=[...rows];save();}});
  }catch(error){failure=error;receipt.error=error.message;}
  finally{try{const after=fs.statfsSync(pipelineRoot(config));receipt={...receipt,completedAt:Date.now(),freeBytesAfter:after.bavail*after.bsize,netFreeBytes:after.bavail*after.bsize-receipt.freeBytesBefore};if(ready)save();}finally{close();}}
  console.log(JSON.stringify({selectedToolingRetirement:{receipt:file,...receipt}}));if(failure)throw failure;return;
 }
 if(planTooling||recoverTooling){
  await require('./pipeline-tooling-use-settlement.cjs').settleClosedToolingUse({config,apply:recoverTooling,observationFile:toolingObservation,assertRecoveryLease});
  return;
 }
 if(planGradle||recoverGradle){
  await require('./pipeline-gradle-cache-retention.cjs').retireGradleCache({config,apply:recoverGradle,assertRecoveryLease,packageCdAndroid:androidGradle});
  return;
 }
 if(planLegacy||recoverLegacy){
  const policy=require('./pipeline-package-store.cjs');
  const close=await policy.acquireStore({store,jobId:'idle-legacy-failed-dependency-retention',wait:false});
  try{
   const assertIdle=()=>{assertRecoveryLease();policy.assertIdleLanes(pipelineRoot(config));};assertIdle();
   const {jobs}=await api({action:'retention-candidates'});
   if(!Array.isArray(jobs)||jobs.length>100)throw Error('Invalid legacy failed candidates');
   const evidence=path.join(config.stateDirectory,'automatic-retention');
   if(fs.existsSync(evidence)&&(!fs.lstatSync(evidence).isDirectory()||fs.lstatSync(evidence).isSymbolicLink()))throw Error('Unsafe retention evidence directory');
   fs.mkdirSync(evidence,{recursive:true,mode:0o700});let inspected=0,deferred=0;
   for(const job of jobs){
    if(!job||Object.keys(job).sort().join(',')!=='jobId,sha,updatedAt'||! /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(job.jobId)||! /^[a-f0-9]{40}$/.test(job.sha)||!Number.isSafeInteger(job.updatedAt))throw Error('Invalid legacy failed owner');
    if(!legacyJobIds.includes(job.jobId))continue;
    const source=path.join(path.dirname(config.stateDirectory),'pipeline-sources',job.jobId);
    if(!fs.existsSync(path.join(source,'node_modules','.pnpm-workspace-state-v1.json')))continue;
    if(++inspected>2)break;assertIdle();
    const owner=await api({action:'retention-authorize',jobId:job.jobId,expectedUpdatedAt:job.updatedAt});
    if(owner.jobId!==job.jobId||owner.sha!==job.sha||owner.action!=='build'||owner.status!=='failed'||owner.authority!=='authenticated-pipeline-runner'||owner.evidence!==endpoint+'#'+job.jobId||typeof owner.observedAt!=='number'||Math.abs(Date.now()/1000-owner.observedAt)>60)throw Error('Invalid legacy retention authorization');
    const observation=path.join(evidence,Date.now()+'-'+job.jobId+'-legacy-dependencies.json');
    fs.writeFileSync(observation,JSON.stringify({...owner,failedUpdatedAt:job.updatedAt})+'\n',{flag:'wx',mode:0o600});
    const result=spawnSync('python3',[path.join(__dirname,'pipeline-failed-candidate-retention.py'),'--repo',config.repo,'--state-directory',config.stateDirectory,'--owner-observation',observation,'--legacy-dependencies-only',...(recoverLegacy?['--apply']:[])],{encoding:'utf8',timeout:240000,maxBuffer:256000});
    if(result.error)throw Error('Legacy dependency collector unavailable');
    if(result.status!==0)deferred++;
    process.stdout.write(result.stdout||'');if(result.stderr)process.stderr.write(result.stderr.slice(-2000));
   }
   console.log(JSON.stringify({legacyDependencyRetention:{mode:recoverLegacy?'apply':'plan',requestedJobIds:legacyJobIds,inspected:Math.min(inspected,2),deferred,unavailable:legacyJobIds.length-Math.min(inspected,2)}}));
  }finally{close();}
  return;
 }
 const env={...process.env,COREPACK_DEFAULT_TO_LATEST:'0',COREPACK_ENABLE_DOWNLOAD_PROMPT:'0',CI:'true'};
 const pm=nativePackageManager('pnpm');
 if(recoverCapacity&&!fs.existsSync(store))throw Error('Configured package store unavailable');
 if(recoverCapacity){
  const pin=JSON.parse(fs.readFileSync(path.join(sourceRoot,'package.json'),'utf8')).packageManager;
  const version=spawnSync(pm.executable,[...pm.args,'--version'],{cwd:sourceRoot,env,encoding:'utf8',timeout:120000,maxBuffer:4096});
  if(version.error||version.status!==0||typeof pin!=='string'||pin.split('+')[0]!=='pnpm@'+version.stdout.trim())throw Error('Capacity recovery requires the frozen package-manager pin');
 }
 if(!recoverCapacity){
  retireLegacyNx(true);
  assertRecoveryLease();
  const policy=require('./pipeline-package-store.cjs');
  let jobs;
  try{({jobs}=await api({action:'retention-candidates',scope:'host-intermediates'}));}
  catch(error){
   // Older authenticated Workers explicitly reject this optional protocol.
   // No legacy authority is substituted for these new output paths.
   if(![400,404].includes(error.status))throw error;
   jobs=[];console.log(JSON.stringify({failedHostIntermediateRetention:[{action:'deferred',reason:'host-retention-protocol-unavailable',status:error.status}]}));
  }
  if(!Array.isArray(jobs)||jobs.length>100)throw Error('Invalid failed host retention candidates');
  if(jobs.length){
  const close=await policy.acquireStore({store,jobId:'idle-failed-host-retention',wait:false});
  try{
   const assertIdle=()=>{assertRecoveryLease();policy.assertIdleLanes(pipelineRoot(config));};assertIdle();
   const rows=await require('./pipeline-artifact-retention.cjs').retireClosedFailedHostArtifacts(config,jobs,job=>api({action:'retention-authorize',scope:'host-intermediates',jobId:job.jobId,expectedUpdatedAt:job.updatedAt}),assertIdle);
   if(rows.length)console.log(JSON.stringify({failedHostIntermediateRetention:rows}));
  }finally{close();}
  }
 }
 if(fs.existsSync(store))await require('./pipeline-package-store.cjs').retireStore({store,pm,capacityRecovery:recoverCapacity,run:async(executable,args,options)=>{
  if(recoverCapacity)assertRecoveryLease();
  const result=spawnSync(executable,args,{cwd:sourceRoot,env,encoding:'utf8',timeout:options.timeout,maxBuffer:256000});
  if(result.error||result.status!==0)throw Error('Supported pnpm store retirement failed; no deletion fallback');
  process.stdout.write(result.stdout||'');
 }});
 if(recoverCapacity)return;
 require('./pipeline-tooling-retention.cjs').retireTooling(config);
 const {jobs}=await api({action:'retention-candidates'});
 if(!Array.isArray(jobs)||jobs.length>100)throw Error('Invalid retention candidates');
 const root=path.join(config.stateDirectory,'automatic-retention');
 if(fs.existsSync(root)&&(!fs.lstatSync(root).isDirectory()||fs.lstatSync(root).isSymbolicLink()))throw Error('Unsafe retention evidence directory');
 fs.mkdirSync(root,{recursive:true,mode:0o700});
 let inspected=0;
 for(const job of jobs){
  if(!job||Object.keys(job).some(k=>!['jobId','sha','updatedAt'].includes(k))||! /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(job.jobId)||! /^[a-f0-9]{40}$/.test(job.sha)||!Number.isSafeInteger(job.updatedAt))throw Error('Invalid retention owner');
  const candidate=path.join(config.stateDirectory,'candidates',job.jobId);
  // This collector supports only old dependency-only candidates. Archives,
  // receipts, unknown content and current external build workspaces stay pinned.
  if(!fs.existsSync(candidate)||!fs.lstatSync(candidate).isDirectory()||fs.lstatSync(candidate).isSymbolicLink())continue;
  const children=fs.readdirSync(candidate);if(children.length!==1||children[0]!=='source')continue;
  if(++inspected>4)break;
  const owner=await api({action:'retention-authorize',jobId:job.jobId,expectedUpdatedAt:job.updatedAt});
  if(owner.jobId!==job.jobId||owner.sha!==job.sha||owner.action!=='build'||owner.status!=='failed'||owner.authority!=='authenticated-pipeline-runner'||owner.evidence!==endpoint+'#'+job.jobId||typeof owner.observedAt!=='number'||Math.abs(Date.now()/1000-owner.observedAt)>60)throw Error('Invalid retention authorization');
  const observation=path.join(root,Date.now()+'-'+job.jobId+'.json');
  fs.writeFileSync(observation,JSON.stringify(owner)+'\n',{flag:'wx',mode:0o600});
  const result=spawnSync('python3',[path.join(__dirname,'pipeline-failed-candidate-retention.py'),'--repo',config.repo,'--state-directory',config.stateDirectory,'--owner-observation',observation,'--apply'],{encoding:'utf8',timeout:240000,maxBuffer:256000});
  // Guard refusals are recorded by the canonical collector and never bypassed.
  if(result.error)throw Error('Retention collector unavailable');
  process.stdout.write(result.stdout||'');
  if(result.stderr)process.stderr.write(result.stderr.slice(-2000));
 }
 if(legacyNxDeferred)throw Error('Legacy Nx cache retirement deferred; other independent retention completed');
})().then(()=>{
 if(routineAttempt){assertRecoveryLease();routineAttempt.finish('completed');}
}).catch(error=>{
 if(routineAttempt)try{assertRecoveryLease();routineAttempt.finish('failed');}catch{}
 console.error(error.message);process.exitCode=1;
});
