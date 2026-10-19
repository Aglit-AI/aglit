'use strict';
// Standard-user half of the original native owner operation. Never changes tasks,
// acknowledges a successor, reconstructs a verified wrapper or prints a lease.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const [mode,jobId,source,planSha]=process.argv.slice(2),state='C:\\Users\\shiki\\.aglit-ai\\pipeline',configurationPath=path.join(state,'config.json');
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
if(process.platform!=='win32'||process.arch!=='x64'||mode!=='--execute'||!uuid.test(jobId||'')||!/^[a-f0-9]{40}$/.test(source||'')||!/^[a-f0-9]{64}$/.test(planSha||'')||process.argv.length!==6)throw Error('Exact reviewed original Windows operation required');
const ownRoot=path.resolve(__dirname,'../..');
const operation=path.join(state,'windows-listener-operations',jobId),planFile=path.join(operation,'original-custody-plan.json');
const planBytes=fs.readFileSync(planFile);if(hash(planBytes)!==planSha)throw Error('Reviewed original plan changed');
const plan=JSON.parse(planBytes),sourceRoot=plan.sourceRoot;
if(sourceRoot!==ownRoot||plan.jobId!==jobId||plan.source!==source||plan.configPath!==configurationPath||!sourceRoot.startsWith(path.join(state,'windows-listener-sources')+'\\')||Date.now()-plan.createdAt>1800000||plan.createdAt>Date.now()+5000||plan.listeners?.map(x=>x.kind).join(',')!=='build,commands')throw Error('Original Windows plan unavailable');
const mod=require(path.join(sourceRoot,'scripts/deploy/pipeline-windows-listener-handoff.cjs'));
const custody=require(path.join(sourceRoot,'scripts/deploy/pipeline-windows-runtime-publisher.cjs'));
const privateFiles=require(path.join(sourceRoot,'scripts/deploy/pipeline-windows-private.cjs'));
let phase='preflight',kind=null,lastConfirmed=0,lease=null,heartbeat,deadline,rows=[],heartbeatPending=false,statusPending=false,lost=false,markerChain=Promise.resolve();
process.env.AGLIT_PIPELINE_RUNNER_CONFIG=configurationPath;
const checkpoint=()=>({version:1,jobId,source,planSha256:planSha,driverPid:process.pid,phase,kind,lastConfirmedLeaseAt:lastConfirmed,observedAt:Date.now()});
async function admit(file,max=65536){const r=custody.readHeld(file,max);try{await custody.admitWindowsFiles([r]);return Buffer.from(r.bytes);}finally{r.bytes.fill(0);fs.closeSync(r.fd);}}
async function persist(file,value,{exclusive=false,expected=null,allowIdentical=false}={}){
 if(expected!==null){const current=await admit(file);if(!current.equals(expected))throw Error('Original private stage changed');current.fill(0);}
 if(exclusive&&fs.existsSync(file)){if(allowIdentical){const existing=await admit(file);if(existing.equals(Buffer.from(JSON.stringify(value)+'\n'))){existing.fill(0);return;}existing.fill(0);}throw Error('Existing original stage retained');}
 const temp=file+'.'+process.pid+'.'+crypto.randomBytes(6).toString('hex')+'.tmp';let fd;
 try{fd=fs.openSync(temp,'wx',0o600);fs.writeFileSync(fd,JSON.stringify(value)+'\n');fs.fsyncSync(fd);}finally{if(fd!==undefined)fs.closeSync(fd);}
 const check=await admit(temp);if(hash(check)!==hash(JSON.stringify(value)+'\n'))throw Error('Private original stage write differs');check.fill(0);
 if(exclusive&&fs.existsSync(file))throw Error('Original stage appeared');fs.renameSync(temp,file);
}
function marker(){const next=markerChain.then(async()=>{const value=checkpoint();await persist(path.join(operation,'native-owner-status.json'),value);console.log(JSON.stringify({phase:value.phase,kind:value.kind,jobId,source}));});markerChain=next.catch(()=>{});return next;}
async function api(body){
 if(lost)throw Error('Original lease lost; retain native outcome');for(const row of rows)row.assert();
 const config=JSON.parse(rows[0].bytes),token=rows[1].bytes.toString('utf8').trim(),ingress=rows[2].bytes.toString('utf8').trim();
 if(config.stateDirectory!==state||hash(rows[0].bytes)!==plan.configurationDigest||!/^[\x21-\x7e]{16,8192}$/.test(token)||!/^[\x21-\x7e]{16,8192}$/.test(ingress))throw Error('Original role/configuration custody changed');
 let response;try{response=await fetch('https://pipeline.aglit.ai/api/pipeline/runner',{method:'POST',headers:{Authorization:'Bearer '+token,'x-aglit-pipeline-ingress':ingress,'Content-Type':'application/json'},body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(20000)});}catch{throw Error('Original API outcome uncertain; inspect, never replay');}
 if(!response.ok)throw Error('Original API denied or uncertain (HTTP '+response.status+')');const reader=response.body.getReader(),chunks=[];let size=0;try{while(true){const value=await reader.read();if(value.done)break;size+=value.value.length;if(size>262144)throw Error('Original API response exceeded bound');chunks.push(value.value);}}finally{await reader.cancel().catch(()=>{});}for(const row of rows)row.assert();return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
async function authorize(){const result=await api({action:'authorize',jobId,lease});if(result.authorized!==false||result.listenerUpdateOnly!==true||result.listenerPreparationAuthorized!==true||result.sourceSha!==source)throw Error('Exact original listener preparation lease unconfirmed');lastConfirmed=Date.now();}
function guard(){if(lost||Date.now()-lastConfirmed>60000)throw Error('Original listener lease no longer fresh');}
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function waitForActualSuccessor(wrapper,file,entry){
 const end=Date.now()+600000;
 while(Date.now()<end){guard();const result=await mod.windowsListenerHandoffStatus(Buffer.from(JSON.stringify(wrapper))),u=result.listenerUpdate;
  const ready=kind==='build'?'build-ready':'verified';
  if(u?.state===ready){
   let bytes;try{bytes=await admit(file);}catch(error){if(error.code==='ENOENT'){await delay(2000);continue;}throw error;}
   const actual=mod.parseHandoff(bytes);
   if(actual.phase!=='verified'){await delay(2000);continue;}
   if(actual.planDigest!==wrapper.planDigest||actual.ticket!==wrapper.ticket||JSON.stringify(actual.plan)!==JSON.stringify(wrapper.plan))throw Error('Actual successor wrapper identity changed');
   const pid=kind==='build'?u.buildNewPid:u.newPid,birthDigest=kind==='build'?u.buildBirthDigest:u.newBirthDigest;
   if(!Number.isInteger(pid)||pid<2||pid===entry.oldPid||!/^[a-f0-9]{64}$/.test(birthDigest||''))throw Error('Actual successor backend occurrence unavailable');
   // Only the canonical successor writes phase=verified, after its second native
   // occurrence check and module-local acknowledgement. The owner never does so.
   const receipt={jobId,source,kind,pid,birthDigest,taskXmlSha256:entry.nextTaskXmlSha256,planDigest:actual.planDigest,serverUpdatedAt:u.updatedAt};
   await persist(path.join(operation,kind+'-verified.json'),receipt,{exclusive:true});return receipt;
  }
  if(u?.state!==(kind==='build'?'handoff-build':'handoff'))throw Error('Original successor stage differs; inspect retained outcome');
  await delay(3000);
 }
 throw Error('Actual successor readiness timed out; retain attempt and inspect');
}
(async()=>{
 const admitted=await admit(planFile);if(!admitted.equals(planBytes))throw Error('Original plan custody changed');admitted.fill(0);
 const profile=await mod.captureWindowsListenerProfile({configurationPath});for(const key of ['configurationDigest','publisherKeyId','physicalHardwareId','runtimeSid'])if(profile[key]!==plan.profile[key])throw Error('Original native publisher/profile changed');
 const cfg=custody.readHeld(configurationPath,65536);rows.push(cfg);const config=JSON.parse(cfg.bytes);rows.push(custody.readHeld(config.buildCredentialPath,32768),custody.readHeld(config.ingressCredentialPath,32768));await custody.admitWindowsFiles(rows,{configurationPath});
 if(hash(cfg.bytes)!==plan.configurationDigest)throw Error('Frozen original configuration changed');
 const handoffDirectory=path.join(state,'windows-listener-handoffs');await privateFiles.ensurePrivateDirectory(handoffDirectory);
 for(const entry of plan.listeners){
  if(fs.existsSync(path.join(handoffDirectory,jobId+'-'+entry.kind+'.json')))throw Error('Existing private handoff retained');
  await persist(path.join(operation,'original-'+entry.kind+'-task.json'),{xml:entry.oldXml,xmlSha256:entry.taskXmlSha256,dacl:entry.securityDescriptor,daclSha256:hash(entry.securityDescriptor)},{exclusive:true,allowIdentical:true});
 }
 await persist(path.join(operation,'bootstrap-original-task.json'),{bootstrapXml:plan.listeners[0].oldXml,originalXml:plan.listeners[0].oldXml,enginePid:plan.listeners[0].enginePid,actualPredecessor:{pid:plan.listeners[0].oldPid,birthDigest:plan.listeners[0].oldBirthDigest,taskXmlSha256:plan.listeners[0].taskXmlSha256}},{exclusive:true,allowIdentical:true});
 phase='claiming';const response=await api({action:'claim-build',jobId,platform:'win',listenerCapability:'guarded-windows-listeners-v1',listenerSource:source});
 const job=response.job;if(!job){console.log(JSON.stringify({claimed:false,jobId,source,reason:'normal admission waiting'}));return;}
 if(job.id!==jobId||job.sha!==source||job.action!=='resource-release'||job.listenerUpdateOnly!==true||job.listenerPlatform!=='win'||job.listenerUpdate?.version!==3||typeof job.lease!=='string'||!uuid.test(job.lease))throw Error('Exact original Windows claim differs');
 if(plan.detachedOriginal){const parentBytes=await admit(path.join(state,'windows-listener-operations',plan.detachedOriginal.parentJobId,'original-custody-plan.json'));try{mod.assertDetachedContinuation(job.listenerContinuation,{...plan.profile,oldPid:plan.listeners[0].oldPid,oldBirthDigest:plan.listeners[0].oldBirthDigest,detachedOriginal:plan.detachedOriginal},JSON.parse(parentBytes));}finally{parentBytes.fill(0);}}else if(job.listenerContinuation)throw Error('Explicit continuation plan required');
 lease=job.lease;lastConfirmed=Date.now();// Native private-file admission must not block lease renewals. Serialize status
 // writes separately and keep only one periodic write queued.
 heartbeat=setInterval(async()=>{if(heartbeatPending)return;heartbeatPending=true;try{await authorize();if(!statusPending){statusPending=true;void marker().catch(()=>{lost=true;}).finally(()=>{statusPending=false;});}}catch{lost=true;}finally{heartbeatPending=false;}},15000);deadline=setInterval(()=>{if(Date.now()-lastConfirmed>60000)lost=true;},5000);
 const authorization=path.join(operation,'release-authorization.json');await persist(authorization,{jobId,lease,configPath:configurationPath},{exclusive:true});process.env.AGLIT_PIPELINE_RELEASE_AUTHORIZATION=authorization;process.env.AGLIT_PIPELINE_RESOURCE_JOB_ID=jobId;
 const receipts={};
 for(const entry of plan.listeners){
  kind=entry.kind;phase='preparing-'+kind;await marker();guard();
  // Planned command XML becomes stage evidence only after the real build ACK.
  await persist(path.join(operation,entry.kind+'-next-task.json'),{xml:entry.nextXml,sha256:entry.nextTaskXmlSha256},{exclusive:true,allowIdentical:true});
  const prepared=await mod.prepareWindowsListenerHandoff({configurationPath,listenerKind:kind,jobId,source,sourceRoot,nextTaskXmlSha256:entry.nextTaskXmlSha256,oldPid:entry.oldPid,oldBirthDigest:entry.oldBirthDigest,oldScript:plan.oldScript,taskXmlSha256:entry.taskXmlSha256,nodeExecutable:plan.nodeExecutable,nodeSha256:plan.nodeSha256,initialCommandListener:false,...(kind==='build'&&plan.detachedOriginal?{detachedOriginal:plan.detachedOriginal}:{})});
  await persist(prepared.file,prepared.handoff,{exclusive:true});phase='prepared-'+kind;await marker();guard();
  const before=await admit(prepared.file),attempted=await mod.attemptWindowsListenerHandoff(before);guard();await persist(prepared.file,attempted,{expected:before});before.fill(0);
  phase='awaiting-'+kind+'-task-replacement';await marker();
  receipts[kind]=await waitForActualSuccessor(attempted,prepared.file,entry);phase='verified-'+kind;await marker();
 }
 kind=null;guard();const receipt={version:1,jobId,sha:source,resourceId:'public-worker',operation:'listener-update',createdAt:Date.now(),evidence:'Original Windows build and scoped Eglit command listeners loaded reviewed source '+source+'; each canonical successor persisted its real v3 task/PID/birth and protected-publisher acknowledgement; no Worker publication performed',artifacts:[],listenerReceipt:receipts};
 await persist(path.join(operation,'resource-receipt.json'),receipt,{exclusive:true});const receiptBytes=await admit(path.join(operation,'resource-receipt.json'));
 phase='completing';await marker();guard();await api({action:'complete',jobId,lease,success:true,resourceReceipt:{jobId,sha:source,resourceId:'public-worker',receiptDigest:hash(receiptBytes),verifiedAt:Date.now(),evidence:receipt.evidence}});receiptBytes.fill(0);phase='completed';await marker();
})().catch(async error=>{phase='inspection-required';try{await persist(path.join(operation,'driver-failure.json'),{...checkpoint(),error:error.message},{exclusive:true});}catch{}console.error(error.message);process.exitCode=1;}).finally(async()=>{clearInterval(heartbeat);clearInterval(deadline);while(heartbeatPending)await delay(20);await markerChain;for(const row of rows){row.bytes.fill(0);fs.closeSync(row.fd);}lease=null;});
