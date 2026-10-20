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
const secretNames=Object.freeze({
  'wrangler.toml':['APNS_KEY','APNS_KEY_ID','APNS_TEAM_ID','APPLE_BUNDLE_ID','APNS_USE_SANDBOX'],
  'wrangler-notification.toml':['AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY'],
});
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
function output(file,type,worker,args){
  const held=required(file),rows=held.bytes.toString('utf8').trim().split(/\r?\n/).map(line=>JSON.parse(line));
  const sessions=rows.filter(row=>row.type==='wrangler-session'),records=rows.filter(row=>row.type===type);
  if(sessions.length!==1||records.length!==1||rows.some(row=>!['wrangler-session',type].includes(row.type))||
      sessions[0].version!==1||sessions[0].wrangler_version!=='4.113.0'||!proof.equal(sessions[0].command_line_args,args))proof.fail();
  const record=records[0];
  if(record.version!==1||record.worker_name!==worker.name||!Number.isFinite(Date.parse(record.timestamp))||Date.parse(record.timestamp)>Date.now()||
      type==='deploy'&&(!proof.uuid.test(record.version_id||'')||record.worker_name_overridden!==false||record.wrangler_environment!==undefined)||
      type==='version-deploy'&&!proof.uuid.test(record.deployment_id||''))proof.fail();
  return {held,record};
}
function secretVersion(file,name){
  const held=required(file);return {held,id:returnedSecretVersion(held.bytes.toString('utf8'),name)};
}
function returnedSecretVersion(output,name){
  const text=output.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'');
  // This is the exact pinned Wrangler 4.113 versions-secret response. Unlike
  // immediate secret put, it positively returns the newly uploaded version.
  const matches=[...text.matchAll(/^\s*✨ Success! Created version ([a-f0-9-]{36}) with secret ([A-Z0-9_]+)\.\s*$/gm)];
  if(matches.length!==1||!proof.uuid.test(matches[0][1])||matches[0][2]!==name)proof.fail();return matches[0][1];
}
function uploadSession(file,args){
  const held=required(file),rows=held.bytes.toString('utf8').trim().split(/\r?\n/).map(line=>JSON.parse(line));
  if(rows.length!==1||rows[0].type!=='wrangler-session'||rows[0].version!==1||rows[0].wrangler_version!=='4.113.0'||!proof.equal(rows[0].command_line_args,args))proof.fail();return held;
}
const deploymentArgs=worker=>['deploy',worker.bundle.replace('packages/public-api/',''),'--no-bundle','--config',worker.config];
const secretArgs=(worker,name)=>['versions','secret','put',name,'--config',worker.config];
const versionArgs=(worker,id)=>['versions','deploy',id+'@100%','--yes','--config',worker.config];
async function run(args,credential,outputFile,logFile,input){
  const manager=nativePackageManager('pnpm');
  for(const file of [outputFile,...(input===undefined?[logFile]:[])]){const fd=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|(fs.constants.O_NOFOLLOW||0),0o600);fs.closeSync(fd);}
  const log=input===undefined?fs.openSync(logFile,fs.constants.O_WRONLY|(fs.constants.O_NOFOLLOW||0)):undefined;
  const stdout=[];let size=0,overflow=false;
  try{
    await new Promise((resolve,reject)=>{
      const child=spawn(manager.executable,[...manager.args,'exec','wrangler',...args],{cwd:proof.packageRoot,shell:false,windowsHide:true,stdio:input===undefined?['ignore',log,log]:['pipe','pipe','pipe'],
        env:{...process.env,CLOUDFLARE_API_TOKEN:credential,WRANGLER_OUTPUT_FILE_PATH:outputFile,WRANGLER_OUTPUT_FILE_DIRECTORY:undefined,WRANGLER_LOG:'log',WRANGLER_LOG_SANITIZE:'true',FORCE_COLOR:'0'}});
      let failure;child.once('error',error=>{failure=error;});child.once('close',(code,signal)=>!failure&&code===0&&signal===null?resolve():reject(Error('Original Wrangler command did not complete; preserve its intent')));
      if(input!==undefined){
        // Never persist raw secret-command output, even a provider error. Only
        // the exact returned UUID/name line survives successful native closure.
        child.stdout.on('data',chunk=>{size+=chunk.length;if(size<=65536)stdout.push(chunk);else overflow=true;});
        child.stderr.on('data',()=>{});child.stdin.on('error',()=>{});child.stdin.end(input);
      }
    });
    if(input!==undefined){
      if(overflow)proof.fail();const id=returnedSecretVersion(Buffer.concat(stdout).toString('utf8'),args[3]);
      files.exclusive(logFile,Buffer.from('✨ Success! Created version '+id+' with secret '+args[3]+'.\n'));
    }
  }finally{if(log!==undefined){try{fs.fsyncSync(log);}finally{fs.closeSync(log);}}files.syncDirectory(path.dirname(outputFile));}
}
function withoutSecret(resources,name){
  if(!resources||!Array.isArray(resources.bindings)||resources.bindings.filter(binding=>binding.name===name).length>1)proof.fail();
  return {...resources,bindings:resources.bindings.filter(binding=>binding.name!==name)};
}
async function secretCopy(worker,previous,id,name,credential,deadline){
  const before=await proof.version(worker,previous.versionId,credential,deadline),after=await proof.version(worker,id,credential,deadline);
  if(id===previous.versionId||after.resources.bindings?.filter(binding=>binding.name===name&&binding.type==='secret_text').length!==1||
      !proof.equal(withoutSecret(before.resources,name),withoutSecret(after.resources,name)))proof.fail();
  return files.hash(JSON.stringify(proof.ordered(withoutSecret(before.resources,name))));
}
function stepFiles(capsule,number){const stem='step-'+String(number).padStart(2,'0');return {intent:path.join(capsule,stem+'.intent.json'),result:path.join(capsule,stem+'.result.json'),output:path.join(capsule,stem+'.ndjson'),log:path.join(capsule,stem+'.log'),upload:path.join(capsule,stem+'.upload.ndjson'),uploadLog:path.join(capsule,stem+'.upload.log')};}
function validTime(start,end){if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>end||end>Date.now())proof.fail();}
function changedWithin(before,after,start,end){
  validTime(start,end);if(before.deploymentId===after.deploymentId||Date.parse(after.createdAt)<start-120000||Date.parse(after.createdAt)>end+120000||Date.parse(after.versionCreatedAt)<start-120000||Date.parse(after.versionCreatedAt)>end+120000)proof.fail();
}
async function beginPublication(){
  const snapshot=proof.snapshot(),credential=proof.token();
  const stateRoot=path.dirname(store);if(!fs.existsSync(stateRoot))fs.mkdirSync(stateRoot,{mode:0o700});files.directory(stateRoot);
  await files.privateDirectory(store);const heldLease=lease();
  try{
  const previous=files.read(selector),prior=selection(previous);
  if(prior?.status==='pending')proof.fail();
  const deadline=AbortSignal.timeout(180000),before=[];
  for(const worker of snapshot.workers)before.push(await proof.active(worker,credential,deadline));
  proof.unchanged(snapshot);
  const id=crypto.randomUUID(),capsule=path.join(store,id);files.exclusiveDirectory(capsule);
  const startedAt=Date.now(),intent=write(path.join(capsule,'intent.json'),{kind:'aglit-public-api-production-intent-v1',id,startedAt,snapshot,before,previousSelectionSha256:previous?.sha256??null});
  const pending={version:1,status:'pending',id,sourceCommit:snapshot.sourceCommit,receiptSha256:null};
  files.replace(selector,Buffer.from(JSON.stringify(pending)+'\n'),previous,()=>proof.unchanged(snapshot));
  const selected=required(selector),steps=[],active=new Map(before.map(row=>[row.name,row]));
  let closed=false;
  const unchanged=()=>{if(closed||!heldLease.isOpen)proof.fail();files.unchanged(selector,selected);files.unchanged(path.join(capsule,'intent.json'),intent);proof.unchanged(snapshot);};
  async function command(action,config,name,value){
    unchanged();const worker=snapshot.workers.find(binding=>binding.config===config),number=steps.length+1;
    if(!worker||number>10||action==='deploy'&&(number>4||snapshot.workers[number-1]!==worker)||action==='secret'&&(number<=4||!secretNames[config]?.includes(name)||typeof value!=='string'||!value||Buffer.byteLength(value)>65536||value.includes('\0')||steps.some(step=>step.action==='secret'&&step.config===config&&step.secretName===name)))proof.fail();
    const previous=active.get(worker.name),deadline=AbortSignal.timeout(180000);
    if(!proof.equal(previous,await proof.active(worker,credential,deadline)))proof.fail();
    const paths=stepFiles(capsule,number),start=Date.now();
    const admitted=write(paths.intent,{kind:'aglit-public-api-production-step-v1',id,number,action,config,secretName:name??null,sourceCommit:snapshot.sourceCommit,startedAt:start,before:previous});
    let versionId,copySha256=null,uploadSha256=null,uploadOutputSha256=null;
    if(action==='deploy'){
      console.log('[public-api-publication] Deploying '+worker.name);
      await run(deploymentArgs(worker),credential,paths.output,paths.log);
      versionId=output(paths.output,'deploy',worker,deploymentArgs(worker)).record.version_id;
    }else{
      console.log('[public-api-publication] Updating configured secret for '+worker.name);
      await run(secretArgs(worker,name),credential,paths.upload,paths.uploadLog,value);
      const uploaded=secretVersion(paths.uploadLog,name);versionId=uploaded.id;uploadSha256=uploaded.held.sha256;uploadOutputSha256=uploadSession(paths.upload,secretArgs(worker,name)).sha256;
      copySha256=await secretCopy(worker,previous,versionId,name,credential,deadline);
      unchanged();if(!proof.equal(previous,await proof.active(worker,credential,deadline)))proof.fail();
      // Persist the exact returned version before admitting its activation.
      write(path.join(capsule,'step-'+String(number).padStart(2,'0')+'.version.json'),{id,number,versionId,uploadSha256,uploadOutputSha256,copySha256});
      await run(versionArgs(worker,versionId),credential,paths.output,paths.log);
    }
    const command=output(paths.output,action==='deploy'?'deploy':'version-deploy',worker,action==='deploy'?deploymentArgs(worker):versionArgs(worker,versionId));
    const observed=await proof.inspect(worker,null,credential,deadline),end=Date.now();
    if(observed.versionId!==versionId||action==='secret'&&observed.deploymentId!==command.record.deployment_id)proof.fail();changedWithin(previous,observed,start,end);
    unchanged();const result=write(paths.result,{kind:'aglit-public-api-production-result-v1',id,number,intentSha256:admitted.sha256,finishedAt:end,versionId,after:observed,outputSha256:command.held.sha256,uploadSha256,uploadOutputSha256,copySha256});
    active.set(worker.name,observed);steps.push({number,action,config,secretName:name??null,intentSha256:admitted.sha256,resultSha256:result.sha256});
  }
  return {
    close(){if(heldLease.isOpen)heldLease.close();},
    deploy:config=>command('deploy',config),
    putSecret:(config,name,value)=>command('secret',config,name,value),
    async complete(){
      unchanged();if(steps.length<4)proof.fail();const deadline=AbortSignal.timeout(180000),after=[];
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
  if(value.kind!=='aglit-public-api-production-publication-v1'||value.id!==current.id||value.sourceCommit!==current.sourceCommit||value.snapshot.sourceCommit!==current.sourceCommit||!Array.isArray(value.steps)||value.steps.length<4||value.steps.length>10||!Array.isArray(value.after)||value.after.length!==4)proof.fail();validTime(value.startedAt,value.completedAt);proof.unchanged(value.snapshot);
  const original=required(path.join(capsule,'intent.json')),intent=json(original.bytes);
  proof.closed(intent,['kind','id','startedAt','snapshot','before','previousSelectionSha256']);
  if(original.sha256!==value.intentSha256||intent.kind!=='aglit-public-api-production-intent-v1'||intent.id!==value.id||intent.startedAt!==value.startedAt||!proof.equal(intent.snapshot,value.snapshot)||!Array.isArray(intent.before)||intent.before.length!==4)proof.fail();
  const credential=proof.token(),deadline=AbortSignal.timeout(180000),active=new Map(intent.before.map(row=>[row.name,row])),seen=new Set();
  for(let index=0;index<value.steps.length;index++){
    const step=value.steps[index],number=index+1;proof.closed(step,['number','action','config','secretName','intentSha256','resultSha256']);
    const worker=value.snapshot.workers.find(binding=>binding.config===step.config),paths=stepFiles(capsule,number);
    if(!worker||step.number!==number||number<=4&&(step.action!=='deploy'||value.snapshot.workers[index]!==worker||step.secretName!==null)||number>4&&(step.action!=='secret'||!secretNames[step.config]?.includes(step.secretName)||seen.has(step.config+':'+step.secretName)))proof.fail();
    seen.add(step.config+':'+step.secretName);
    const admitted=required(paths.intent),input=json(admitted.bytes),result=required(paths.result),saved=json(result.bytes);
    proof.closed(input,['kind','id','number','action','config','secretName','sourceCommit','startedAt','before']);proof.closed(saved,['kind','id','number','intentSha256','finishedAt','versionId','after','outputSha256','uploadSha256','uploadOutputSha256','copySha256']);
    if(admitted.sha256!==step.intentSha256||result.sha256!==step.resultSha256||input.kind!=='aglit-public-api-production-step-v1'||input.id!==value.id||input.number!==number||input.action!==step.action||input.config!==step.config||input.secretName!==step.secretName||input.sourceCommit!==value.sourceCommit||!proof.equal(input.before,active.get(worker.name))||saved.kind!=='aglit-public-api-production-result-v1'||saved.id!==value.id||saved.number!==number||saved.intentSha256!==admitted.sha256||!proof.uuid.test(saved.versionId||'')||saved.after.versionId!==saved.versionId)proof.fail();
    if(input.startedAt<value.startedAt||saved.finishedAt>value.completedAt)proof.fail();changedWithin(input.before,saved.after,input.startedAt,saved.finishedAt);
    const command=output(paths.output,step.action==='deploy'?'deploy':'version-deploy',worker,step.action==='deploy'?deploymentArgs(worker):versionArgs(worker,saved.versionId));
    if(command.held.sha256!==saved.outputSha256||step.action==='deploy'&&(command.record.version_id!==saved.versionId||saved.uploadSha256!==null||saved.uploadOutputSha256!==null||saved.copySha256!==null)||step.action==='secret'&&command.record.deployment_id!==saved.after.deploymentId)proof.fail();
    if(step.action==='secret'){
      const uploaded=secretVersion(paths.uploadLog,step.secretName),versionFile=required(path.join(capsule,'step-'+String(number).padStart(2,'0')+'.version.json'));
      if(uploaded.id!==saved.versionId||uploaded.held.sha256!==saved.uploadSha256||uploadSession(paths.upload,secretArgs(worker,step.secretName)).sha256!==saved.uploadOutputSha256||!proof.equal(json(versionFile.bytes),{id:value.id,number,versionId:saved.versionId,uploadSha256:saved.uploadSha256,uploadOutputSha256:saved.uploadOutputSha256,copySha256:saved.copySha256})||await secretCopy(worker,input.before,saved.versionId,step.secretName,credential,deadline)!==saved.copySha256)proof.fail();
    }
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
