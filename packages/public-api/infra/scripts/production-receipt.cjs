'use strict';
// Ordinary package publication custody. An unfinished intent is held forever
// until its exact outcome is protectedly reconciled; this module never resumes it.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawn}=require('node:child_process');
const {DatabaseSync}=require('node:sqlite');
const files=require('../../../../scripts/deploy/package-receipt-files.cjs');
const {nativePackageManager}=require('../../../../scripts/deploy/native-package-manager.cjs');
const proof=require('./production-evidence.cjs');
const store=path.join(proof.root,'.deploy-state/public-api-production'),selector=path.join(store,'selected.json');
const identitySecret='AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY';
// Bundle identity is a committed var; sandbox selection is optional at runtime.
const apnsSecrets=['APNS_KEY','APNS_KEY_ID','APNS_TEAM_ID'];
function enrolled(worker,observed,requireAPNs){
  if(!Array.isArray(observed.secretBindings)||worker.variableNames.some(name=>observed.secretBindings.some(binding=>binding.name===name)))proof.fail();
  const has=name=>observed.secretBindings.some(binding=>binding.name===name&&binding.type==='secret_text');
  if(['wrangler.toml','wrangler-notification.toml'].includes(worker.config)&&!has(identitySecret)||worker.config==='wrangler.toml'&&(!has('GOOGLE_LOGIN_CLIENT_SECRET')||(requireAPNs||apnsSecrets.some(has))&&(!apnsSecrets.every(has)||worker.apnsBundleConfigured!==true)))throw Error('Required provider secret enrollment is incomplete; enroll or rotate credentials separately before code CD');
}
const json=bytes=>JSON.parse(bytes.toString('utf8'));
const write=(file,value)=>{const bytes=Buffer.from(JSON.stringify(value)+'\n');if(bytes.length>65536)proof.fail();files.exclusive(file,bytes);return files.read(file);};
const required=file=>{const held=files.read(file);if(!held)proof.fail();return held;};
function lease(readOnly=false){
  files.directory(store,true);const file=path.join(store,'publication-lock.sqlite');files.canonical(file);
  if(!readOnly){try{fs.closeSync(fs.openSync(file,'wx',0o600));}catch(error){if(error.code!=='EEXIST')throw error;}}
  const info=fs.lstatSync(file);if(!info.isFile()||info.isSymbolicLink()||info.nlink!==1||typeof process.getuid==='function'&&info.uid!==process.getuid()||process.platform!=='win32'&&(info.mode&0o077))proof.fail();
  const database=new DatabaseSync(file,{readOnly});
  try{
    database.exec('PRAGMA busy_timeout=3000');
    if(readOnly){database.exec('BEGIN');database.prepare('SELECT id FROM publication_lease WHERE id=1').get();}
    else{database.exec('PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS publication_lease (id INTEGER PRIMARY KEY CHECK(id=1)); BEGIN EXCLUSIVE');}
    return database;
  }catch(error){database.close();throw error;}
}
function selection(held){
  if(!held)return null;const value=json(held.bytes);proof.closed(value,['version','status','id','sourceCommit','receiptSha256']);
  if(value.version!==1||!['pending','completed','reconciled-partial','reconciled-rejected','reconciled-unchanged','reconciled-complete','reconciled-unhealthy'].includes(value.status)||!proof.uuid.test(value.id||'')||!proof.sha.test(value.sourceCommit||'')||
      (value.status==='pending'?value.receiptSha256!==null:!/^[a-f0-9]{64}$/.test(value.receiptSha256||'')))proof.fail();return value;
}
function output(file,worker,args){
  const type='deploy';
  const held=required(file),rows=held.bytes.toString('utf8').trim().split(/\r?\n/).map(line=>JSON.parse(line));
  const sessions=rows.filter(row=>row.type==='wrangler-session'),records=rows.filter(row=>row.type===type);
  if(sessions.length!==1||records.length!==1||rows.some(row=>!['wrangler-session',type].includes(row.type))||
      sessions[0].version!==1||sessions[0].wrangler_version!=='4.113.0'||!proof.equal(sessions[0].command_line_args,args))proof.fail();
  const record=records[0];
  if(record.version!==1||record.worker_name!==worker.name||!Number.isFinite(Date.parse(record.timestamp))||Date.parse(record.timestamp)>Date.now()||
      !proof.uuid.test(record.version_id||'')||record.worker_name_overridden!==false||record.wrangler_environment!==undefined)proof.fail();
  return {held,record};
}
function inactiveOutput(held,args,interruptedAfter){
  const rows=held.bytes.toString('utf8').trim().split(/\r?\n/).map(line=>JSON.parse(line));
  // A session-only output is provisional: only first-step reconciliation supplies
  // its original start time, then proves native closure and all four before IDs.
  if(rows.length===1&&rows[0].type==='wrangler-session'&&interruptedAfter!==undefined){
    const row=rows[0],observedAt=Date.parse(row.timestamp);
    proof.closed(row,['type','version','wrangler_version','command_line_args','log_file_path','timestamp']);
    if(!Number.isSafeInteger(interruptedAfter)||interruptedAfter<0||row.version!==1||row.wrangler_version!=='4.113.0'||
        !proof.equal(row.command_line_args,args)||typeof row.log_file_path!=='string'||!path.isAbsolute(row.log_file_path)||row.log_file_path.length>4096||
        !Number.isFinite(observedAt)||observedAt<interruptedAfter||observedAt>Date.now())proof.fail();
    return 'unchanged';
  }
  if(rows.length!==2||rows[0].type!=='wrangler-session'||rows[1].type!=='command-failed')return null;
  // This exact first asset-session failure still requires all four original
  // active Worker identities to remain unchanged in reconciliation.
  const assetSessionFailure=rows[1].code===10013&&rows[1].message==='A request to the Cloudflare API (/accounts/'+proof.accountId+'/workers/scripts/'+proof.bindings[0].name+'/assets-upload-session) failed.';
  const sourceCheckFailure=rows[1].code===undefined&&rows[1].message==='Running custom build `node ../../scripts/deploy/verify-public-api-release-source.cjs` failed. There are likely more logs from your build command above.';
  const outcome=rows[1].code===10021?'rejected':assetSessionFailure||sourceCheckFailure||rows[1].code===undefined&&rows[1].message==='fetch failed'?'unchanged':null;
  if(outcome===null)return null;
  proof.closed(rows[0],['type','version','wrangler_version','command_line_args','log_file_path','timestamp']);
  proof.closed(rows[1],outcome==='rejected'||assetSessionFailure?['type','version','code','message','timestamp']:['type','version','message','timestamp']);
  if(rows.some(row=>row.version!==1||!Number.isFinite(Date.parse(row.timestamp))||Date.parse(row.timestamp)>Date.now())||rows[0].wrangler_version!=='4.113.0'||!proof.equal(rows[0].command_line_args,args)||Date.parse(rows[1].timestamp)<Date.parse(rows[0].timestamp))proof.fail();
  return outcome;
}
function sourceCheckFailure(held,args,startedAt){
  const rows=held.bytes.toString('utf8').trim().split(/\r?\n/).map(line=>JSON.parse(line));
  return rows.length===2&&rows[1].message==='Running custom build `node ../../scripts/deploy/verify-public-api-release-source.cjs` failed. There are likely more logs from your build command above.'&&inactiveOutput(held,args,startedAt)==='unchanged';
}
const rejectedOutput=(held,args)=>inactiveOutput(held,args)==='rejected';
const reconciliationStatus=outcome=>outcome==='unhealthy'?'reconciled-unhealthy':outcome==='complete'?'reconciled-complete':outcome==='unchanged'?'reconciled-unchanged':outcome==='rejected'?'reconciled-rejected':'reconciled-partial';
const deploymentArgs=worker=>['deploy',worker.bundle.replace('packages/public-api/',''),'--no-bundle','--config',worker.deploymentConfig||worker.config];
async function run(args,credential,outputFile,logFile,sourceCommit){
  if(!proof.sha.test(sourceCommit)||process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT&&process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT!==sourceCommit)proof.fail();
  const manager=nativePackageManager('pnpm');
  for(const file of [outputFile,logFile]){const fd=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|(fs.constants.O_NOFOLLOW||0),0o600);fs.closeSync(fd);}
  const log=fs.openSync(logFile,fs.constants.O_WRONLY|(fs.constants.O_NOFOLLOW||0));
  try{
    await new Promise((resolve,reject)=>{
      const child=spawn(manager.executable,[...manager.args,'exec','wrangler',...args],{cwd:proof.packageRoot,shell:false,windowsHide:true,stdio:['ignore',log,log],
        // Pin the already admitted publication snapshot for Wrangler's nested source check.
        // The parent still requires current master before creating this intent.
        env:{...process.env,AGLIT_PACKAGE_CD_SOURCE_COMMIT:sourceCommit,CLOUDFLARE_API_TOKEN:credential,WRANGLER_OUTPUT_FILE_PATH:outputFile,WRANGLER_OUTPUT_FILE_DIRECTORY:undefined,WRANGLER_LOG:'log',WRANGLER_LOG_SANITIZE:'true',FORCE_COLOR:'0'}});
      let failure;child.once('error',error=>{failure=error;});child.once('close',(code,signal)=>!failure&&code===0&&signal===null?resolve():reject(Error('Original Wrangler command did not complete; preserve its intent')));
    });
  }finally{try{fs.fsyncSync(log);}finally{fs.closeSync(log);}files.syncDirectory(path.dirname(outputFile));}
}
function stepFiles(capsule,number){const stem='step-'+String(number).padStart(2,'0');return {intent:path.join(capsule,stem+'.intent.json'),result:path.join(capsule,stem+'.result.json'),output:path.join(capsule,stem+'.ndjson'),log:path.join(capsule,stem+'.log')};}
function validTime(start,end){if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>end||end>Date.now())proof.fail();}
function changedWithin(before,after,start,end){
  validTime(start,end);if(before.deploymentId===after.deploymentId||Date.parse(after.createdAt)<start-120000||Date.parse(after.createdAt)>end+120000||Date.parse(after.versionCreatedAt)<start-120000||Date.parse(after.versionCreatedAt)>end+120000)proof.fail();
}
// CLI recovery proves present quiescence under the same publication lease. It
// never invents a historical Pipeline attempt or claims an unrecorded PID birth.
function validateClosure(value,operationId,sourceCommit){
  if(!value||value.operationId!==operationId||value.sourceCommit!==sourceCommit||!Number.isSafeInteger(value.observedAt))proof.fail();
  if(value.kind==='aglit-public-api-cli-quiescence-v1'){
    proof.closed(value,['kind','operationId','sourceCommit','operatorSourceCommit','observerPid','observerBirth','observedAt']);
    if(!proof.sha.test(value.operatorSourceCommit||'')||!Number.isSafeInteger(value.observerPid)||value.observerPid<2||!/^([A-Za-z]{3} ){2}\s*\d{1,2} \d{2}:\d{2}:\d{2} \d{4}$/.test(value.observerBirth||''))proof.fail();
  }else{
    proof.closed(value,['kind','operationId','attemptId','sourceCommit','workerPid','workerBirth','finishedAt','observedAt']);
    if(value.kind!=='aglit-public-api-publisher-closure-v1'||!proof.uuid.test(value.attemptId||'')||!Number.isSafeInteger(value.workerPid)||value.workerPid<2||typeof value.workerBirth!=='string'||!value.workerBirth||!Number.isFinite(Date.parse(value.finishedAt))||Date.parse(value.finishedAt)>value.observedAt)proof.fail();
  }
}
function reconciledPublication(prior,expectedAfter){
  const capsule=path.join(store,prior.id),file=path.join(capsule,'reconciliation.json'),held=required(file),saved=json(held.bytes);
  proof.closed(saved,['kind','id','sourceCommit','intentSha256','previousSelectionSha256','reconciledAt','outcome','steps','after','nativeClosure',...(saved.outcome==='unhealthy'?['failedPublicEvidence']:[])]);
  if(held.sha256!==prior.receiptSha256||saved.kind!=='aglit-public-api-production-reconciliation-v1'||saved.id!==prior.id||saved.sourceCommit!==prior.sourceCommit||!['partial','rejected','unchanged','complete','unhealthy'].includes(saved.outcome)||prior.status!==reconciliationStatus(saved.outcome)||expectedAfter!==undefined&&!proof.equal(saved.after,expectedAfter)||!Array.isArray(saved.steps)||saved.steps.length<1||saved.steps.length>4||(['complete','unhealthy'].includes(saved.outcome)&&saved.steps.length!==4)||saved.steps.length===4&&saved.outcome==='partial'&&(saved.steps.slice(0,3).some(step=>step.resultSha256===null)||saved.steps[3].resultSha256!==null))proof.fail();
  // A closed reconciliation proves historical state, not permanent ownership of live versions.
  // Pending recovery still supplies expectedAfter to require exact fresh provider equality.
  const after=saved.after;
  if(!Array.isArray(after)||after.length!==proof.bindings.length||after.some((worker,index)=>worker?.name!==proof.bindings[index].name))proof.fail();
  const original=required(path.join(capsule,'intent.json')),pending=required(path.join(capsule,'pending-selection.json')),selected=selection(pending),intent=json(original.bytes);
  if(original.sha256!==saved.intentSha256||pending.sha256!==saved.previousSelectionSha256||selected.status!=='pending'||selected.id!==prior.id||selected.sourceCommit!==prior.sourceCommit||intent.id!==prior.id||intent.snapshot?.sourceCommit!==prior.sourceCommit)proof.fail();
  validTime(intent.startedAt,saved.reconciledAt);
  if(saved.outcome==='unhealthy')proof.publicFailure(saved.failedPublicEvidence,intent.snapshot,intent.startedAt,saved.reconciledAt);
  const inactive=['rejected','unchanged'].includes(saved.outcome);if(inactive&&(saved.steps.length!==1||!proof.equal(intent.before,after)))proof.fail();
  for(let index=0;index<saved.steps.length;index++){
    const step=saved.steps[index];proof.closed(step,['number','config','intentSha256','outputSha256','resultSha256','versionId']);
    if(step.number!==index+1||step.config!==proof.bindings[index].config||['complete','unhealthy'].includes(saved.outcome)&&step.resultSha256===null||[step.intentSha256,step.outputSha256,...(step.resultSha256===null?[]:[step.resultSha256])].some(value=>!/^[a-f0-9]{64}$/.test(value||'')))proof.fail();
    if(inactive){
      const paths=stepFiles(capsule,1),input=required(paths.intent),failed=required(paths.output);
      if(step.versionId!==null||step.resultSha256!==null||input.sha256!==step.intentSha256||failed.sha256!==step.outputSha256||inactiveOutput(failed,deploymentArgs(intent.snapshot.workers[0]),json(input.bytes).startedAt)!==saved.outcome)proof.fail();
    }else if(!proof.uuid.test(step.versionId||'')||step.versionId!==after[index].versionId)proof.fail();
  }
  validateClosure(saved.nativeClosure,prior.id,prior.sourceCommit);
  if(saved.nativeClosure.observedAt>saved.reconciledAt)proof.fail();
  files.unchanged(file,held);files.unchanged(path.join(capsule,'intent.json'),original);files.unchanged(path.join(capsule,'pending-selection.json'),pending);
}
async function withArtifactImport(action){
  if(typeof action!=='function')proof.fail();
  // The same native SQLite lease excludes all four-Worker publications.
  if(selection(files.read(selector))?.status==='pending')proof.fail();
  const stateRoot=path.dirname(store);if(!fs.existsSync(stateRoot))fs.mkdirSync(stateRoot,{mode:0o700});files.directory(stateRoot);
  await files.privateDirectory(store);const heldLease=lease();
  try{if(selection(files.read(selector))?.status==='pending')proof.fail();return await action();}finally{heldLease.close();}
}
async function beginPublication(options={}){
  let preflightPhase='publication-options',heldLease;
  try{
  proof.closed(options,Object.keys(options).includes('requireAPNs')?['requireAPNs']:[]);
  const {requireAPNs=false}=options;if(typeof requireAPNs!=='boolean')proof.fail();
  preflightPhase='publication-snapshot';const snapshot=proof.snapshot();
  preflightPhase='publication-credential';const credential=proof.token();
  preflightPhase='publication-lease';
  const stateRoot=path.dirname(store);if(!fs.existsSync(stateRoot))fs.mkdirSync(stateRoot,{mode:0o700});files.directory(stateRoot);
  await files.privateDirectory(store);heldLease=lease();
  preflightPhase='publication-selection';
  const previous=files.read(selector),prior=selection(previous);
  if(prior?.status==='pending')proof.fail();
  const deadline=AbortSignal.timeout(180000),before=[];
  for(const worker of snapshot.workers){preflightPhase='provider-active-'+worker.name;const observed=await proof.active(worker,credential,deadline);preflightPhase='provider-enrollment-'+worker.name;enrolled(worker,observed,requireAPNs);before.push(observed);}
  preflightPhase='publication-reconciliation';if(['reconciled-partial','reconciled-rejected','reconciled-unchanged','reconciled-complete','reconciled-unhealthy'].includes(prior?.status))reconciledPublication(prior);
  preflightPhase='publication-source-unchanged';proof.unchanged(snapshot);
  preflightPhase='publication-intent';
  const id=crypto.randomUUID(),capsule=path.join(store,id);files.exclusiveDirectory(capsule);
  const startedAt=Date.now(),intent=write(path.join(capsule,'intent.json'),{kind:'aglit-public-api-production-intent-v1',id,startedAt,snapshot,before,requireAPNs,previousSelectionSha256:previous?.sha256??null});
  const pending={version:1,status:'pending',id,sourceCommit:snapshot.sourceCommit,receiptSha256:null};
  files.replace(selector,Buffer.from(JSON.stringify(pending)+'\n'),previous,()=>proof.unchanged(snapshot));
  const selected=required(selector),steps=[],active=new Map(before.map(row=>[row.name,row]));
  let closed=false;
  const unchanged=()=>{if(closed||!heldLease.isOpen)proof.fail();files.unchanged(selector,selected);files.unchanged(path.join(capsule,'intent.json'),intent);proof.unchanged(snapshot);};
  async function command(config){
    unchanged();const worker=snapshot.workers.find(binding=>binding.config===config),number=steps.length+1;
    if(!worker||number>4||snapshot.workers[number-1]!==worker)proof.fail();
    const previous=active.get(worker.name);let deadline=AbortSignal.timeout(180000);
    if(!proof.equal(previous,await proof.active(worker,credential,deadline)))proof.fail();enrolled(worker,previous,requireAPNs);
    const paths=stepFiles(capsule,number),start=Date.now();
    const admitted=write(paths.intent,{kind:'aglit-public-api-production-step-v1',id,number,config,sourceCommit:snapshot.sourceCommit,startedAt:start,before:previous});
    console.log('[public-api-publication] Deploying '+worker.name+' with existing provider secrets');
    await run(deploymentArgs(worker),credential,paths.output,paths.log,snapshot.sourceCommit);
    deadline=AbortSignal.timeout(180000);
    const command=output(paths.output,worker,deploymentArgs(worker)),versionId=command.record.version_id;
    const observed=await proof.inspect(worker,null,credential,deadline),end=Date.now();
    if(observed.versionId!==versionId||!proof.equal(previous.secretBindings,observed.secretBindings))proof.fail();enrolled(worker,observed,requireAPNs);changedWithin(previous,observed,start,end);
    unchanged();const result=write(paths.result,{kind:'aglit-public-api-production-result-v1',id,number,intentSha256:admitted.sha256,finishedAt:end,versionId,after:observed,outputSha256:command.held.sha256});
    active.set(worker.name,observed);steps.push({number,config,intentSha256:admitted.sha256,resultSha256:result.sha256});
  }
  return {
    close(){if(heldLease.isOpen)heldLease.close();},
    deploy:config=>command(config),
    async complete(){
      unchanged();if(steps.length!==4)proof.fail();const deadline=AbortSignal.timeout(180000),after=[];
      for(const worker of snapshot.workers)after.push(await proof.inspect(worker,active.get(worker.name),credential,deadline));
      await proof.verifyUi(snapshot,deadline);
      for(const worker of snapshot.workers)if(!proof.equal(active.get(worker.name),await proof.active(worker,credential,deadline)))proof.fail();
      unchanged();const receipt=write(path.join(capsule,'publication.json'),{kind:'aglit-public-api-production-publication-v1',id,sourceCommit:snapshot.sourceCommit,startedAt,completedAt:Date.now(),snapshot,intentSha256:intent.sha256,steps,after});
      files.replace(selector,Buffer.from(JSON.stringify({version:1,status:'completed',id,sourceCommit:snapshot.sourceCommit,receiptSha256:receipt.sha256})+'\n'),selected,()=>{unchanged();files.unchanged(path.join(capsule,'publication.json'),receipt);});closed=true;
      console.log('[public-api-publication] Retained exact four-Worker publication receipt at '+snapshot.sourceCommit);
    },
  };
  }catch(error){if(error&&typeof error==='object')error.publicationPhase=preflightPhase;heldLease?.close();throw error;}
}
// Reconcile local custody only. Never upload, resume a step, roll back, discard
// receipts, or describe a partial four-Worker activation as a completed release.
async function reconcilePendingPublication({operationId,intentSha256,apply=false,assertNativeClosure,assertOriginalOwner}){
  if(!proof.uuid.test(operationId||'')||!/^[a-f0-9]{64}$/.test(intentSha256||'')||typeof apply!=='boolean'||typeof assertNativeClosure!=='function')proof.fail();
  const heldLease=lease(!apply);
  try{
    const selected=required(selector),current=selection(selected);
    if(current.status!=='pending'||current.id!==operationId)proof.fail();
    const capsule=path.join(store,current.id);files.directory(capsule,true);
    const allowed=new Set(['intent.json','pending-selection.json','reconciliation.json',...Array.from({length:4},(_,i)=>Object.values(stepFiles(capsule,i+1)).map(file=>path.basename(file))).flat()]);
    const names=fs.readdirSync(capsule);if(names.length>19||names.some(name=>!allowed.has(name)))proof.fail();
    const held=new Map(),read=file=>{const item=files.read(file);held.set(file,item);return item;};
    const original=read(path.join(capsule,'intent.json'));if(!original||original.sha256!==intentSha256)proof.fail();
    const pendingFile=path.join(capsule,'pending-selection.json'),receiptFile=path.join(capsule,'reconciliation.json');
    const captured=read(pendingFile),orphan=read(receiptFile);
    if(captured&&!captured.bytes.equals(selected.bytes)||orphan&&!captured)proof.fail();
    const intent=json(original.bytes);proof.closed(intent,['kind','id','startedAt','snapshot','before','requireAPNs','previousSelectionSha256']);
    if(intent.kind!=='aglit-public-api-production-intent-v1'||intent.id!==current.id||intent.snapshot.sourceCommit!==current.sourceCommit||intent.snapshot.directory!==proof.root||!Array.isArray(intent.before)||intent.before.length!==4||typeof intent.requireAPNs!=='boolean'||!Array.isArray(intent.snapshot.workers)||intent.snapshot.workers.length!==4)proof.fail();
    // Legacy receipts may predate stable machine identity. A hostname mismatch
    // needs an explicit trusted local observer of the original native occurrence;
    // never infer continuity from a matching username or rewrite the old intent.
    if(!proof.ownerMatches(intent.snapshot.owner)){
      if(typeof assertOriginalOwner!=='function'||!proof.equal(assertOriginalOwner({operationId,sourceCommit:current.sourceCommit,owner:intent.snapshot.owner,currentOwner:proof.owner(),startedAt:intent.startedAt}),intent.snapshot.owner))proof.fail();
    }
    validTime(intent.startedAt,Date.now());
    const native=()=>{
      const value=assertNativeClosure();
      validateClosure(value,current.id,current.sourceCommit);
      if(Math.abs(Date.now()-value.observedAt)>10000||(value.kind==='aglit-public-api-publisher-closure-v1'?Date.parse(value.finishedAt):value.observedAt)<intent.startedAt)proof.fail();
      return value;
    };
    native();
    const credential=proof.token(),deadline=AbortSignal.timeout(180000),after=[],steps=[];
    let unstarted=false,inactiveOutcome=null;
    for(let index=0;index<4;index++){
      const worker=intent.snapshot.workers[index],binding=proof.bindings[index],before=intent.before[index],paths=stepFiles(capsule,index+1);
      if(['name','config','bundle'].some(key=>worker[key]!==binding[key])||before?.name!==worker.name)proof.fail();
      const input=read(paths.intent),result=read(paths.result),outputFile=read(paths.output),log=read(paths.log);
      if(!input){
        if(result||outputFile||log)proof.fail();unstarted=true;
        const observed=await proof.active(worker,credential,deadline);if(!proof.equal(observed,before))proof.fail();
        enrolled(worker,observed,intent.requireAPNs);after.push(observed);continue;
      }
      if(unstarted||!outputFile||!log)proof.fail();
      const value=json(input.bytes);proof.closed(value,['kind','id','number','config','sourceCommit','startedAt','before']);
      if(value.kind!=='aglit-public-api-production-step-v1'||value.id!==current.id||value.number!==index+1||value.config!==worker.config||value.sourceCommit!==current.sourceCommit||!proof.equal(value.before,before))proof.fail();
      validTime(intent.startedAt,value.startedAt);
      // A closed first upload may have been rejected or lost transport without
      // changing an active Worker. Require exact native output and all four original
      // provider identities; a missing receipt or a dead PID alone is insufficient.
      if(!result&&(index===0||sourceCheckFailure(outputFile,deploymentArgs(worker),value.startedAt))&&
          (inactiveOutcome=inactiveOutput(outputFile,deploymentArgs(worker),value.startedAt))){
        const observed=await proof.active(worker,credential,deadline);if(!proof.equal(observed,before))proof.fail();
        enrolled(worker,observed,intent.requireAPNs);after.push(observed);unstarted=true;
        if(index===0)steps.push({number:1,config:worker.config,intentSha256:input.sha256,outputSha256:outputFile.sha256,resultSha256:null,versionId:null});
        // Earlier successful activations remain a partial publication. The
        // source preflight failure did not activate this Worker, and all later
        // Workers must still match their original identities in the loop below.
        else inactiveOutcome=null;
        continue;
      }
      const command=output(paths.output,worker,deploymentArgs(worker));
      const observed=await proof.inspect(worker,null,credential,deadline);
      if(observed.versionId!==command.record.version_id||!proof.equal(before.secretBindings,observed.secretBindings))proof.fail();
      enrolled(worker,observed,intent.requireAPNs);changedWithin(before,observed,value.startedAt,Date.parse(command.record.timestamp));
      if(result){
        const saved=json(result.bytes);proof.closed(saved,['kind','id','number','intentSha256','finishedAt','versionId','after','outputSha256']);
        if(saved.kind!=='aglit-public-api-production-result-v1'||saved.id!==current.id||saved.number!==index+1||saved.intentSha256!==input.sha256||saved.outputSha256!==outputFile.sha256||saved.versionId!==observed.versionId||!proof.equal(saved.after,observed))proof.fail();
        validTime(value.startedAt,saved.finishedAt);
      }
      after.push(observed);steps.push({number:index+1,config:worker.config,intentSha256:input.sha256,outputSha256:outputFile.sha256,resultSha256:result?.sha256??null,versionId:observed.versionId});
    }
    // Preserve verified activation facts; reconciliation never passes a failed Pipeline command.
    if(steps.length<1||steps.length>4)proof.fail();
    let failedPublicEvidence;
    if(steps.length===4){
      if(steps.slice(0,3).some(step=>step.resultSha256===null))proof.fail();
      // Recovery uses the immutable original intent after a reusable build cache advances.
      // Live Worker versions and served UI must still match that exact publication.
      try{await proof.publicChecks(intent.snapshot,deadline);}catch(error){if(steps[3].resultSha256===null)throw error;failedPublicEvidence=proof.recoverPublicFailure(error,intent.snapshot,intent.startedAt);}
    }
    for(let index=0;index<4;index++)if(!proof.equal(after[index],await proof.active(intent.snapshot.workers[index],credential,deadline)))proof.fail();
    const unchanged=()=>{files.unchanged(selector,selected);for(const [file,item]of held)files.unchanged(file,item);if(!proof.equal(names.sort(),fs.readdirSync(capsule).sort()))proof.fail();};
    unchanged();const closure=native(),outcome=steps.length===4?(failedPublicEvidence?'unhealthy':steps[3].resultSha256===null?'partial':'complete'):inactiveOutcome??'partial',status=reconciliationStatus(outcome),summary={operationId:current.id,sourceCommit:current.sourceCommit,outcome,completedSteps:inactiveOutcome||failedPublicEvidence?0:steps.filter(step=>step.resultSha256!==null).length,...(steps.length===4?{uploadedSteps:4,...(failedPublicEvidence?{failedPublicEvidence}:{})}:{}),totalSteps:4,transition:orphan?'receipt-prepared':captured?'selection-captured':'not-prepared'};
    if(orphan){
      reconciledPublication({...current,status,receiptSha256:orphan.sha256},after);
      const saved=json(orphan.bytes),{observedAt:oldTime,...oldClosure}=saved.nativeClosure,{observedAt:newTime,...freshClosure}=closure;
      const sameClosure=closure.kind==='aglit-public-api-cli-quiescence-v1'
        ? oldClosure.kind===freshClosure.kind&&oldClosure.operationId===freshClosure.operationId&&oldClosure.sourceCommit===freshClosure.sourceCommit&&oldClosure.operatorSourceCommit===freshClosure.operatorSourceCommit
        : proof.equal(oldClosure,freshClosure);
      if(saved.outcome==='unhealthy'){
        const {observedAt:oldObserved,...oldFailure}=saved.failedPublicEvidence,{observedAt:newObserved,...newFailure}=failedPublicEvidence??{};
        if(!proof.equal(oldFailure,newFailure))proof.fail();
      }
      if(saved.intentSha256!==intentSha256||saved.previousSelectionSha256!==selected.sha256||!proof.equal(saved.steps,steps)||saved.outcome!==outcome||!sameClosure)proof.fail();
    }
    if(!apply)return {...summary,applied:false};
    // A stopped local transition can finish only after the same full fresh
    // provider/native proof. Existing receipt bytes are never overwritten.
    if(!captured)files.exclusive(pendingFile,selected.bytes);const pending=required(pendingFile);
    const receipt=orphan??write(receiptFile,{kind:'aglit-public-api-production-reconciliation-v1',id:current.id,sourceCommit:current.sourceCommit,intentSha256,previousSelectionSha256:selected.sha256,reconciledAt:Date.now(),outcome,steps,after,nativeClosure:closure,...(failedPublicEvidence?{failedPublicEvidence}:{} )});
    held.delete(pendingFile);held.delete(receiptFile);
    files.replace(selector,Buffer.from(JSON.stringify({version:1,status,id:current.id,sourceCommit:current.sourceCommit,receiptSha256:receipt.sha256})+'\n'),selected,()=>{
      files.unchanged(path.join(capsule,'intent.json'),original);for(const [file,item]of held)files.unchanged(file,item);files.unchanged(pendingFile,pending);files.unchanged(receiptFile,receipt);
      if(!proof.equal([...new Set([...names,'pending-selection.json','reconciliation.json'])].sort(),fs.readdirSync(capsule).sort()))proof.fail();native();
    });
    return {...summary,applied:true,reconciliationSha256:receipt.sha256};
  }finally{heldLease.close();}
}
async function verifyProduction(){
  // This entrypoint creates no directories/files, starts no Wrangler/build and
  // never completes an unfinished publication or advances its selector.
  const heldLease=lease(true);
  try{
  const selected=required(selector),current=selection(selected);
  if(current.status!=='completed')proof.fail();const capsule=path.join(store,current.id);files.directory(capsule,true);
  const receipt=required(path.join(capsule,'publication.json'));if(receipt.sha256!==current.receiptSha256)proof.fail();const value=json(receipt.bytes);
  proof.closed(value,['kind','id','sourceCommit','startedAt','completedAt','snapshot','intentSha256','steps','after']);
  if(value.kind!=='aglit-public-api-production-publication-v1'||value.id!==current.id||value.sourceCommit!==current.sourceCommit||value.snapshot.sourceCommit!==current.sourceCommit||!Array.isArray(value.steps)||value.steps.length!==4||!Array.isArray(value.after)||value.after.length!==4)proof.fail();validTime(value.startedAt,value.completedAt);proof.unchanged(value.snapshot);
  const original=required(path.join(capsule,'intent.json')),intent=json(original.bytes);
  proof.closed(intent,['kind','id','startedAt','snapshot','before','requireAPNs','previousSelectionSha256']);
  if(original.sha256!==value.intentSha256||intent.kind!=='aglit-public-api-production-intent-v1'||intent.id!==value.id||intent.startedAt!==value.startedAt||!proof.equal(intent.snapshot,value.snapshot)||!Array.isArray(intent.before)||intent.before.length!==4||typeof intent.requireAPNs!=='boolean')proof.fail();
  const credential=proof.token(),deadline=AbortSignal.timeout(180000),active=new Map(intent.before.map(row=>[row.name,row]));
  for(let index=0;index<value.steps.length;index++){
    const step=value.steps[index],number=index+1;proof.closed(step,['number','config','intentSha256','resultSha256']);
    const worker=value.snapshot.workers[index],paths=stepFiles(capsule,number);
    if(step.number!==number||step.config!==worker.config)proof.fail();
    const admitted=required(paths.intent),input=json(admitted.bytes),result=required(paths.result),saved=json(result.bytes);
    proof.closed(input,['kind','id','number','config','sourceCommit','startedAt','before']);proof.closed(saved,['kind','id','number','intentSha256','finishedAt','versionId','after','outputSha256']);
    if(admitted.sha256!==step.intentSha256||result.sha256!==step.resultSha256||input.kind!=='aglit-public-api-production-step-v1'||input.id!==value.id||input.number!==number||input.config!==step.config||input.sourceCommit!==value.sourceCommit||!proof.equal(input.before,active.get(worker.name))||saved.kind!=='aglit-public-api-production-result-v1'||saved.id!==value.id||saved.number!==number||saved.intentSha256!==admitted.sha256||!proof.uuid.test(saved.versionId||'')||saved.after.versionId!==saved.versionId||!proof.equal(input.before.secretBindings,saved.after.secretBindings))proof.fail();
    enrolled(worker,input.before,intent.requireAPNs);enrolled(worker,saved.after,intent.requireAPNs);
    if(input.startedAt<value.startedAt||saved.finishedAt>value.completedAt)proof.fail();changedWithin(input.before,saved.after,input.startedAt,saved.finishedAt);
    const command=output(paths.output,worker,deploymentArgs(worker));
    if(command.held.sha256!==saved.outputSha256||command.record.version_id!==saved.versionId)proof.fail();
    active.set(worker.name,saved.after);
  }
  for(const worker of value.snapshot.workers){const expected=active.get(worker.name);if(!proof.equal(value.after.find(row=>row.name===worker.name),expected))proof.fail();await proof.inspect(worker,expected,credential,deadline);}
  await proof.publicChecks(value.snapshot,deadline);
  for(const worker of value.snapshot.workers)if(!proof.equal(active.get(worker.name),await proof.active(worker,credential,deadline)))proof.fail();
  proof.unchanged(value.snapshot);files.unchanged(selector,selected);files.unchanged(path.join(capsule,'publication.json'),receipt);files.unchanged(path.join(capsule,'intent.json'),original);
  console.log('[public-api-verification] Exact four-Worker publication, UI content and unauthenticated boundaries verified at '+value.sourceCommit);
  }finally{heldLease.close();}
}
module.exports={withArtifactImport,beginPublication,verifyProduction,reconcilePendingPublication,rejectedOutput,inactiveOutput};
