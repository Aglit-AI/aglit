#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawnSync,execFileSync}=require('node:child_process');
const {privateJson,stagingServerRuntime,requireOpenOrangeNode,ORIGIN}=require('./runtime.cjs');
const {readSharedEngine,probeSharedEngine}=require('./open-orange.cjs');
// A relayed Staging upload can outlast ten minutes while still making progress.
const STAGING_ARTIFACT_UPLOAD_TIMEOUT_MS=20*60*1000;
const quote=value=>"'"+value.replaceAll("'","'\\''")+"'";
function validateTarget(value){
 if(!value||typeof value!=='object'||Array.isArray(value))throw Error('Explicit staging target required');
 if(value.version!==1||!/^\/[a-zA-Z0-9_./ -]+$/.test(value.nodeBinary)||value.nodeBinary.split('/').includes('..'))throw Error('Explicit staging target and Node binary required');
 if(value.mode==='local'){
  const uuid=execFileSync('/usr/sbin/ioreg',['-rd1','-c','IOPlatformExpertDevice'],{encoding:'utf8'}).match(/"IOPlatformUUID" = "([A-F0-9-]+)"/)?.[1];
  if(value.hardwareUuid!==uuid)throw Error('Local staging target is not the verified original physical host');
 }else if(value.mode==='aglit-ssh'){
  if(!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value.deviceId||''))throw Error('Enrolled Staging device ID required');
 }else if(value.mode!=='ssh'||!/^[-a-zA-Z0-9_.]+@[-a-zA-Z0-9_.]+$/.test(value.sshTarget))throw Error('Existing authorized staging SSH target required');
 return value;
}
function rollingGateway(primary,clients){
 const gateway=primary.gateway;
 const absolute=value=>typeof value==='string'&&/^\/[a-zA-Z0-9_./ -]+$/.test(value)&&!value.split('/').includes('..');
 if(!gateway||Object.keys(gateway).sort().join()!=='cli,configFile'||
    !absolute(gateway.cli)||!absolute(gateway.configFile)||
    /\/server-install-[ab]\//.test(gateway.cli))
  throw Error('Shared Staging requires a separately retained gateway installation and explicit private configuration');
 const ids=clients.map(client=>client.upstreamId);
 if(ids.some(id=>typeof id!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(id))||new Set(ids).size!==ids.length)
  throw Error('Every shared Staging target requires a unique gateway upstreamId');
 return primary;
}
function gatewayControl(primary,action,id,token){
 const gateway=primary.gateway;
 const args=[gateway.cli,'ingress','--config',gateway.configFile,action,id,...(token?['--drain-token',token]:[])];
 return readOnTarget(primary,quote(primary.nodeBinary)+' '+args.map(quote).join(' ')).trim();
}
function target(){return validateTarget(privateJson(path.join(os.homedir(),'.aglit-ai/staging/target.json')));}
function targets(){
 const primary=target(),clients=primary.clients??[];
 if(!Array.isArray(clients)||clients.length>7)throw Error('At most eight explicit Staging clients are supported');
 const selected=[primary,...clients.map(validateTarget)];
 const identities=selected.map(value=>value.mode==='local'?'local':value.mode==='aglit-ssh'?value.deviceId:value.sshTarget);
 if(new Set(identities).size!==selected.length)throw Error('Duplicate Staging deployment client');
 return selected;
}
function command(executable,args,input='inherit',timeout=180000){
 const result=spawnSync(executable,args,{stdio:[input,'inherit','inherit'],timeout});
 if(result.status!==0){
  const error=Error('Staging '+path.basename(executable)+' failed ('+(result.error?.code||result.signal||'exit '+result.status)+'); candidate state remains available for inspection');
  error.exitCode=result.status;
  throw error;
 }
}
function targetCommand(selected,script){
 if(selected.mode==='local')return ['/bin/sh',['-c',script]];
 if(selected.mode==='aglit-ssh')return [path.join(os.homedir(),'.local/bin/aglit-staging'),['ssh',selected.deviceId,'--command',script]];
 return ['ssh',['-o','BatchMode=yes',selected.sshTarget,script]];
}
function onTarget(selected,script,input=selected.mode==='aglit-ssh'?'ignore':'inherit'){
 const [executable,args]=targetCommand(selected,script);
 command(executable,args,input);
}
// Runs in the original owner-only intake. Only a complete, verified part
// gets the fixed name that a retry or the final assembler can consume.
async function receiveArchivePart(part,size,frame,digest){
 const fs=require('node:fs'),{createHash,randomUUID}=require('node:crypto');
 const name='transfer.part-'+part;
 function matches(){
  let s;
  try{s=fs.lstatSync(name);}catch(error){if(error.code==='ENOENT')return false;throw error;}
  if(!s.isFile()||s.uid!==process.getuid()||(s.mode&0o077)||s.size!==size||
     createHash('sha256').update(fs.readFileSync(name)).digest('hex')!==digest)
   throw Error('Saved Staging upload part differs');
  return true;
 }
 if(matches()){console.log('COMPLETE '+digest);return;}
 const temp=name+'.'+randomUUID()+'.partial';
 const fd=fs.openSync(temp,'wx',0o600);
 let received=0,next=Math.min(frame,size);
 const hash=createHash('sha256');
 try{
  console.log('READY');
  for await(const chunk of process.stdin){
   if(received+chunk.length>next)throw Error('Unexpected Staging upload frame');
   for(let offset=0;offset<chunk.length;)offset+=fs.writeSync(fd,chunk,offset,chunk.length-offset);
   hash.update(chunk);received+=chunk.length;
   if(received===next){console.log(received);next=Math.min(next+frame,size);}
  }
  if(received!==size||hash.digest('hex')!==digest)throw Error('Incomplete or changed Staging upload part');
  fs.fsyncSync(fd);
  try{fs.linkSync(temp,name);}catch(error){if(error.code!=='EEXIST'||!matches())throw error;}
  console.log('COMPLETE '+digest);
 }finally{fs.closeSync(fd);fs.unlinkSync(temp);}
}

function assembleArchive(size,partSize,expectedDigest){
 const fs=require('node:fs'),{createHash,randomUUID}=require('node:crypto');
 const digest=createHash('sha256'),temp='transfer.'+randomUUID()+'.partial';
 const fd=fs.openSync(temp,'wx',0o600);
 const parts=[];
 try{
  for(let offset=0;offset<size;offset+=partSize){
   const name='transfer.part-'+parts.length,s=fs.lstatSync(name);
   if(!s.isFile()||s.uid!==process.getuid()||(s.mode&0o077)||s.size!==Math.min(partSize,size-offset))
    throw Error('Original Staging upload part unavailable');
   const bytes=fs.readFileSync(name);
   if(bytes.length!==s.size)throw Error('Original Staging upload part changed');
   digest.update(bytes);
   for(let written=0;written<bytes.length;)written+=fs.writeSync(fd,bytes,written,bytes.length-written);
   parts.push(name);
  }
  if(digest.digest('hex')!==expectedDigest)throw Error('Assembled Staging archive differs');
  fs.fsyncSync(fd);
  fs.linkSync(temp,'transfer.tar.gz');
 }finally{fs.closeSync(fd);fs.unlinkSync(temp);}
 for(const part of parts)fs.unlinkSync(part);
}

async function uploadArchivePart(selected,remoteIntake,part,bytes,frameSize,timeout){
 const {createHash}=require('node:crypto'),{createInterface}=require('node:readline');
 const digest=createHash('sha256').update(bytes).digest('hex');
 const receiver='('+receiveArchivePart.toString()+')(...'+JSON.stringify([part,bytes.length,frameSize,digest])+')'+
  '.catch(error=>{console.error(error.message);process.exitCode=1;});';
 const [executable,args]=targetCommand(selected,'cd '+remoteIntake+' && '+quote(selected.nodeBinary)+' -e '+quote(receiver));
 const child=require('node:child_process').spawn(executable,args,{stdio:['pipe','pipe','pipe']});
 child.stderr.pipe(process.stderr,{end:false});
 let registrationUnavailable=false;
 const diagnostics=createInterface({input:child.stderr});
 diagnostics.on('line',line=>{
  if(/^aglit: SSH owner registration unavailable \(HTTP (?:502|503|504)\)$/.test(line))registrationUnavailable=true;
 });
 const closed=new Promise(resolve=>{
  child.once('error',()=>resolve(false));
  child.once('close',code=>resolve(code===0));
 });
 child.stdin.on('error',()=>{}); // Exit or the bounded deadline owns transport failures.
 const reader=createInterface({input:child.stdout,crlfDelay:Infinity});
 const lines=reader[Symbol.asyncIterator]();
 const timer=setTimeout(()=>{child.kill();child.stdin.destroy();reader.close();},timeout);
 const complete='COMPLETE '+digest;
 const expect=async value=>{
  const next=await lines.next();
  if(next.done||next.value!==String(value))throw Error('Staging upload acknowledgement differs');
 };
 try{
  const first=await lines.next();
  if(first.value===complete){
   child.stdin.end();
  }else{
   if(first.done){
    await closed;
    if(registrationUnavailable)throw Object.assign(Error('Staging SSH registration temporarily unavailable'),{code:'STAGING_REGISTRATION_UNAVAILABLE'});
   }
   if(first.done||first.value!=='READY')throw Error('Staging upload start was not acknowledged');
   for(let offset=0;offset<bytes.length;){
    const next=Math.min(offset+frameSize,bytes.length);
    await new Promise((resolve,reject)=>child.stdin.write(bytes.subarray(offset,next),error=>error?reject(error):resolve()));
    await expect(next);offset=next;
   }
   child.stdin.end();
   await expect(complete);
  }
  if(!await closed)throw Error('Staging upload sender did not exit successfully');
 }finally{
  clearTimeout(timer);reader.close();
  if(child.exitCode===null&&child.signalCode===null)child.kill();
 }
}

async function uploadPrivateArchive(selected,remoteIntake,archive) {
 const {createHash}=require('node:crypto');
 const frameSize=32*1024,partSize=6*1024*1024;
 const deadline=Date.now()+18*60*1000,archiveDigest=createHash('sha256');
 const fd=fs.openSync(archive,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 let size;
 try{
  const stat=fs.fstatSync(fd);size=stat.size;
  if(!stat.isFile()||!Number.isSafeInteger(size)||size<1)throw Error('Original Staging transfer archive required');
  for(let offset=0,part=0;offset<size;part++){
   const bytes=Buffer.alloc(Math.min(partSize,size-offset));
   for(let read=0;read<bytes.length;){
    const amount=fs.readSync(fd,bytes,read,bytes.length-read,offset+read);
    if(!amount)throw Error('Original Staging archive changed during upload');
    read+=amount;
   }
   archiveDigest.update(bytes);
   for(let attempt=1;;attempt++){
    const remaining=deadline-Date.now();
    if(remaining<=0)throw Error('Staging upload exceeded its retry window');
    try{await uploadArchivePart(selected,remoteIntake,part,bytes,frameSize,Math.min(remaining,120000));break;}
    catch(error){
     if(error.code==='STAGING_REGISTRATION_UNAVAILABLE'){
      // No receiver acknowledged this part. Reconnect within the original transfer deadline.
      const delay=Math.min(15000,1000*2**Math.min(attempt-1,4),deadline-Date.now());
      if(delay<=0)throw error;
      await new Promise(resolve=>setTimeout(resolve,delay));
     }else if(attempt>=3)throw error;
     console.warn('Reconnecting to resume Staging upload at part '+(part+1));
    }
   }
   offset+=bytes.length;
  }
  if(fs.fstatSync(fd).size!==size)throw Error('Original Staging archive changed during upload');
 }finally{fs.closeSync(fd);}
 const receiver='('+assembleArchive.toString()+')(...'+JSON.stringify([size,partSize,archiveDigest.digest('hex')])+');';
 onTarget(selected,'cd '+remoteIntake+' && '+quote(selected.nodeBinary)+' -e '+quote(receiver));
}
const transfer=require('./transfer-custody.cjs');
function receiverScript(operation,args){
 if(!['identity','inspect','pending','reserve','abortUpload','recover','recoverCandidate','installed'].includes(operation))throw Error('Unsupported staging custody operation');
 const source=fs.readFileSync(path.join(__dirname,'transfer-custody.cjs'),'utf8');
 return "const custody=(()=>{const module={exports:{}};"+source+";return module.exports.createCustody();})();const state=require('path').join(require('os').homedir(),'.aglit-ai/staging');"+
  'const result=custody.'+operation+'(state,...'+JSON.stringify(args)+');console.log(JSON.stringify(result||null));';
}
function readOnTarget(selected,script){
 const [executable,args]=targetCommand(selected,script);
 // Both remote transports must finish their SSH handshake before the command runs.
 const timeout=selected.mode==='local'?15000:90000;
 return execFileSync(executable,args,{encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout,maxBuffer:1024*1024}).trim();
}
async function confirmInstallAfterDisconnect(selected,binding,hash,serverRuntime,drainedClient=false){
 const script=quote(selected.nodeBinary)+' -e '+quote(receiverScript('installed',[binding.owner,hash]));
 const localRevision="fetch('http://127.0.0.1:58987/__aglit_staging_revision',{redirect:'error',signal:AbortSignal.timeout(5000)})"+
  ".then(async response=>{if(!response.ok)throw Error('Original Staging revision unavailable');console.log(JSON.stringify(await response.json()));})"+
  ".catch(error=>{console.error(error.message);process.exitCode=1;});";
 const deadline=Date.now()+120000;
 do{
  try{
   // The API restart can close its own SSH tunnel before returning the exit
   // status. Reconnect to read the original receipt without starting an installer.
   if(JSON.parse(readOnTarget(selected,script))===true){
    // The public origin must still serve the other client while this one is drained.
    // Verify the original receiver directly before letting the gateway put it back.
    let revision;
    if(drainedClient)revision=JSON.parse(readOnTarget(selected,quote(selected.nodeBinary)+' -e '+quote(localRevision)));
    else{
     const response=await fetch(ORIGIN+'/__aglit_staging_revision',{redirect:'error',signal:AbortSignal.timeout(5000)});
     if(response.ok)revision=await response.json();
    }
    if(revision?.serverRuntime===serverRuntime&&revision.sourceSha===binding.sourceSha&&revision.artifactSha256===binding.artifactSha256)return true;
   }
  }catch{/* The original endpoint may still be restarting. */}
  if(Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,2000));
 }while(Date.now()<deadline);
 return false;
}
async function recoverTransfer(owner,hash){
 if(!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(owner||'')||!/^[a-f0-9]{64}$/.test(hash||''))throw Error('Exact original transfer owner and binding digest required');
 const selected=target(),remote=operation=>quote(selected.nodeBinary)+' -e '+quote(operation);
 const saved=JSON.parse(readOnTarget(selected,remote(receiverScript('inspect',[owner]))));
 if(saved.binding.owner!==owner||saved.bindingSha256!==hash)throw Error('Original receiver binding changed');
 const p=saved.binding.producer;
 // This is the original installed Staging state, never a caller-supplied receipt.
 const stateRoot=path.join(os.homedir(),'Library/Application Support/Aglit Computer Use (Staging)/Aglit AI (Staging)/pipelines');
 const proof=transfer.nativeProducer(stateRoot,p.pipelineId,p.runId,p.attemptId,true);
 if(JSON.stringify(proof.producer)!==JSON.stringify(p))throw Error('Original native producer binding changed');
 console.log(readOnTarget(selected,remote(receiverScript('recover',[owner,hash,proof]))));
}
function recoverClosedFailures(selected,producer){
 const remote=(operation,args)=>quote(selected.nodeBinary)+' -e '+quote(receiverScript(operation,args));
 const pending=()=>{
  try{return JSON.parse(readOnTarget(selected,remote('pending',[])));}
  catch{throw Error('Cannot verify original Staging custody; inspect the receiver records');}
 };
 const stateRoot=process.env.AGLIT_PACKAGE_CD_STATE_DIRECTORY;
 let held=pending();
 if(held?.transfer){
  const {binding,bindingSha256}=held.transfer,previous=binding.producer;
  transfer.requireReplacement(previous,producer);
  const proof=transfer.nativeProducer(stateRoot,previous.pipelineId,previous.runId,previous.attemptId,true);
  onTarget(selected,remote('recover',[binding.owner,bindingSha256,proof,producer]));
  held=pending();
 }
 if(held?.candidate){
  const {binding,leaseSha256}=held.candidate;
  const proof=transfer.candidateReplacementProof(stateRoot,binding.producer,producer);
  onTarget(selected,remote('recoverCandidate',[leaseSha256,producer,proof]));
 }
}
function readPreflight(selected,script){
 try{return readOnTarget(selected,script);}
 catch(error){
  const disconnected=/^(?:Connection closed by [^\r\n]+|Connection timed out during banner exchange)\r?$/m.test(String(error.stderr||''));
  if(selected.mode!=='aglit-ssh'||!disconnected)throw error;
  console.warn('[staging] SSH disconnected during preflight; retrying the read on the same device.');
  return readOnTarget(selected,script);
 }
}
function preflight(selected,shared){
 // Confirm every target is provisioned before building or installing any client.
 const provisioned='test -f "$HOME/.aglit-ai/staging/serverconfig.json" && test -f "$HOME/.aglit-ai/staging/auth.env"';
 const receiver=JSON.parse(readPreflight(selected,provisioned+' && '+quote(selected.nodeBinary)+' -e '+quote(receiverScript('identity',[]))));
 const runtimeState="(async()=>{const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');"+
  "const nodeVersion=("+requireOpenOrangeNode.toString()+")(process.versions.node);"+
  "const state=path.join(require('node:os').homedir(),'.aglit-ai/staging');"+
  "const shared=("+readSharedEngine.toString()+")(state,"+JSON.stringify(shared)+");"+
  "const keys=shared?("+privateJson.toString()+")(path.join(state,'server/installation-keys.json')):null;"+
  "if(shared)await ("+probeSharedEngine.toString()+")(shared.environment);"+
  "console.log(JSON.stringify({nodeVersion,nodeExecutable:fs.realpathSync(process.execPath),serverRuntime:("+stagingServerRuntime.toString()+")(state),"+
  "engineSha256:shared?.sha256??null,installationSha256:keys?crypto.createHash('sha256').update(JSON.stringify(Object.fromEntries(Object.keys(keys).sort().map(key=>[key,keys[key]])))).digest('hex'):null}));"+
  "})().catch(error=>{console.error(error.message);process.exitCode=1;});";
 const runtime=JSON.parse(readPreflight(selected,quote(selected.nodeBinary)+' -e '+quote(runtimeState)));
 if(runtime.serverRuntime!=='open-orange')throw Error('Shared Staging requires OpenOrange on every client');
 requireOpenOrangeNode(runtime.nodeVersion);
 if(runtime.nodeExecutable!==selected.nodeBinary)throw Error('Staging target Node must be the qualified original canonical executable');
 if(shared&&(!/^[a-f0-9]{64}$/.test(runtime.engineSha256||'')||!/^[a-f0-9]{64}$/.test(runtime.installationSha256||'')))throw Error('Provision the shared Staging engine and installation identity before deployment');
 return {selected,receiver,...runtime};
}
async function deploy(reuseOnly=false,shared=false,checkOnly=false){
 const selected=targets();
 shared ||= selected.length>1;
 const clients=selected.map(value=>preflight(value,shared));
 const gateway=selected.length>1?rollingGateway(selected[0],selected):null;
 if(new Set(clients.map(client=>client.receiver.hardwareUuid)).size!==clients.length)throw Error('Staging clients must identify distinct original devices');
 if(shared&&clients.some(client=>client.engineSha256!==clients[0].engineSha256||client.installationSha256!==clients[0].installationSha256))
  throw Error('Staging clients must use the same shared engine and preprovisioned installation identity');
 if(checkOnly){console.log('Staging preflight passed for '+clients.length+' client(s); shared OpenOrange '+(shared?'required':'optional')+'. No build or deployment started.');return;}
 const artifact=await require('./prepare.cjs').prepare({reuseOnly});
 for(const client of clients){
  const current=preflight(client.selected,shared);
  if(current.receiver.hardwareUuid!==client.receiver.hardwareUuid||current.serverRuntime!==client.serverRuntime||
     current.engineSha256!==client.engineSha256||current.installationSha256!==client.installationSha256)
   throw Error('Original Staging client provisioning changed after preflight');
  await deployClient(current,artifact,gateway);
 }
 console.log('Staging deployment check completed for '+clients.length+' client(s); per-client output identifies installed or retained serving revisions; product acceptance remains separate');
}
async function retainEquivalentClient({selected,receiver},artifact,source,gateway){
 if(gateway)return null; // Pooled/API-only topology keeps its existing drained deployment path.
 const equivalence=require('./output-equivalence.cjs');
 let candidate,retained;
 try{
  candidate=equivalence.describeArtifact(artifact);
  const hashes=source.files;
  if(!/^[a-f0-9]{64}$/.test(hashes['output-equivalence.cjs']||'')||
     !/^[a-f0-9]{64}$/.test(hashes['runtime.cjs']||''))return null;
  // Execute only the exact prepared helper/runtime; never trust a receiver-shaped
  // claim or an older helper's interpretation of this output closure.
  const script="(async()=>{const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');"+
   "const state=path.join(require('node:os').homedir(),'.aglit-ai/staging'),current=fs.realpathSync(path.join(state,'current'));"+
   "const expected="+JSON.stringify({'output-equivalence.cjs':hashes['output-equivalence.cjs'],'runtime.cjs':hashes['runtime.cjs']})+";"+
   "for(const [name,hash] of Object.entries(expected)){const file=path.join(current,name),s=fs.lstatSync(file);"+
   "if(!s.isFile()||s.isSymbolicLink()||fs.realpathSync(file)!==file||crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')!==hash)throw Error('Receiver helper differs');}"+
   "console.log(JSON.stringify(await require(path.join(current,'output-equivalence.cjs')).observeRetained(state)));"+
   "})().catch(()=>{console.log('null');});";
  const raw=JSON.parse(readOnTarget(selected,quote(selected.nodeBinary)+' -e '+quote(script)));
  if(!raw)return null;
  retained=equivalence.validateObservation(raw);
  if(retained.hardwareUuid!==receiver.hardwareUuid||
    retained.contentSha256!==candidate.contentSha256||retained.fileCount!==candidate.fileCount)return null;
 }catch{
  // Missing, malformed, changed or unavailable evidence never authorizes a no-op.
  // Preserve the original complete deployment and custody path.
  return null;
 }
 const receipt={version:1,kind:'aglit-staging-retained-serving-artifact-v1',
  id:require('node:crypto').randomUUID(),installed:false,
  requestedSourceSha:source.sourceSha,requestedArtifactSha256:candidate.artifactSha256,
  servingSourceSha:retained.sourceSha,servingArtifactSha256:retained.artifactSha256,
  contentSha256:retained.contentSha256,fileCount:retained.fileCount,
  hardwareUuid:retained.hardwareUuid,nodeVersion:retained.nodeVersion,
  processIdentity:retained.processIdentity,ingressProcessIdentity:retained.ingressProcessIdentity,
  configurationVerified:retained.configurationVerified,apiOnly:retained.apiOnly,observedAt:retained.observedAt};
 equivalence.validateRetainedReceipt(receipt);
 const receipts=path.join(path.dirname(artifact),'retained-deployments');
 fs.mkdirSync(receipts,{recursive:true,mode:0o700});
 const stat=fs.lstatSync(receipts);
 if(!stat.isDirectory()||stat.isSymbolicLink()||fs.realpathSync(receipts)!==receipts||
    stat.uid!==process.getuid()||stat.mode&0o077)throw Error('Private Staging retention receipts required');
 const file=path.join(receipts,receipt.id+'.json'),fd=fs.openSync(file,'wx',0o600);
 try{fs.writeFileSync(fd,JSON.stringify(receipt,null,2)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
 console.log(JSON.stringify(receipt));
 console.log('Staging retained verified serving source '+receipt.servingSourceSha+
  '; requested '+receipt.requestedSourceSha+' has identical application output. No install or restart occurred.');
 return receipt;
}
async function deployClient({selected,receiver,serverRuntime},artifact,gateway){
 const source=JSON.parse(fs.readFileSync(path.join(artifact,'manifest.json'),'utf8'));
 const mode=gateway?' --api-only':'';
 const owner=require('node:crypto').randomUUID(),binding={version:1,owner,receiverHardwareUuid:receiver.hardwareUuid,sourceSha:source.sourceSha,artifactSha256:transfer.sha(fs.readFileSync(path.join(artifact,'manifest.json'))),producer:transfer.currentProducer(source.sourceSha)};
 const bindingHash=transfer.sha(JSON.stringify(binding));
 const archive=path.join(artifact,'../transfer.tar.gz');
 const intake='.aglit-ai/staging/incoming/transfers/'+owner,remoteIntake='"$HOME/'+intake+'"';
 let installStarted=false,uploadAdmitted=false,drainToken;
 try{
  recoverClosedFailures(selected,binding.producer);
  if(await retainEquivalentClient({selected,receiver},artifact,source,gateway))return;
  onTarget(selected,quote(selected.nodeBinary)+' -e '+quote(receiverScript('reserve',[binding])));
  uploadAdmitted=true;
  if(selected.mode==='local')fs.cpSync(artifact,path.join(os.homedir(),intake,'artifact'),{recursive:true});
  else{
   // One archive avoids a network round trip for every renderer asset.
   command('/usr/bin/tar',['-czf',archive,'-C',path.dirname(artifact),path.basename(artifact)]);
   if(selected.mode==='aglit-ssh'){
    await uploadPrivateArchive(selected,remoteIntake,archive);
    onTarget(selected,'cd '+remoteIntake+' && /usr/bin/tar -xzf transfer.tar.gz && /bin/rm transfer.tar.gz');
   }else{
    command('scp',['-B','-q',archive,selected.sshTarget+':'+intake+'/transfer.tar.gz'],'ignore',STAGING_ARTIFACT_UPLOAD_TIMEOUT_MS);
    onTarget(selected,'cd '+remoteIntake+' && /usr/bin/tar -xzf transfer.tar.gz && /bin/rm transfer.tar.gz');
   }
  }
  if(gateway){
   drainToken=gatewayControl(gateway,'--drain-client',selected.upstreamId);
   if(!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(drainToken))
    throw Error('Original gateway drain acknowledgment differs; no client restart was admitted');
   console.log('Staging API client drained; another healthy client remains admitted');
  }
  installStarted=true;
  try{
   const install=remoteIntake+'/artifact/install.cjs';
   if(selected.mode==='aglit-ssh'){
    // The installer restarts the service carrying its own SSH session. Keep
    // its lifetime and original log on the receiver and verify the receipt.
    const detached="const fs=require('node:fs'),path=require('node:path');"+
     "const [entry,owner,hash,mode]=process.argv.slice(1),root=path.dirname(path.dirname(entry));"+
     "const log=fs.openSync(path.join(root,'install.log'),'wx',0o600);"+
     "const child=require('node:child_process').spawn(process.execPath,[entry,owner,hash,...(mode?[mode]:[])],"+
     "{detached:true,stdio:['ignore',log,log]});fs.closeSync(log);"+
     "child.once('spawn',()=>child.unref());";
    onTarget(selected,quote(selected.nodeBinary)+' -e '+quote(detached)+' '+install+' '+quote(owner)+' '+quote(bindingHash)+mode);
    if(!await confirmInstallAfterDisconnect(selected,binding,bindingHash,serverRuntime,Boolean(gateway)))
     throw Error('The original detached Staging install is unconfirmed; inspect the receiver install log.');
   }else{
    const [exe,argv]=targetCommand(selected,quote(selected.nodeBinary)+' '+install+' '+quote(owner)+' '+quote(bindingHash)+mode);
    // npm alone has a ten-minute budget. Leave time for the audited package
    // comparison, auth probe and service cutover before closing the transport.
    command(exe,argv,'inherit',15*60*1000);
   }
  }catch(error){
   if(selected.mode!=='aglit-ssh'||error.exitCode!==255||!await confirmInstallAfterDisconnect(selected,binding,bindingHash,serverRuntime,Boolean(gateway)))throw error;
   console.log('Staging install confirmed from the original receiver receipt after SSH disconnected');
  }
  if(gateway)gatewayControl(gateway,'--resume-client',selected.upstreamId,drainToken);
 }catch(error){
  // A failed local copy does not establish that the remote writer has exited.
  // Fence late installer admission and retain custody until closure is proven.
  if(uploadAdmitted&&!installStarted){
   try{onTarget(selected,quote(selected.nodeBinary)+' -e '+quote(receiverScript('abortUpload',[owner,bindingHash])));}catch(recovery){error.message+='; transfer cleanup requires inspection: '+recovery.message;}
  }
  if(drainToken)error.message+='; gateway client drain retained for original-owner inspection';
  throw error;
 }finally{if(uploadAdmitted&&fs.existsSync(archive))fs.unlinkSync(archive);}
 console.log('Staging deployment submitted for '+source.sourceSha+' at '+ORIGIN+'; staging acceptance is pending');
}
module.exports={target,targets,validateTarget,preflight,quote,onTarget,receiverScript,readOnTarget,recoverTransfer};
if(require.main===module){const args=process.argv.slice(2);(async()=>{
 if(args.length===3&&args[0]==='--recover-transfer')return recoverTransfer(args[1],args[2]);
 if(args.every(arg=>['--prepared','--shared-open-orange','--check'].includes(arg))&&new Set(args).size===args.length)
  return deploy(args.includes('--prepared'),args.includes('--shared-open-orange'),args.includes('--check'));
 throw Error('Use deploy [--prepared] [--shared-open-orange] [--check] or --recover-transfer OWNER BINDING_SHA256');
})().catch(e=>{console.error(e.message);process.exitCode=1;});}
