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
  if(['wrangler.toml','wrangler-notification.toml'].includes(worker.config)&&!has(identitySecret)||worker.config==='wrangler.toml'&&(requireAPNs||apnsSecrets.some(has))&&(!apnsSecrets.every(has)||worker.apnsBundleConfigured!==true))throw Error('Required provider secret enrollment is incomplete; enroll or rotate credentials separately before code CD');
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
  if(value.version!==1||!['pending','completed'].includes(value.status)||!proof.uuid.test(value.id||'')||!proof.sha.test(value.sourceCommit||'')||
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
const deploymentArgs=worker=>['deploy',worker.bundle.replace('packages/public-api/',''),'--no-bundle','--config',worker.config];
async function run(args,credential,outputFile,logFile){
  const manager=nativePackageManager('pnpm');
  for(const file of [outputFile,logFile]){const fd=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|(fs.constants.O_NOFOLLOW||0),0o600);fs.closeSync(fd);}
  const log=fs.openSync(logFile,fs.constants.O_WRONLY|(fs.constants.O_NOFOLLOW||0));
  try{
    await new Promise((resolve,reject)=>{
      const child=spawn(manager.executable,[...manager.args,'exec','wrangler',...args],{cwd:proof.packageRoot,shell:false,windowsHide:true,stdio:['ignore',log,log],
        env:{...process.env,CLOUDFLARE_API_TOKEN:credential,WRANGLER_OUTPUT_FILE_PATH:outputFile,WRANGLER_OUTPUT_FILE_DIRECTORY:undefined,WRANGLER_LOG:'log',WRANGLER_LOG_SANITIZE:'true',FORCE_COLOR:'0'}});
      let failure;child.once('error',error=>{failure=error;});child.once('close',(code,signal)=>!failure&&code===0&&signal===null?resolve():reject(Error('Original Wrangler command did not complete; preserve its intent')));
    });
  }finally{try{fs.fsyncSync(log);}finally{fs.closeSync(log);}files.syncDirectory(path.dirname(outputFile));}
}
function stepFiles(capsule,number){const stem='step-'+String(number).padStart(2,'0');return {intent:path.join(capsule,stem+'.intent.json'),result:path.join(capsule,stem+'.result.json'),output:path.join(capsule,stem+'.ndjson'),log:path.join(capsule,stem+'.log')};}
function validTime(start,end){if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>end||end>Date.now())proof.fail();}
function changedWithin(before,after,start,end){
  validTime(start,end);if(before.deploymentId===after.deploymentId||Date.parse(after.createdAt)<start-120000||Date.parse(after.createdAt)>end+120000||Date.parse(after.versionCreatedAt)<start-120000||Date.parse(after.versionCreatedAt)>end+120000)proof.fail();
}
async function beginPublication(options={}){
  proof.closed(options,Object.keys(options).includes('requireAPNs')?['requireAPNs']:[]);
  const {requireAPNs=false}=options;if(typeof requireAPNs!=='boolean')proof.fail();
  const snapshot=proof.snapshot(),credential=proof.token();
  const stateRoot=path.dirname(store);if(!fs.existsSync(stateRoot))fs.mkdirSync(stateRoot,{mode:0o700});files.directory(stateRoot);
  await files.privateDirectory(store);const heldLease=lease();
  try{
  const previous=files.read(selector),prior=selection(previous);
  if(prior?.status==='pending')proof.fail();
  const deadline=AbortSignal.timeout(180000),before=[];
  for(const worker of snapshot.workers){const observed=await proof.active(worker,credential,deadline);enrolled(worker,observed,requireAPNs);before.push(observed);}
  proof.unchanged(snapshot);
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
    await run(deploymentArgs(worker),credential,paths.output,paths.log);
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
  }catch(error){heldLease.close();throw error;}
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
module.exports={beginPublication,verifyProduction};
