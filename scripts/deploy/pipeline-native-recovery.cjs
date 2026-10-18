'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawn,execFileSync}=require('node:child_process');
const {openStore,read,hash}=require('./pipeline-native-recovery-store.cjs');
const requestSchema=require('../../packages/types/schema/pipeline-native-recovery.schema.json');
const operators=require('../../packages/pipeline-app/data/release-operators.json');
const deviceId='6274c588cc041450',physicalHost='allens-macbook-pro.tailnet.ts.net';
const upstream='https://pipeline.aglit.ai';
function validate(value,rule=requestSchema){
 if(rule.oneOf){let matches=0;for(const r of rule.oneOf)try{validate(value,r);matches++;}catch{}if(matches!==1)throw Error('Closed native recovery request required');return;}
 if(Object.hasOwn(rule,'const')&&rule.const!==value||rule.enum&&!rule.enum.includes(value))throw Error('Invalid recovery constant');
 const type=value===null?'null':Array.isArray(value)?'array':Number.isSafeInteger(value)?'integer':typeof value;
 if(rule.type&&type!==rule.type)throw Error('Invalid recovery type');
 if(type==='object'){if((rule.required??[]).some(k=>!Object.hasOwn(value,k))||Object.keys(value).some(k=>!Object.hasOwn(rule.properties,k)))throw Error('Unknown recovery field');for(const[k,v]of Object.entries(value))validate(v,rule.properties[k]);}
 if(type==='string'&&rule.pattern&&!new RegExp(rule.pattern).test(value)||type==='integer'&&rule.minimum!==undefined&&value<rule.minimum)throw Error('Invalid recovery value');
}
function birth(pid){return hash(execFileSync('/bin/ps',['-p',String(pid),'-o','lstart='],{encoding:'utf8',timeout:3000}).trim());}
function original(config,configPath,root){
 const source=require('./pipeline-listener-update.cjs').verifyUpdaterProfile({root,config,configPath});
 const tree=execFileSync('git',['-C',root,'rev-parse','HEAD^{tree}'],{encoding:'utf8',timeout:3000}).trim();
 return{source,sourceTree:tree,configDigest:hash(read(configPath)),credentialDigests:['commandCredentialPath','buildCredentialPath','ingressCredentialPath'].map(k=>hash(read(config[k],32768)))};
}
function sameCustody(a,b){return a.source===b.source&&a.sourceTree===b.sourceTree&&a.configDigest===b.configDigest&&JSON.stringify(a.credentialDigests)===JSON.stringify(b.credentialDigests);}
function createNativeRecovery({config,configPath,root}){
 // An optional missing consumer is an honest unavailable capability. It is not
 // installed, fetched, or launched by opening the existing Pipeline page.
 const installed=original(config,configPath,root),store=openStore(config),live=new Map();
 const ingress=read(config.ingressCredentialPath,32768).toString().trim();
 const headersFor=req=>{const h={'x-aglit-pipeline-ingress':ingress};for(const key of ['cookie','authorization','x-aglit-csrf-token','x-csrf-token','x-aglit-csrf'])if(typeof req.headers[key]==='string')h[key]=req.headers[key];return h;};
 async function cloud(headers,pathname,options={}){
  // Pipeline intentionally rejects every non-Pipeline path after its router.
  // Resolve the same session's real user through the canonical user origin.
  const target=pathname==='/api/users/me'?'https://console.aglit.ai/api/users/me':upstream+pathname;
  const routedHeaders={...headers,...options.headers};if(pathname==='/api/users/me')delete routedHeaders['x-aglit-pipeline-ingress'];
  let response;try{response=await fetch(target,{...options,headers:routedHeaders,redirect:'error',signal:AbortSignal.timeout(15000)});}catch{const error=Error('Authenticated authority transport unavailable');error.nativeRecoveryStatus=503;error.nativeRecoveryReason='authority-unavailable';throw error;}
  if(!response.ok){const error=Error('Authenticated Pipeline authority unavailable');error.nativeRecoveryStatus=response.status===401?401:response.status===403?403:503;error.nativeRecoveryReason=response.status===401?'login-required':response.status===403?'operator-denied':'authority-unavailable';throw error;}
  const text=await response.text();if(text.length>2000000)throw Error('Pipeline authority response exceeds bound');return JSON.parse(text);
 }
 async function authority(headers){
  // Both requests enter the original consolidated cloud middleware. In
  // particular /api/pipeline rejects impersonation and non-operator sources.
  const snapshot=await cloud(headers,'/api/pipeline'),snapshotObservedAt=performance.now();
  const profile=await cloud(headers,'/api/users/me');const actor=profile.user;
  if(typeof actor?.id!=='string'||!actor.id||typeof actor.email!=='string'||!operators.includes(actor.email.trim().toLowerCase())){const error=Error('Verified Pipeline principal required');error.nativeRecoveryStatus=403;error.nativeRecoveryReason='authority-invalid';throw error;}
  return{snapshot,snapshotObservedAt,actor:{userId:actor.id,email:actor.email.trim().toLowerCase()}};
 }
 function policy(snapshot,job){
  if(!snapshot.policies?.some(p=>p.flowId==='public-api'&&p.channel==='production'&&p.deployEnabled===true))throw Error('Deploys disabled for this transition');
  const target=snapshot.jobs?.find(j=>j.id===job.targetJobId);
  if(!target||target.action!=='resource-release'||target.resourceId!=='public-worker'||target.state!=='uncertain'||target.listenerUpdateOnly||target.updatedAt!==job.targetUpdatedAt||target.resourceReceipt)throw Error('Original quarantined publication changed');
  if(hash(JSON.stringify(target))!==job.targetDigest)throw Error('Original publication custody changed');
  // Historical/mobile ownership is preserved, not reclassified as terminal and
  // not treated as a live main-Worker publisher. Actual native child ownership,
  // the canonical heavy lease and public-api deploy lock independently fence
  // dispatch; current cloud publishers of this same resource also exclude it.
  if(snapshot.jobs.some(j=>j.id!==target.id&&j.action==='resource-release'&&j.resourceId==='public-worker'&&['queued','running','dispatching'].includes(j.state)))throw Error('Another public Worker workflow owns publication');
 }
 const publicState=fresh=>({version:1,installed:true,source:installed.source,deviceId,physicalHost,canRequestRepair:!store.list().some(j=>!['verified','failed'].includes(j.state)&&!require('./pipeline-native-recovery-continuation.cjs').resolvedPredecessor(store,j)&&!require('./pipeline-native-recovery-continuation.cjs').unownedPublishedListenerClaim(store,j,config,fresh,installed.source)&&!require('./pipeline-native-recovery-continuation.cjs').unownedFailedPublisher(store,j,config,fresh,installed.source)),jobs:store.list().filter(j=>j.actor.userId===fresh.actor.userId).map(store.publicJob),publicationContinuations:require('./pipeline-native-recovery-continuation.cjs').offeredContinuations({config,configPath,root,store,source:installed.source,snapshot:fresh.snapshot,actor:fresh.actor})});
 function verifyJob(job){if(!sameCustody(installed,original(config,configPath,root))||!sameCustody(job,installed)||job.deviceId!==deviceId||job.physicalHost!==physicalHost)throw Error('Original native repair custody changed');}
 function verifyPublicationContinuation(job,fresh){
  if(!job.publicationContinuation)return;
  require('./pipeline-native-recovery-continuation.cjs').verifyCheckpoint({checkpoint:job.publicationContinuation,config,configPath,root,store,source:job.source,snapshot:fresh.snapshot,actor:fresh.actor,targetJobId:job.targetJobId,successorJobId:job.id});
 }
 const secretEqual=(a,b)=>{const x=Buffer.from(a||''),y=Buffer.from(b||'');return x.length===y.length&&crypto.timingSafeEqual(x,y);};
 function recordAuthorizationDenial(jobId,phase,error){
  try{
   if(typeof jobId!=='string'||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(jobId)||!['active-occurrence','verify-profile','authority','operator','policy','continuation'].includes(phase))return;
   const message=typeof error?.message==='string'?error.message:'',reason=typeof error?.nativeRecoveryReason==='string'?error.nativeRecoveryReason:'';
   const git=error?.syscall==='spawnSync git'||message.startsWith('Command failed: git ');
   const category=phase==='verify-profile'?(message.includes('still owns native work')?'native-role-busy':git?'source-git':'verify-profile'):phase==='authority'?(['login-required','operator-denied','authority-invalid'].includes(reason)?'authority-denied':'authority-transport'):phase==='continuation'?'policy':phase;
   const parent=config.stateDirectory,file=path.join(parent,'proxy.log'),directory=fs.lstatSync(parent),named=fs.lstatSync(file),held=fs.fstatSync(2);
   if(fs.realpathSync(parent)!==parent||!directory.isDirectory()||directory.isSymbolicLink()||directory.uid!==process.getuid()||(directory.mode&0o077)||fs.realpathSync(file)!==file||!named.isFile()||named.isSymbolicLink()||named.nlink!==1||named.uid!==process.getuid()||held.dev!==named.dev||held.ino!==named.ino||held.uid!==named.uid||!held.isFile())return;
   fs.writeSync(2,JSON.stringify({nativeRepairAuthorizationDenial:{jobId,phase,category}})+'\n');
  }catch{/* Diagnostics never replace or relax the original denial. */}
 }
 async function authorizeChild(body,secret){
  let phase='active-occurrence';
  try{
   if(!body||Object.keys(body).sort().join(',')!=='jobId,source'||typeof body.jobId!=='string')throw Error('Closed native child authorization required');
   const deadline=Date.now()+5000;
   for(;;){
    phase='active-occurrence';const active=live.get(body.jobId),job=store.get(body.jobId);
    if(!active||job.state!=='worker-running'||body.source!==job.source||!secretEqual(job.lease,secret)||active.pid!==job.workerExecution?.pid||birth(active.pid)!==job.workerExecution.birthDigest)throw Error('Original native child is not admitted');
    try{
     phase='verify-profile';verifyJob(job);phase='authority';const fresh=await authority(active.headers);
     phase='operator';if(fresh.actor.userId!==job.actor.userId)throw Error('Original operator account changed');
     phase='policy';policy(fresh.snapshot,job);phase='continuation';verifyPublicationContinuation(job,fresh);
     return{authorized:true,kind:'native-pipeline-recovery',jobId:job.id,sourceSha:job.source};
    }catch(error){
     // A brief listener-owned housekeeping child can settle while this publisher
     // holds the heavy lease. Retry proof only; never replay publication or claim.
     if(!String(error.message).includes('still owns native work')||Date.now()>=deadline)throw error;
     await new Promise(resolve=>setTimeout(resolve,250));
    }
   }
  }catch(error){recordAuthorizationDenial(body?.jobId,phase,error);throw error;}
 }
 function executeWorker(job,headers){
  const workspace=path.join(store.root,job.id);fs.mkdirSync(workspace,{mode:0o700});
  const authorization=path.join(workspace,'authorization.json'),proof=path.join(workspace,'publication.json');
  fs.writeFileSync(authorization,JSON.stringify({version:1,kind:'native-pipeline-recovery',jobId:job.id,lease:job.lease,source:job.source,configPath,sourceRoot:root})+'\n',{flag:'wx',mode:0o600});
  const env={...process.env};for(const key of Object.keys(env))if(/^AGLIT_PIPELINE_|^PIPELINE_|^AGLIT_DEPLOY_SOURCE_|^AGLIT_HEAVY_DEPLOY_/.test(key))delete env[key];
  delete env.AGLIT_DEPLOY_COMMITTED_SOURCE;delete env.AGLIT_DEPLOY_STARTUP_CLEANUP_DONE;
  Object.assign(env,{AGLIT_PIPELINE_RUNNER_CONFIG:configPath,AGLIT_PIPELINE_NATIVE_RECOVERY_AUTHORIZATION:authorization,AGLIT_PIPELINE_NATIVE_RECOVERY_PROOF:proof,AGLIT_DEPLOY_SOURCE_REVISION:job.source,AGLIT_DEPLOY_CONFIG_ROOT:config.operatorConfigRoot||config.repo,AGLIT_PUBLIC_API_MAIN_WORKER_ONLY:'1'});
  const output=fs.openSync(path.join(workspace,'execution.log'),'wx',0o600);
  let child;try{child=spawn(process.execPath,['scripts/deploy/with-heavy-deploy-lease.js','--label','pipeline-native-recovery-'+job.id,'--wait-ms','300000','--maintenance-script','packages/desktop-app/scripts/deploy.js','--',process.execPath,'packages/desktop-app/scripts/deploy.js','--managed-rollout','--managed-public-api-only','--no-pull','--no-bump'],{cwd:root,env,stdio:['ignore',output,output]});}finally{fs.closeSync(output);}
  const active={headers,child,pid:child.pid};live.set(job.id,active);
  child.once('spawn',()=>{try{store.transaction(()=>{const current=store.get(job.id);if(current.state!=='worker-running'||current.workerExecution)throw Error('Original native claim changed');current.workerExecution={pid:child.pid,birthDigest:birth(child.pid),startedAt:Date.now(),exitCode:null,closedAt:null};current.revision++;current.updatedAt=Date.now();store.save(current);});}catch{active.uncertain=true;}});
  child.once('error',()=>{active.uncertain=true;});
  child.once('close',(code,signal)=>{try{store.transaction(()=>{const current=store.get(job.id);if(current.state!=='worker-running')throw Error('Native worker completion changed');
    let receipt=null;if(code===0&&!signal&&!active.uncertain)receipt=require('./pipeline-native-recovery-publication.cjs').readProof(proof,{root,jobId:job.id,source:job.source});
    current.state=receipt?(current.publicationContinuation?'verified':'worker-published'):'uncertain';current.reason=receipt?'Actual main Worker publication and HTTPS UI bytes verified; listener adoption remains separate.':'Native outcome unconfirmed; inspect the original job and do not replay.';
    current.workerExecution={...current.workerExecution,exitCode:Number.isInteger(code)?code:null,signal:signal||null,closedAt:Date.now()};if(receipt)current.publication=receipt;
    current.revision++;current.updatedAt=Date.now();store.save(current);
   });}catch{/* Preserve the original executing record, never manufacture failure. */}finally{live.delete(job.id);}});
 }
 async function executeListeners(job,headers){
  // The capability is a real authenticated request through both newly loaded
  // Worker and Durable Object code. A publication receipt alone cannot pass it.
  const capabilities=await cloud(headers,'/api/pipeline/native-recovery-capabilities');
  if(Object.keys(capabilities).sort().join(',')!=='listenerCapability,version'||capabilities.version!==1||capabilities.listenerCapability!=='guarded-listeners-v2')throw Error('Loaded guarded listener consumer unavailable');
  const fresh=await authority(headers);if(fresh.actor.userId!==job.actor.userId)throw Error('Original recovery operator changed');policy(fresh.snapshot,job);
  const unresolved=fresh.snapshot.jobs.filter(j=>j.listenerUpdateOnly&&j.listenerUpdate?.state!=='verified'&&!j.listenerContinuedBy&&['queued','running','dispatching','uncertain'].includes(j.state));
  const partial=unresolved.filter(j=>j.state==='uncertain'&&j.listenerUpdate?.version===2&&j.listenerUpdate.state==='build-ready'&&j.listenerUpdate.revision===3&&!j.listenerContinuation&&!fresh.snapshot.jobs.some(c=>c.listenerContinuation?.parentJobId===j.id));
  if(unresolved.length&&(unresolved.length!==1||partial.length!==1))throw Error('One exact unowned partial listener checkpoint required');
  const continuation=partial.length?{continueListenerJobId:partial[0].id,expectedListenerUpdatedAt:partial[0].updatedAt}:{};
  const response=await cloud(headers,'/api/pipeline/commands',{method:'POST',headers:{Origin:upstream,'Content-Type':'application/json'},body:JSON.stringify({action:'resource-release',flowId:'public-api',resourceId:'public-worker',channel:'production',sha:job.source,listenerUpdateOnly:true,...continuation,requestId:'native-listeners-'+job.id})});
  const cloudJob=response.job;
  if(!cloudJob||cloudJob.action!=='resource-release'||cloudJob.resourceId!=='public-worker'||cloudJob.sha!==job.source||cloudJob.listenerUpdateOnly!==true||cloudJob.listenerUpdate?.version!==2||cloudJob.state!=='queued'||!/^[a-f0-9-]{36}$/.test(cloudJob.id))throw Error('Actual guarded listener job unconfirmed; inspect original request without replay');
  store.transaction(()=>{const current=store.get(job.id);if(current.state!=='listeners-claiming')throw Error('Native listener claim changed');current.listenerJobId=cloudJob.id;current.state='listeners-running';current.updatedAt=Date.now();current.revision++;store.save(current);});
  const env={...process.env,AGLIT_PIPELINE_RUNNER_CONFIG:configPath};for(const key of Object.keys(env))if(/^PIPELINE_|^AGLIT_PIPELINE_(?!RUNNER_CONFIG$)/.test(key))delete env[key];
  const fd=fs.openSync(path.join(store.root,job.id,'listeners.log'),'wx',0o600);let child;
  try{child=spawn(process.execPath,[path.join(root,'scripts/deploy/pipeline-runner.cjs'),'update-listeners',cloudJob.id],{cwd:root,env,stdio:['ignore',fd,fd]});}finally{fs.closeSync(fd);}
  const active={headers,child,pid:child.pid};live.set(job.id,active);
  child.once('spawn',()=>{try{store.transaction(()=>{const current=store.get(job.id);if(current.state!=='listeners-running'||current.listenerExecution)throw Error('Native listener dispatch changed');current.listenerExecution={pid:child.pid,birthDigest:birth(child.pid),startedAt:Date.now(),exitCode:null,closedAt:null};current.revision++;current.updatedAt=Date.now();store.save(current);});}catch{active.uncertain=true;}});
  child.once('error',()=>{active.uncertain=true;});
  child.once('close',async(code,signal)=>{
   let observed;try{const fresh=await authority(headers);if(fresh.actor.userId!==job.actor.userId)throw Error('Original operator changed');observed=fresh.snapshot.jobs.find(j=>j.id===cloudJob.id);verifyJob(store.get(job.id));}catch{active.uncertain=true;}
   try{store.transaction(()=>{const current=store.get(job.id);if(current.state!=='listeners-running')throw Error('Native listener result changed');
    const accepted=code===0&&!signal&&!active.uncertain&&observed?.state==='succeeded'&&observed.sha===job.source&&observed.listenerUpdate?.state==='verified'&&observed.listenerUpdate.deviceId===deviceId&&observed.listenerUpdate.physicalHost===physicalHost&&Number.isSafeInteger(observed.listenerUpdate.buildNewPid)&&Number.isSafeInteger(observed.listenerUpdate.newPid);
    current.state=accepted?'verified':'uncertain';current.reason=accepted?'Actual Worker publication and authenticated original build/command successor receipts verified. Guest app/tools/control acceptance remains separate.':'Original listener outcome uncertain; preserve its actual job, handoff, and processes without replay.';
    current.listenerExecution={...current.listenerExecution,exitCode:Number.isInteger(code)?code:null,signal:signal||null,closedAt:Date.now()};current.revision++;current.updatedAt=Date.now();store.save(current);
   });}catch{}finally{live.delete(job.id);}
  });
 }
 async function handle(req,body){
  const headers=headersFor(req),fresh=await authority(headers);
  if(req.method==='GET')return publicState(fresh);
  validate(body);
  if(['request','request-publication-continuation'].includes(body.action))return store.transaction(()=>{
   const continuation=body.action==='request-publication-continuation'?body.publicationContinuation:undefined;
   if(body.source!==installed.source)throw Error('Select the installed reviewed recovery source');
   const previous=store.list().find(j=>j.requestId===body.requestId);if(previous){if(previous.actor.userId!==fresh.actor.userId||previous.source!==body.source||previous.targetJobId!==body.targetJobId||previous.targetUpdatedAt!==body.expectedUpdatedAt||JSON.stringify(previous.publicationContinuation)!==JSON.stringify(continuation))throw Error('Native request identity belongs to different inputs');return store.publicJob(previous);}
   let ancestorIds=[];
   if(continuation){
    ancestorIds=require('./pipeline-native-recovery-continuation.cjs').verifyCheckpoint({checkpoint:continuation,config,configPath,root,store,source:installed.source,snapshot:fresh.snapshot,actor:fresh.actor,targetJobId:body.targetJobId}).ancestorIds;
    if(store.list().some(j=>j.publicationContinuation?.predecessorJobId===continuation.predecessorJobId))throw Error('Original native publication already has a continuation owner');
   }
   if(store.list().some(j=>!['verified','failed'].includes(j.state)&&!ancestorIds.includes(j.id)&&!require('./pipeline-native-recovery-continuation.cjs').resolvedPredecessor(store,j)&&!require('./pipeline-native-recovery-continuation.cjs').unownedPublishedListenerClaim(store,j,config,fresh,installed.source)&&!require('./pipeline-native-recovery-continuation.cjs').unownedFailedPublisher(store,j,config,fresh,installed.source)))throw Error('Original native repair owns recovery; inspect it without replay');
   const target=fresh.snapshot.jobs?.find(j=>j.id===body.targetJobId);
   const job={version:1,kind:'aglit-native-pipeline-repair',id:crypto.randomUUID(),requestId:body.requestId,...(continuation?{publicationContinuation:continuation}:{}),revision:0,actor:fresh.actor,...installed,sourceRoot:root,targetJobId:body.targetJobId,targetUpdatedAt:body.expectedUpdatedAt,targetDigest:hash(JSON.stringify(target??null)),deviceId,physicalHost,createdAt:Date.now(),updatedAt:Date.now(),state:'requested',reason:'Explicit Pipeline-native Worker recovery requested; prior publication stays quarantined.'};
   policy(fresh.snapshot,job);verifyJob(job);verifyPublicationContinuation(job,fresh);store.save(job,true);return store.publicJob(job);
  });
  const job=store.transaction(()=>{const current=store.get(body.jobId);if(current.actor.userId!==fresh.actor.userId||current.revision!==body.expectedRevision)throw Error('Original native repair account or revision changed');verifyJob(current);verifyPublicationContinuation(current,fresh);
   if(body.action==='update-listeners'){
    if(current.publicationContinuation)throw Error('Publication continuation cannot dispatch listener adoption');
    if(current.state!=='worker-published')throw Error('Actual Worker proof required before guarded listener request');policy(fresh.snapshot,current);
    current.state='listeners-claiming';current.updatedAt=Date.now();current.revision++;store.save(current);return current;
   }
   if(current.state!=='requested')throw Error('Native claim already attempted; inspect original outcome without replay');policy(fresh.snapshot,current);
   current.state='worker-running';current.lease=crypto.randomBytes(32).toString('hex');current.updatedAt=Date.now();current.revision++;store.save(current);return current;
  });
  // Persisted claim precedes spawn. Any uncertain interruption pins the original
  // attempt instead of reopening requested state or issuing another mutation.
  try{if(body.action==='update-listeners')await executeListeners(job,headers);else executeWorker(job,headers);}catch{throw Error('Native claim retained; original dispatch outcome requires inspection');}
  return store.publicJob(store.get(job.id));
 }
 return{handle,authorizeChild,source:installed.source};
}
module.exports={createNativeRecovery,validate};
