#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawn,spawnSync,execFileSync}=require('node:child_process');
const {control}=require('./pipeline-guest-control.cjs');
const {maintenanceBundle}=require('./pipeline-maintenance-bundle.cjs');
const {digestPath}=require('./pipeline-artifacts.cjs');
const {readAdmittedRelease}=require('./pipeline-release-admission.cjs');
const {buildWorkspace}=require('./pipeline-build-workspace.cjs');
const {executeRuntimeJob,runtimeConfig}=require('./pipeline-runtime-release.cjs');
const configPath=process.env.AGLIT_PIPELINE_RUNNER_CONFIG;
if(!configPath)throw Error('Set AGLIT_PIPELINE_RUNNER_CONFIG to the operator-owned runner config');
const config=JSON.parse(fs.readFileSync(configPath,'utf8'));
if(!path.isAbsolute(config.repo)||!path.isAbsolute(config.stateDirectory)||!config.devices||typeof config.devices!=='object')throw Error('Invalid runner config');
if(config.preferDeltaTransfers!==undefined&&typeof config.preferDeltaTransfers!=='boolean')throw Error('Invalid delta transfer preference');
if(config.allowUnsignedWindows!==undefined&&typeof config.allowUnsignedWindows!=='boolean')throw Error('Invalid Windows installer signing policy');
if(config.buildDirectory!==undefined&&(typeof config.buildDirectory!=='string'||!path.isAbsolute(config.buildDirectory)))throw Error('Invalid build directory');
const buildMode=['build','listen-builds'].includes(process.argv[2]);
const listeningBuilds=process.argv[2]==='listen-builds';
const buildPlatform=process.platform==='darwin'&&process.arch==='arm64'?'mac':process.platform==='win32'&&process.arch==='x64'?'win':null;
const watching=process.argv[2]==='watch';
const inspecting=process.argv[2]==='inspect';
const credentialPath=buildMode?config.buildCredentialPath:config.commandCredentialPath;
const token=inspecting?'':(buildMode?process.env.PIPELINE_BUILD_TOKEN:process.env.PIPELINE_RUNNER_TOKEN)||(credentialPath&&fs.readFileSync(credentialPath,'utf8').trim());
if(!token&&!inspecting)throw Error('Pipeline credential is unavailable');
const endpoint='https://pipeline.aglit.ai/api/pipeline/runner';
const ingress=inspecting?'':config.ingressCredentialPath&&fs.readFileSync(config.ingressCredentialPath,'utf8').trim();
if(!inspecting&&!ingress)throw Error('Private pipeline ingress credential unavailable');
let runnerConnection;
let stopping=false;const ownedChildren=new Set(),idleWaiters=new Set();
process.on('SIGINT',stop);process.on('SIGTERM',stop);
function stop(){stopping=true;runnerConnection?.close();for(const resume of idleWaiters)resume();for(const child of ownedChildren)child.kill('SIGTERM');}
function pause(ms){
 if(stopping)return Promise.resolve();
 return new Promise(resolve=>{
  const resume=()=>{clearTimeout(timer);idleWaiters.delete(resume);resolve();};
  const timer=setTimeout(resume,ms);idleWaiters.add(resume);
 });
}
async function api(body){
 if(runnerConnection?.ready)return runnerConnection.request(body);
 const response=await fetch(endpoint,{method:'POST',headers:{Authorization:'Bearer '+token,'x-aglit-pipeline-ingress':ingress,'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(20000)});
 const data=await response.json();if(!response.ok){const error=Error(data.error||'Pipeline request failed');error.status=response.status;throw error;}return data;
}
function run(exe,args,options={}){
 return new Promise((resolve,reject)=>{
  if(stopping)return reject(Error('Runner stopped'));
  const env={...process.env,...options.env};delete env.PIPELINE_RUNNER_TOKEN;delete env.PIPELINE_BUILD_TOKEN;delete env.PIPELINE_GITHUB_TOKEN;
  if(options.input!==undefined&&(typeof options.input!=='string'||Buffer.byteLength(options.input)>128000))return reject(Error('Guest transport input exceeds limit'));
  const child=spawn(exe,args,{cwd:options.cwd||config.repo,env,stdio:options.capture?[options.input===undefined?'ignore':'pipe','pipe','pipe']:['inherit','inherit','pipe'],shell:false});ownedChildren.add(child);
  if(options.input!==undefined){child.stdin.on('error',()=>{});child.stdin.end(options.input);}
  let output='',diagnostic='',size=0,timedOut=false,killTimer;
  child.stderr.on('data',data=>{if(!options.capture)process.stderr.write(data);diagnostic=(diagnostic+data.toString().replace(/_x([0-9A-Fa-f]{4})_/g,(_,hex)=>String.fromCharCode(parseInt(hex,16)))).slice(-8000);});const timer=setTimeout(()=>{timedOut=true;child.kill('SIGTERM');killTimer=setTimeout(()=>child.kill('SIGKILL'),5000);},options.timeout||7200000);
  if(options.capture)child.stdout.on('data',data=>{size+=data.length;if(size>256000){child.kill();return;}output+=data;});
  child.on('error',error=>{clearTimeout(timer);clearTimeout(killTimer);ownedChildren.delete(child);reject(error);});
  child.on('exit',code=>{clearTimeout(timer);clearTimeout(killTimer);ownedChildren.delete(child);diagnostic+=(output||'').replace(/_x([0-9A-Fa-f]{4})_/g,(_,hex)=>String.fromCharCode(parseInt(hex,16)));code===0&&!timedOut&&size<=256000?resolve(output):reject(Error('Runner command failed ('+code+')'+(/Managed Mac\/Windows installation requires --managed-release-archive/.test(diagnostic)?' — standard release archive required':/Managed extension versioning requires complete Git history/.test(diagnostic)?' — complete Git history required':/Insufficient disk headroom/.test(diagnostic)?' — insufficient disk headroom':/browser-profile-tool\.ts.*(?:Cannot find module|unresolved)|Cannot find module.*(?:agent-management-service|codex-browser-registry-service)/s.test(diagnostic)?' — frozen source import failure':/Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED/.test(diagnostic)?' — registered host key verification failed':/Permission denied/.test(diagnostic)?' — SSH authentication failed':/Could not resolve hostname/.test(diagnostic)?' — registered guest address unavailable':/Argument list too long|File name too long/.test(diagnostic)?' — transport command exceeded size limit':/Supervisor inventory failed: 404/.test(diagnostic)?' — supervisor inventory endpoint unavailable':/Device identity mismatch/.test(diagnostic)?' — device identity mismatch':/Get-Command|node.exe.*not recognized|Packaged guest Node runtime unavailable/.test(diagnostic)?' — guest Node executable unavailable':/Guest device binding mismatch/.test(diagnostic)?' — supervisor device binding mismatch':/Guest pipeline control failed/.test(diagnostic)?' — guest control execution failed':/Supervisor [a-z/0-9._-]+ failed: [0-9]{3}/.test(diagnostic)?' — supervisor request failed':/ParserError|Unexpected token/.test(diagnostic)?' — guest transport syntax failed':/NativeCommandError/.test(diagnostic)?' — guest runtime command failed':/Cannot bind|Cannot convert/.test(diagnostic)?' — guest transport argument failed':'')));});
 });
}
function trustedDevices(){
 const registry=JSON.parse(fs.readFileSync(path.join(config.repo,'packages/public-api/src/worker/managed-device-registry.json'),'utf8'));
 const workspaces=JSON.parse(fs.readFileSync(path.join(config.repo,'packages/public-api/src/worker/generated-enterprise-workspaces.json'),'utf8'));
 const teams=workspaces.workspaces.filter(w=>w.companyId==='aglit.ai').flatMap(w=>w.employeeTeams||[]).filter(t=>['aglit-squad','demo-team'].includes(t.id));
 if(teams.length!==2||new Set(teams.map(t=>t.id)).size!==2)throw Error('Team catalog mismatch');
 const result={};for(const id of teams.flatMap(t=>[t.managerDeviceId,...t.icDeviceIds])){
  const matches=registry.filter(d=>d.deviceId===id&&d.rolloutEnabled===true&&d.runtimeTarget!=='host');
  if(matches.length!==1||!matches[0].dns||!matches[0].deviceIdentity?.publicKeyFingerprint)throw Error('Managed device binding missing');
  const registered=matches[0],connection=(watching||inspecting?config.inventoryDevices?.[id]:undefined)||config.devices[id];
  if(connection&&(connection.physicalHost!==(registered.rolloutHostDns||registered.dns)||!connection.nodeExecutable||['tart','hyper-v'].includes(connection.transport)&&((connection.transport==='tart'?registered.platform!=='mac':registered.platform!=='win')||connection.vmName!==registered.vmName)||!['tart','hyper-v'].includes(connection.transport)&&(!connection.guestDns||connection.guestDns===(registered.rolloutHostDns||registered.dns))))throw Error('Runner connection does not match original registered host for '+id);
  result[id]={...registered,connection};
 }return result;
}
async function deviceInventory(id,job){
 const device=trustedDevices()[id];if(!device?.connection)throw Error('Guest control is not configured for '+id);
 const input={action:job?.action==='runtime-update'?'runtime-update':job?.action==='maintenance'?'maintenance':job?.action==='maintenance-status'?'maintenance-status':job?.action==='metrics'?'metrics':job?.action==='rollback'?'rollback':job?.action==='sanity'?'sanity':job?.action==='permission-reset'?'permission-reset':job?.action==='reconcile'&&job.verifyLegacyController?'verify-legacy-controller':'inventory',deviceId:id,fingerprint:device.deviceIdentity.publicKeyFingerprint,
  ...(['maintenance','maintenance-status'].includes(job?.action)?{jobId:job.id}:{}),
  ...(job?.action==='maintenance'?{buildsOnly:!job.workflowForDeploy,maintenanceBundle:maintenanceBundle(config.repo)}:{}),
  ...(job?.action==='runtime-update'?{runtimeRelease:job.runtimeRelease,generationId:job.generationId}:{}),
  ...(job?.action==='permission-reset'?{expectedActiveGenerationId:job.expectedActiveGenerationId}:{}),
  ...(job?.action==='rollback'?{generationId:job.generationId,expectedActiveGenerationId:job.expectedActiveGenerationId,force:job.force===true}:{})};
 const safeGuestErrors=['Existing cleanup run is paused; preserve it','Existing cleanup owner is unconfirmed; preserve it','Existing cleanup run is busy or unconfirmed','Existing cleanup session is unavailable; preserve the run','Build cleanup follow-up was not confirmed','Existing cleanup tools changed','Unsafe cleanup tools directory','Pipeline cleanup task is paused, changed or outside this device'];
 const script='('+control.toString()+')('+JSON.stringify(input)+').then(r=>process.stdout.write(JSON.stringify(r))).catch(error=>{const message=String(error.message);process.stderr.write(('+JSON.stringify(safeGuestErrors)+').includes(message)||/^(Device identity mismatch|Guest SDK credential unavailable|SDK control must remain loopback|Supervisor [a-z/0-9._-]+ failed: [0-9]{3}|Guest device binding mismatch)$/.test(message)?message:"Guest pipeline control failed");process.exitCode=1;})';
 const encoded=Buffer.from(script).toString('base64');
 const evalScript='eval(Buffer.from("'+encoded+'","base64").toString())';
 const exe=device.connection.nodeExecutable;
 let command,transportInput;
 if(device.platform==='win'){
  if(!/^[A-Za-z]:\\[^\r\n]*\.exe$/.test(exe))throw Error('Invalid Windows node executable');
  const ps='& '+"'"+exe.replace(/'/g,"''")+"' -e '"+evalScript.replace(/'/g,"''")+"'";
  command='powershell.exe -NoProfile -NonInteractive -EncodedCommand '+Buffer.from(ps,'utf16le').toString('base64');
 }else{
  if(!/^\/[A-Za-z0-9/._ -]+$/.test(exe))throw Error('Invalid guest node executable');
  const quote=s=>"'"+s.replace(/'/g,"'\\''")+"'";command=quote(exe)+' -e '+quote(evalScript);
 }
 if(device.connection.transport==='local'){
  const localAgle=id==='6274c588cc041450'&&device.platform==='mac'&&device.connection.guestDns==='agle.tailnet.ts.net';
  // The native Windows builder observes its own runtime after sealing a build.
  // Original-host binding is checked by trustedDevices; control still verifies
  // the assigned guest's private-key fingerprint and authenticates local SDK IPC.
  const localEglitBuild=buildMode&&buildPlatform==='win'&&id==='ecc0ab8810cb1ebf'&&
   device.platform==='win'&&device.connection.guestDns==='eglit.tailnet.ts.net'&&
   device.connection.physicalHost==='allens-windows.tailnet.ts.net'&&
   ['inventory','metrics'].includes(input.action);
  if(!localAgle&&!localEglitBuild)throw Error('Local control is restricted to registered native builder scope');
  const result=await control(input);if(result.deviceId!==id)throw Error('Device result mismatch');return verifyPublicAlias(id,result);
 }
 if(device.connection.transport==='hyper-v'){
  const probe=fs.readFileSync(path.join(config.repo,'scripts/deploy/probe-managed-windows-guest.ps1'),'utf8').split('if ($CandidateReadiness)')[0];
  if(!probe.includes('$PipelineControlBase64'))throw Error('Hyper-V pipeline transport unavailable');
  if(!/^[A-Za-z0-9._-]+$/.test(device.connection.vmName))throw Error('Invalid registered VM name');
  const innerCompressed=require('node:zlib').gzipSync(Buffer.from(script,'utf8')).toString('base64');
  const transportEncoded=Buffer.from("eval(require('node:zlib').gunzipSync(Buffer.from('"+innerCompressed+"','base64')).toString())").toString('base64');
  const hostScript='& { '+probe+' } -VmName '+"'"+device.connection.vmName+"' -GuestUser 'User' -ManagedInstallConfigPath (Join-Path $env:USERPROFILE 'managed-install-config.json') -ExpectedDeviceId '"+id+"' -PipelineControlBase64 '"+transportEncoded+"'";
  // Carry trusted code on encrypted SSH stdin. Putting the growing native
  // control service in argv exceeded Windows' shell limit before execution.
  const bootstrap='& ([scriptblock]::Create([Console]::In.ReadToEnd()))';
  command='powershell.exe -NoProfile -NonInteractive -EncodedCommand '+Buffer.from(bootstrap,'utf16le').toString('base64');
  transportInput=hostScript+'\n';
 }
 if(device.connection.transport==='tart'){
  const quote=s=>"'"+s.replace(/'/g,"'\\''")+"'";
  const guestCommand='env ELECTRON_RUN_AS_NODE=1 '+command;
  // Use the canonical vmnet SSH path: Tart's vsock can fail while the guest
  // and its supervisor remain healthy. Resolve only the registered VM on its
  // original host, retain SSH host-key checks and the guest device-key gate.
  const hostControl=`import ipaddress, shutil, subprocess, sys
tart = shutil.which('tart')
if not tart:
    raise SystemExit('Registered Tart executable unavailable')
result = subprocess.run([tart, 'ip', sys.argv[1]], capture_output=True, text=True, timeout=8, check=True)
address = ipaddress.ip_address(result.stdout.strip())
if address.version != 4 or not address.is_private:
    raise SystemExit('Registered guest address unavailable')
raise SystemExit(subprocess.run(['ssh', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=4', 'admin@'+str(address), '/bin/sh -lc '+sys.argv[2]]).returncode)
`;
  command='PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin" "$HOME/.local/bin/python3" -c '+quote(hostControl)+' '+quote(device.connection.vmName)+' '+quote(quote(guestCommand));
 }
 const destination=(device.connection.sshUser?device.connection.sshUser+'@':'')+(['tart','hyper-v'].includes(device.connection.transport)?device.connection.physicalHost:device.connection.guestDns);
 if(!/^[A-Za-z0-9@._-]+$/.test(destination)||destination.startsWith('-'))throw Error('Invalid SSH destination');
 const text=await run('ssh',['-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=10',destination,command],{capture:true,input:transportInput,timeout:input.action==='runtime-update'?1260000:['rollback','maintenance'].includes(input.action)?240000:45000});
 if(!text.trim())throw Error('Guest transport returned no control result');
 let result;try{result=JSON.parse(text);}catch{throw Error('Guest transport returned an invalid control result');}
 if(result.deviceId!==id)throw Error('Device result mismatch');return verifyPublicAlias(id,result);
}
async function verifyPublicAlias(deviceId,result){
 const source=result?.health;if(!source||typeof source!=='object')return result;
 const health={...source,publicAliasCheckedAt:null,publicAliasHealthy:null,publicAliasGenerationId:null};
 const generation=health.activeGenerationId;
 if(health.supervisorReachable&&generation&&health.generationId===generation&&health.mainHealthy===true&&health.remoteHealthy===true&&Number.isSafeInteger(health.healthCheckedAt)&&Date.now()-health.healthCheckedAt<=120000){
  try{
   const response=await fetch('https://'+deviceId+'-api.aglit.ai/remote-access/api/health',{headers:{Accept:'application/json',Connection:'close'},signal:AbortSignal.timeout(7000)});
   health.publicAliasCheckedAt=Date.now();health.publicAliasHealthy=false;
   const value=await response.json(),upstream=value?.upstreamHealth&&typeof value.upstreamHealth==='object'?value.upstreamHealth:value;
   const generationHealth=value?.generationHealth&&typeof value.generationHealth==='object'?value.generationHealth:null;
   const runtime=upstream?.runtime&&typeof upstream.runtime==='object'?upstream.runtime:value?.runtime;
   const aliasGeneration=value?.activeGenerationId||upstream?.activeGenerationId||value?.generationId||upstream?.generationId||null;
   const statusOk=value?.status==='ok'&&(!upstream||upstream.status===undefined||upstream.status==='ok');
   const supervisorOk=value?.server==='deploy-supervisor'&&generationHealth?.remoteOk===true&&generationHealth?.mainGenerationId===generation&&generationHealth?.remoteGenerationId===generation&&aliasGeneration===generation;
   const directOk=value?.server!=='deploy-supervisor'&&statusOk&&(value?.generationId===generation||upstream?.generationId===generation);
   const deviceOk=!runtime?.deviceId||runtime.deviceId===deviceId;
   health.publicAliasGenerationId=typeof aliasGeneration==='string'&&/^[A-Za-z0-9._-]{1,128}$/.test(aliasGeneration)?aliasGeneration:null;
   health.publicAliasHealthy=response.ok&&deviceOk&&(supervisorOk||directOk);
  }catch{
   // A completed HTTP failure is unhealthy; a transport timeout remains unknown.
  }
 }
 const internalFresh=Number.isSafeInteger(health.healthCheckedAt)&&health.healthCheckedAt<=Date.now()&&Date.now()-health.healthCheckedAt<=120000;
 const publicFresh=Number.isSafeInteger(health.publicAliasCheckedAt)&&health.publicAliasCheckedAt<=Date.now()&&Date.now()-health.publicAliasCheckedAt<=120000;
 if(health.mainHealthy===false){health.state='unhealthy';health.reason='main-unhealthy';}
 else if(health.remoteHealthy===false){health.state='unhealthy';health.reason='remote-unhealthy';}
 else if(publicFresh&&health.publicAliasHealthy===false){health.state='unhealthy';health.reason='public-alias-unhealthy';}
 else if(publicFresh&&health.publicAliasHealthy===true&&health.publicAliasGenerationId!==generation){health.state='unhealthy';health.reason='public-alias-generation-mismatch';}
 else if(health.supervisorReachable&&generation&&health.generationId===generation&&internalFresh&&health.mainHealthy===true&&health.remoteHealthy===true&&publicFresh&&health.publicAliasHealthy===true&&health.publicAliasGenerationId===generation){health.state='healthy';health.reason='none';}
 else{health.state=generation?'unknown':'starting';health.reason=generation?(publicFresh?'health-stale':'public-alias-probe-failed'):'no-serving-generation';}
 return {...result,health};
}
function observationReason(error){
 const message=String(error.message||'');
 if(message.includes('not configured'))return 'collector-not-configured';
 if(message.includes('inventory endpoint unavailable'))return 'inventory-endpoint-missing';
 if(message.includes('host key verification'))return 'host-key-rejected';
 if(message.includes('SSH authentication'))return 'ssh-authentication-failed';
 if(message.includes('identity mismatch')||message.includes('binding mismatch'))return 'device-identity-mismatch';
 if(message.includes('timed out')||message.includes('timeout')||message.includes('Runner command failed (null)'))return 'transport-timeout';
 return 'guest-control-failed';
}
async function observeDevice(id){
 let inventory,reason='none';
 try{inventory=await deviceInventory(id);}catch(error){reason=observationReason(error);}
 const observation={deviceId:id,checkedAt:Date.now(),status:inventory?'available':reason==='collector-not-configured'?'not-configured':'unavailable',reason};
 if(!inventory&&reason!=='collector-not-configured'){
  try{const sample=await deviceInventory(id,{action:'metrics'});if(sample.deviceId===id){if(sample.computerMetrics)observation.computerMetrics=sample.computerMetrics;if(sample.health)observation.health=sample.health;}}
  catch{ /* Capacity unavailable never becomes a fabricated runtime inventory. */ }
 }

 await api({action:'observe',results:inventory?[inventory]:[],observations:[observation]});
 if(!inventory)console.error('Inventory '+observation.status+' for '+id+' — '+reason);
 return inventory;
}
async function observeMaintenance(probe=deviceInventory){
 const {jobs}=await api({action:'maintenance-pending'});
 if(!Array.isArray(jobs)||jobs.length>20)throw Error('Invalid pending cleanup list');
 const devices=trustedDevices();
 for(const job of jobs){
  if(stopping)break;
  if(!job||typeof job.id!=='string'||! /^[A-Za-z0-9._-]{1,128}$/.test(job.id)||!Array.isArray(job.deviceIds)||job.deviceIds.length>20||new Set(job.deviceIds).size!==job.deviceIds.length||job.deviceIds.some(id=>!devices[id]||!job.maintenance?.[id]))throw Error('Invalid pending cleanup binding');
  const outcomes=await Promise.allSettled(job.deviceIds.map(id=>probe(id,{action:'maintenance-status',id:job.id})));
  const completions=[];
  for(let i=0;i<outcomes.length;i++){
   const outcome=outcomes[i],receipt=job.maintenance[job.deviceIds[i]];
   if(outcome.status==='rejected'){console.error('Cleanup completion unavailable for '+job.deviceIds[i]);continue;}
   const result=outcome.value;
   if(result.deviceId!==job.deviceIds[i]||result.taskId!==receipt.taskId||result.runId!==receipt.runId)throw Error('Cleanup completion does not match its launch receipt');
   completions.push(result);
  }
  if(completions.length)await api({action:'maintenance-observe',jobId:job.id,completions});
 }
}
async function watchDevices(){
 const deviceIds=Object.keys(trustedDevices());
 const queues=new Map(deviceIds.map(id=>[id,Promise.resolve()]));
 // Inventory and cleanup completion share one probe slot per registered device.
 // A slow device or cleanup batch cannot delay another device's next observation.
 const probe=async(id,action)=>{
  if(!queues.has(id))throw Error('Restart inventory runner after changing the device catalog');
  const pending=queues.get(id).then(()=>{if(stopping)throw Error('Runner stopped');return action();});
  queues.set(id,pending.then(()=>undefined,()=>undefined));
  return pending;
 };
 const repeat=async(action,describeError)=>{
  while(!stopping){
   try{await action();}catch(error){if(!stopping)console.error(describeError(error));}
   if(process.argv.includes('--once'))break;
   await pause(30000);
  }
 };
 await Promise.all([
  ...deviceIds.map(id=>repeat(()=>probe(id,()=>observeDevice(id)),()=> 'Inventory publication unavailable')),
  repeat(()=>observeMaintenance((id,job)=>probe(id,()=>deviceInventory(id,job))),error=>'Cleanup completion observation unavailable'+(error.status?' ('+error.status+')':'')),
 ]);
}
function git(args){return execFileSync('git',args,{cwd:config.repo,encoding:'utf8',maxBuffer:2000000}).trim();}
const EMERGENCY_BUILD_FLOOR_BYTES=16*1024**3;
const AGLE_DEVICE_ID='6274c588cc041450';
const EMERGENCY_GRANT_FIELDS=['jobId','sha','deviceId','expiresAt','operator','reason'];
function strictFields(value,fields){return Boolean(value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===fields.length&&Object.keys(value).every(key=>fields.includes(key)));}
function atomicPrivateJson(file,value){
 const temp=file+'.'+process.pid+'.'+crypto.randomBytes(6).toString('hex')+'.tmp';
 const fd=fs.openSync(temp,'wx',0o600);
 try{fs.writeFileSync(fd,JSON.stringify(value)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
 fs.renameSync(temp,file);
}
function consumeEmergencyBuildCapacityGrant(job,workspace){
 // Operator-owned, one-use file read at claim time so a live listener needs no restart:
 // {jobId,sha,deviceId,expiresAt,operator,reason}. The exact job and SHA are mandatory.
 const grantPath=path.join(config.stateDirectory,'emergency-build-capacity-override.json');
 if(!fs.existsSync(grantPath))return null;
 const stateStat=fs.lstatSync(config.stateDirectory);
 if(!stateStat.isDirectory()||stateStat.isSymbolicLink()||fs.realpathSync(config.stateDirectory)!==path.resolve(config.stateDirectory))throw Error('Pipeline state directory is not a canonical directory');
 const grantStat=fs.lstatSync(grantPath);
 if(!grantStat.isFile()||grantStat.isSymbolicLink()||(grantStat.mode&0o077)!==0)throw Error('Emergency capacity grant must be a private regular file');
 const descriptor=fs.openSync(grantPath,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 let grant;
 try{grant=JSON.parse(fs.readFileSync(descriptor,'utf8'));}finally{fs.closeSync(descriptor);}
 if(!strictFields(grant,EMERGENCY_GRANT_FIELDS)||typeof grant.jobId!=='string'||!/^[A-Za-z0-9._-]{1,128}$/.test(grant.jobId)||typeof grant.sha!=='string'||!/^[a-f0-9]{40}$/.test(grant.sha)||typeof grant.deviceId!=='string'||!/^[a-f0-9]{16}$/.test(grant.deviceId)||!Number.isSafeInteger(grant.expiresAt)||typeof grant.operator!=='string'||!grant.operator.trim()||grant.operator.length>160||typeof grant.reason!=='string'||!grant.reason.trim()||grant.reason.length>500)throw Error('Invalid emergency capacity grant');
 if(grant.jobId!==job.id)return null;
 if(job.action!=='build'||job.sha!==grant.sha||job.deviceIds.length!==1||job.deviceIds[0]!==AGLE_DEVICE_ID||grant.deviceId!==AGLE_DEVICE_ID||String(job.actor).trim().toLowerCase()!==grant.operator.trim().toLowerCase())throw Error('Emergency capacity grant does not match the exact Pipeline job, SHA, Agle device and operator');
 const now=Date.now();
 if(grant.expiresAt<=now||grant.expiresAt>now+60*60*1000)throw Error('Emergency capacity grant is expired or exceeds the one-hour window');
 const ledgerDirectory=path.join(config.stateDirectory,'emergency-build-capacity-overrides');
 if(!fs.existsSync(ledgerDirectory)){try{fs.mkdirSync(ledgerDirectory,{recursive:false,mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}}
 const directoryStat=fs.lstatSync(ledgerDirectory);
 if(!directoryStat.isDirectory()||directoryStat.isSymbolicLink()||(directoryStat.mode&0o077)!==0)throw Error('Emergency capacity ledger must be private');
 const ledgerPath=path.join(ledgerDirectory,crypto.createHash('sha256').update(job.id+'\n'+job.sha).digest('hex')+'.json');
 const consumedAt=Date.now();
 const audit={...grant,floorBytes:EMERGENCY_BUILD_FLOOR_BYTES,consumedAt};
 const ledgerFd=fs.openSync(ledgerPath,'wx',0o600);
 try{fs.writeFileSync(ledgerFd,JSON.stringify(audit)+'\n');fs.fsyncSync(ledgerFd);}finally{fs.closeSync(ledgerFd);}
 fs.unlinkSync(grantPath);
 const manifest=JSON.parse(fs.readFileSync(workspace.manifest,'utf8'));
 if(manifest.jobId!==job.id||manifest.source!==job.sha||manifest.state!=='preparing'||manifest.emergencyBuildCapacityOverride)throw Error('Emergency capacity grant cannot be attached to this build manifest');
 manifest.emergencyBuildCapacityOverride={...audit,checks:[]};
 atomicPrivateJson(workspace.manifest,manifest);
 const safeAudit={jobId:job.id,sha:job.sha,deviceId:AGLE_DEVICE_ID,operator:grant.operator,reason:grant.reason,expiresAt:grant.expiresAt,consumedAt,floorGiB:16};
 console.log('PIPELINE_EMERGENCY_BUILD_CAPACITY_OVERRIDE '+JSON.stringify(safeAudit));
 return {audit,ledgerPath};
}
function removeAdmittedBuildOutputs(workspace,job,binding){
 // Admission already verified the retained archive. Only this owning build's
 // reproducible installer staging is disposable; source/manifest/archive stay.
 const expected=buildWorkspace(config,job.id);
 const payload=path.join(config.stateDirectory,'candidates',job.id,'payload');
 const receiptPath=path.join(payload,'receipt.json');
 const admissionRoot=path.join(config.stateDirectory,'admitted-releases',job.id);
 const insideOutputs=target=>{const relative=path.relative(workspace.outputs,target);return relative===''||relative!=='..'&&!relative.startsWith('..'+path.sep)&&!path.isAbsolute(relative);};
 if(workspace.root!==expected.root||workspace.outputs!==expected.outputs||workspace.manifest!==expected.manifest||
    path.dirname(workspace.outputs)!==workspace.root||!fs.existsSync(workspace.outputs))
  throw Error('Build output cleanup path mismatch');
 for(const directory of [workspace.root,workspace.outputs,payload]){
  const stat=fs.lstatSync(directory);
  if(!stat.isDirectory()||stat.isSymbolicLink()||fs.realpathSync(directory)!==directory)
   throw Error('Build output cleanup path is not a private directory');
 }
 const readBounded=(filename,limit)=>{
  const stat=fs.lstatSync(filename);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size<1||stat.size>limit)
   throw Error('Build cleanup binding is not a bounded receipt');
  return fs.readFileSync(filename);
 };
 const manifest=JSON.parse(readBounded(workspace.manifest,8192));
 const receiptBytes=readBounded(receiptPath,1024*1024),receipt=JSON.parse(receiptBytes);
 if(manifest.jobId!==job.id||manifest.source!==job.sha||manifest.state!=='admitted'||
    manifest.outputs!==workspace.outputs||manifest.retainedCandidate!==payload||
    receipt.version!==2||receipt.sha!==job.sha||!binding||
    crypto.createHash('sha256').update(receiptBytes).digest('hex')!==binding.receiptDigest||
    binding.admission.source!==job.sha||binding.admission.parentReceiptDigest!==binding.receiptDigest||
    !['mac','win'].includes(binding.admission.platform)||
    binding.admission.archive!==path.join(admissionRoot,binding.admission.platform,'release.zip')||
    receipt.payloads?.[binding.admission.platform]?.sha256!==binding.admission.sha256||
    insideOutputs(receiptPath)||insideOutputs(binding.admission.archive))
  throw Error('Build output cleanup artifact binding mismatch');
 const diskFree=()=>{const disk=fs.statfsSync(workspace.root);return disk.bavail*disk.bsize;};
 const record={version:1,jobId:job.id,source:job.sha,outputs:workspace.outputs,
  receiptDigest:binding.receiptDigest,admittedArchive:binding.admission.archive,
  action:'preserved',checkedAt:Date.now(),freeBytesBefore:diskFree(),freeBytesAfter:null,netFreeBytes:null};
 const ledger=path.join(workspace.root,'build-output-retention.json');
 const save=()=>{const temporary=ledger+'.'+process.pid+'.tmp';fs.writeFileSync(temporary,JSON.stringify(record)+'\n',{flag:'wx',mode:0o600});fs.renameSync(temporary,ledger);};
 save();
 try{
  // Inventory failures protect output but do not invalidate an admitted archive.
  let references;
  if(process.platform!=='darwin')record.reason='native-output-reference-guard-unavailable';
  else{
   const inventories=[['/bin/ps',['-axo','args=']],['/usr/sbin/lsof',['-nP','-Fpn']]].map(([exe,args])=>spawnSync(exe,args,{encoding:'utf8',timeout:10000,maxBuffer:16*1024*1024}));
   if(inventories.some(result=>result.error||result.status!==0||result.stderr.trim()))record.reason='native-output-reference-inventory-incomplete';
   else references=inventories.map(result=>result.stdout).join('\n');
  }
  if(references?.includes(workspace.outputs))record.reason='live-output-reference';
  if(!record.reason){
   // Recheck exact directory and immutable receipt after native observation.
   if(!fs.readFileSync(receiptPath).equals(receiptBytes)||fs.lstatSync(workspace.outputs).isSymbolicLink()||fs.realpathSync(workspace.outputs)!==workspace.outputs)
    throw Error('Candidate changed during output cleanup');
   fs.rmSync(workspace.outputs,{recursive:true});record.action='removed';
  }
 }finally{record.freeBytesAfter=diskFree();record.netFreeBytes=record.freeBytesAfter-record.freeBytesBefore;save();}
 console.log(JSON.stringify(record));
}

async function candidate(job){
 const releaseId=job.action==='build'?job.id:job.releaseId;
 if(!/^[A-Za-z0-9._-]+$/.test(releaseId)||! /^[a-f0-9]{40}$/.test(job.sha))throw Error('Invalid candidate');
 const dir=path.join(config.stateDirectory,'candidates',releaseId),workspace=buildWorkspace(config,releaseId),legacySource=path.join(dir,'source'),payload=path.join(dir,'payload');
 if(fs.existsSync(workspace.source)&&fs.existsSync(legacySource))throw Error('Ambiguous candidate source; preserve both for inspection');
 const source=job.action==='build'||fs.existsSync(workspace.source)?workspace.source:legacySource;
 if(job.action==='build'){
  await run('git',['fetch','origin','master']);
  git(['merge-base','--is-ancestor',job.sha,'origin/master']);
  const helper=path.join(config.repo,'scripts/dev/create-task-worktree.py');
  fs.mkdirSync(dir,{recursive:true});fs.mkdirSync(workspace.root,{recursive:true,mode:0o700});
  fs.writeFileSync(workspace.manifest,JSON.stringify({version:1,jobId:job.id,source:job.sha,state:'preparing',outputs:workspace.outputs,retainedCandidate:payload,createdAt:Date.now()})+'\n',{flag:'wx',mode:0o600});
  await run('python3',[helper,source,'--branch','codex/pipeline-candidate-'+releaseId,'--base',job.sha,'--include','packages','--include','scripts','--include','patches']);
 }
 if(!fs.existsSync(path.join(source,'scripts/deploy/pipeline-artifacts.cjs')))throw Error('Candidate predates pipeline artifact support');
 const receipt=path.join(payload,'receipt.json');
 if(job.action!=='build'&&(!fs.existsSync(receipt)||crypto.createHash('sha256').update(fs.readFileSync(receipt)).digest('hex')!==job.receiptDigest))throw Error('Candidate receipt mismatch');
 return {source,payload,receipt,workspace};
}
function admittedArchive(job,platform){
 return readAdmittedRelease({stateDirectory:config.stateDirectory,releaseId:job.releaseId,platform,source:job.sha,parentReceiptDigest:job.receiptDigest,allowUnsignedWindows:platform==='win'&&config.allowUnsignedWindows===true});
}
function runnerOperationState(targetJobId,targetAction){
 try{
  const processes=execFileSync('/bin/ps',['-axo','pid=,args='],{encoding:'utf8',timeout:5000,maxBuffer:4000000});
  const orphanCwd=targetAction==='build'?execFileSync('/usr/sbin/lsof',['-a','-d','cwd','-Fpn'],{encoding:'utf8',timeout:10000,maxBuffer:4000000}).split('\n').some(line=>line.startsWith('n'+path.join(config.stateDirectory,'candidates',targetJobId)+path.sep)):false;
  return orphanCwd||processes.split('\n').some(line=>{
   const match=line.match(/^\s*(\d+)\s+(.*)$/);if(!match||Number(match[1])===process.pid)return false;
   const command=match[2];
   if(targetAction==='build')return command.includes('pipeline-build-'+targetJobId)||command.includes('pipeline-dependencies-'+targetJobId)||command.includes('/candidates/'+targetJobId+'/')||command.includes('packages/desktop-app/scripts/deploy.js')&&command.includes('--build-only');
   return command.includes('pipeline-deploy-'+targetJobId) ||
    (/\b(?:deploy-remote-(?:mac|windows)|deploy-managed-(?:mac|windows))\b/.test(command)) ||
    (command.includes('packages/desktop-app/scripts/deploy.js')&&!command.includes('--build-only')&&!command.includes('--managed-public-api-only'));
  })?'active':'idle';
 }catch{return 'unknown';}
}
async function execute(job){
 let lostLease=false,heartbeatPending=false,executionFinished=false,lastConfirmedLease=Date.now();
 const heartbeat=setInterval(async()=>{
  if(heartbeatPending)return;heartbeatPending=true;
  const sentAt=Date.now();
  try{await api({action:job.action==='resource-release'?'authorize':'heartbeat',jobId:job.id,lease:job.lease});lastConfirmedLease=sentAt;}
  catch(error){
   if(executionFinished)return;
   // Retry transient transport errors within the confirmed lease; never run beyond it.
   if([401,403,409].includes(error.status)||Date.now()-lastConfirmedLease>=65000){lostLease=true;stop();}
   else console.error('Heartbeat temporarily unavailable; retrying within the runner lease');
  }finally{heartbeatPending=false;}
 },15000);
 const leaseDeadline=setInterval(()=>{if(Date.now()-lastConfirmedLease>=60000){lostLease=true;stop();}},5000);
 const results=[],maintenance=[];
 const authorize=async()=>{if(lostLease||stopping)throw Error('Runner lease lost');await api({action:'authorize',jobId:job.id,lease:job.lease});};
 try{
  if(job.action==='reconcile'&&job.reconciliationTargetAction==='resource-release'){
   if(buildPlatform!=='mac')throw Error('Resource inspection requires the native Mac build listener');
   await authorize();
   const raw=await run(process.execPath,[path.join(__dirname,'pipeline-resource-recovery.cjs')],{capture:true,input:JSON.stringify(job),timeout:60000});
   const reconciliation=JSON.parse(raw);
   await api({action:'complete',jobId:job.id,lease:job.lease,success:true,results:[],reconciliation});
   return;
  }
  if(job.action==='resource-release'){
   if(buildPlatform!=='mac'||job.deviceIds.length||!/^[a-f0-9]{40}$/.test(job.sha)||!['public-worker','testflight','google-play'].includes(job.resourceId))throw Error('Invalid native resource release');
   await authorize();
   await run('git',['fetch','origin','master']);git(['merge-base','--is-ancestor',job.sha,'origin/master']);
   const workspace=buildWorkspace(config,job.id);fs.mkdirSync(workspace.root,{recursive:true,mode:0o700});
   await run('python3',[path.join(config.repo,'scripts/dev/create-task-worktree.py'),workspace.source,'--branch','codex/pipeline-resource-'+job.id,'--base',job.sha,'--include','packages','--include','scripts','--include','patches']);
   const authorization=path.join(workspace.root,'release-authorization.json');
   fs.writeFileSync(authorization,JSON.stringify({jobId:job.id,lease:job.lease,configPath}),{flag:'wx',mode:0o600});
   fs.mkdirSync(workspace.outputs,{mode:0o700});
   const env={AGLIT_DEPLOY_CONFIG_ROOT:config.operatorConfigRoot||config.repo,AGLIT_DEPLOY_SOURCE_REVISION:job.sha,AGLIT_DEPLOY_WORK_DIR:workspace.cache,AGLIT_PIPELINE_RESOURCE_JOB_ID:job.id,AGLIT_PIPELINE_RELEASE_AUTHORIZATION:authorization};
   try{
    await run(process.execPath,['scripts/deploy/with-heavy-deploy-lease.js','--label','pipeline-resource-'+job.id,'--wait-ms','7200000','--',process.execPath,'scripts/deploy/pipeline-resource-release.cjs',job.resourceId,workspace.outputs],{cwd:workspace.source,env});
    await authorize();
    const receiptFile=path.join(workspace.outputs,'resource-receipt.json'),receipt=JSON.parse(fs.readFileSync(receiptFile,'utf8'));
    if(receipt.jobId!==job.id||receipt.sha!==job.sha||receipt.resourceId!==job.resourceId)throw Error('Resource receipt does not match the queued source');
    const resourceReceipt={jobId:job.id,sha:job.sha,resourceId:job.resourceId,receiptDigest:crypto.createHash('sha256').update(fs.readFileSync(receiptFile)).digest('hex'),verifiedAt:Date.now(),evidence:receipt.evidence};
    await api({action:'complete',jobId:job.id,lease:job.lease,success:true,resourceReceipt});
   }finally{fs.rmSync(authorization,{force:true});}
   return;
  }
  const registered=trustedDevices();if(job.deviceIds.some(id=>!registered[id]))throw Error('Job targets differ from trusted registry');
  if(job.action==='maintenance'){
   if(job.deviceIds.length!==1)throw Error('Maintenance requires one explicit registered device');
   await authorize();
   const receipt=await deviceInventory(job.deviceIds[0],job);
   const fields=['deviceId','taskId','runId','sessionId','requestedAt','state','diskFreeBytesBefore','minimumFreeBytes'];
   if(!receipt||Object.keys(receipt).some(key=>!fields.includes(key))||receipt.deviceId!==job.deviceIds[0]||receipt.state!=='requested'||receipt.minimumFreeBytes!==50000000000||!Number.isSafeInteger(receipt.requestedAt)||receipt.requestedAt<job.createdAt-120000||receipt.requestedAt>Date.now()+120000||!(receipt.diskFreeBytesBefore===null||Number.isSafeInteger(receipt.diskFreeBytesBefore)&&receipt.diskFreeBytesBefore>=0))throw Error('Invalid maintenance launch receipt');
   for(const key of ['taskId','runId','sessionId'])if(!(key==='sessionId'&&receipt[key]===undefined)&&(typeof receipt[key]!=='string'||!/^[A-Za-z0-9._-]{1,128}$/.test(receipt[key])))throw Error('Invalid maintenance task binding');
   maintenance.push(receipt);
   // Acceptance records a task launch. Capacity and actual cleanup completion
   // remain independently observed; do not invent an inventory result here.
   await api({action:'complete',jobId:job.id,lease:job.lease,success:true,maintenance});
   return;
  }
  let build;
  const runtime = await executeRuntimeJob({ config, job, platform: buildPlatform,
    devicePlatforms: Object.fromEntries(Object.entries(registered).map(([id, value]) => [id, value.platform])),
    candidate, run, authorize, deviceInventory });
  if (runtime) {
    await authorize();
    await api({ action:'complete', jobId:job.id, lease:job.lease, success:true,
      results:runtime.results, ...(runtime.build?{build:runtime.build}:{}) });
    return;
  }
  if(job.action==='reconcile'){
   await authorize();
   const initialRunnerState=runnerOperationState(job.targetJobId,job.reconciliationTargetAction);
   const probeJob=initialRunnerState==='idle'?job:{...job,verifyLegacyController:false};
   let probes=await Promise.allSettled(job.deviceIds.map(id=>deviceInventory(id,probeJob)));
   // A slow/offline peer must not age healthy reads out of the freshness gate.
   // Renew only successful stale observations, always read-only: never repeat
   // guarded controller adoption or infer an unavailable peer's outcome.
   probes=await Promise.all(probes.map(async(probe,index)=>{
    if(probe.status!=='fulfilled'||Date.now()-probe.value.observedAt<=15000)return probe;
    try{return {status:'fulfilled',value:await deviceInventory(job.deviceIds[index],{...probeJob,verifyLegacyController:false})};}
    catch(reason){return {status:'rejected',reason};}
   }));
   const devices=[];
   for(let i=0;i<probes.length;i++){
    const probe=probes[i],deviceId=job.deviceIds[i];
    const inventory=probe.status==='fulfilled'?probe.value:null;
    if(inventory)results.push(inventory);
    const stale=inventory&&Date.now()-inventory.observedAt>25000;
    const operationState=!stale&&(inventory?.operationState==='idle'||inventory?.operationState==='active')?inventory.operationState:'unknown';
    devices.push({deviceId,operationState,reason:operationState==='idle'?'verified':operationState==='active'?'active-operation':inventory?(stale?'inventory-stale':inventory.legacyControllerVerification==='rejected'?'controller-guard-rejected':'operation-telemetry-missing'):'inventory-unavailable'});
   }
   // Default probes are read-only. Explicit legacy verification uses preserving controller guards; no process is terminated.
   const reconciliation={targetJobId:job.targetJobId,expectedUpdatedAt:job.expectedUpdatedAt,checkedAt:Date.now(),runnerState:initialRunnerState==='idle'?runnerOperationState(job.targetJobId,job.reconciliationTargetAction):initialRunnerState,devices};
   await api({action:'complete',jobId:job.id,lease:job.lease,success:true,results,reconciliation});
   return;
  }
  if(['build','canary','promote'].includes(job.action)){
   // Run guarded cleanup once for both builds and artifact-only deployments.
   // Collection precedes the worktree disk-headroom gate and archive dispatch.
   // Heavy lease + deploy lock protect active source caches, generations and owners.
   {
    await authorize();
    await run(process.execPath,['scripts/deploy/with-heavy-deploy-lease.js','--label','pipeline-cleanup-'+job.id,'--wait-ms','240000','--',process.execPath,'packages/desktop-app/scripts/deploy.js','--cleanup-only'],{env:{AGLIT_DEPLOY_CONFIG_ROOT:config.operatorConfigRoot||config.repo,AGLIT_DEPLOY_WORK_DIR:buildWorkspace(config,job.id).cache}});
   }
   const c=await candidate(job);await authorize();
   const args=['packages/desktop-app/scripts/deploy.js','--managed-rollout','--pipeline-standard-archive','--no-pull','--no-bump','--skip-checks','--skip-public-api-remote-access-deploy'];
   const env={AGLIT_DEPLOY_CONFIG_ROOT:config.operatorConfigRoot||config.repo,AGLIT_DEPLOY_SOURCE_REVISION:job.sha,AGLIT_PIPELINE_CANDIDATE_DIR:c.payload,AGLIT_DEPLOY_STARTUP_CLEANUP_DONE:'1',AGLIT_DEPLOY_WORK_DIR:c.workspace.cache,AGLIT_MANAGED_PREFER_DELTA_TRANSFER:config.preferDeltaTransfers===false?'0':'1'};
   if(job.action==='build'){
    const platforms=[...new Set(job.deviceIds.map(id=>registered[id].platform))];
    const nativePlatform=process.platform==='darwin'&&process.arch==='arm64'?'mac':process.platform==='win32'&&process.arch==='x64'?'win':null;
    if(platforms.length!==1||platforms[0]!==nativePlatform)throw Error('Standard archive Build requires a native builder for every selected platform');
    if(!fs.existsSync(path.join(c.source,'scripts/deploy/pipeline-archive-candidate.cjs')))throw Error('Selected source predates standard archive Build support');
    env.AGLIT_RELEASE_DIR=c.workspace.outputs;
    env.AGLIT_DEPLOY_WORK_DIR=c.workspace.cache;
    // The committed-source launcher installs the exact filtered dependency tree once.
    const runtimeSettings = runtimeConfig(config);
    if (runtimeSettings) {
      // One ordinary native bootstrap enrolls the runtime key. Later compatible
      // jobs take the application-only branch above.
      env.AGLIT_RUNTIME_RELEASE_PUBLIC_KEY = runtimeSettings.publicKey;
      env.AGLIT_RUNTIME_RELEASE_FEED_URL = runtimeSettings.feedUrl || '';
      env.AGLIT_BUILD_RUNTIME_RELEASE = '1';
    }
    const capacityGrant=consumeEmergencyBuildCapacityGrant(job,c.workspace);
    if(capacityGrant){
     env.AGLIT_PIPELINE_BUILD_JOB_ID=job.id;
     env.AGLIT_PIPELINE_BUILD_SHA=job.sha;
     env.AGLIT_PIPELINE_BUILD_MANIFEST=c.workspace.manifest;
     env.AGLIT_PIPELINE_BUILD_OVERRIDE_LEDGER=capacityGrant.ledgerPath;
     env.AGLIT_PIPELINE_EMERGENCY_BUILD_CAPACITY_OVERRIDE=JSON.stringify(capacityGrant.audit);
    }
    const unsignedWindows=nativePlatform==='win'&&config.allowUnsignedWindows===true;
    if(nativePlatform==='win'&&!unsignedWindows)env.AGLIT_FORCE_WIN_SIGN='1';
    await run(process.execPath,['scripts/deploy/with-heavy-deploy-lease.js','--label','pipeline-build-'+job.id,'--wait-ms','7200000','--',process.execPath,...args,'--build-only','--os',nativePlatform,unsignedWindows?'--no-sign':'--sign'],{cwd:c.source,env});
    if(!fs.existsSync(c.receipt))throw Error('Build did not seal a standard archive candidate');
    await authorize();
    // Native admission ran inside the frozen child with its exact build dependencies.
    // Its asynchronous archive read keeps this runner's lease heartbeats live.
    const receiptDigest=crypto.createHash('sha256').update(fs.readFileSync(c.receipt)).digest('hex');
    const admission=await readAdmittedRelease({stateDirectory:config.stateDirectory,releaseId:job.id,platform:nativePlatform,source:job.sha,parentReceiptDigest:receiptDigest,allowUnsignedWindows:nativePlatform==='win'&&config.allowUnsignedWindows===true});
    // The admitted archive is retained outside disposable build scratch.
    // Keep failed/unfinished outputs for the guarded collector; only a fully
    // admitted build can release its exact owned unpacked output directory.
    const priorManifest=JSON.parse(fs.readFileSync(c.workspace.manifest,'utf8'));
    fs.writeFileSync(c.workspace.manifest,JSON.stringify({version:1,jobId:job.id,source:job.sha,state:'admitted',outputs:c.workspace.outputs,retainedCandidate:c.payload,admittedAt:Date.now(),...(priorManifest.emergencyBuildCapacityOverride?{emergencyBuildCapacityOverride:priorManifest.emergencyBuildCapacityOverride}:{})})+'\n',{mode:0o600});
    removeAdmittedBuildOutputs(c.workspace,job,{receiptDigest,admission});
    const baselinePath=path.join(config.stateDirectory,'last-build-sha');const baseline=fs.existsSync(baselinePath)?fs.readFileSync(baselinePath,'utf8').trim():null;
    const files=baseline&&/^[a-f0-9]{40}$/.test(baseline)?git(['diff','--name-only',baseline,job.sha,'--','packages']):git(['ls-tree','--name-only',job.sha+':packages']);
    const packages=[...new Set(files.split('\n').filter(Boolean).map(file=>file.startsWith('packages/')?file.split('/')[1]:file))].filter(name=>{try{git(['rev-parse',job.sha+':packages/'+name]);return true;}catch{return false;}});
    build={receiptDigest:crypto.createHash('sha256').update(fs.readFileSync(c.receipt)).digest('hex'),packages:packages.map(name=>({name,sourceDigest:git(['rev-parse',job.sha+':packages/'+name])})),modes:Object.fromEntries(Object.entries(JSON.parse(fs.readFileSync(c.receipt,'utf8')).payloads).map(([platform,p])=>[platform,p.mode]))};
    fs.writeFileSync(baselinePath,job.sha);
   }else{
    // Validate every target's admitted archive before the first installation.
    const archives=Object.fromEntries(await Promise.all([...new Set(job.deviceIds.map(id=>registered[id].platform))].map(async platform=>[platform,await admittedArchive(job,platform)])));
    for(const id of job.deviceIds){
     await authorize();const platform=registered[id].platform,archive=archives[platform];
     const releaseArgs=['packages/desktop-app/scripts/deploy.js','--managed-rollout','--no-pull','--managed-release-archive',archive.archive,'--managed-release-sha256',archive.sha256,'--managed-release-source',job.sha,'--os',platform,'--managed-device',id];
     if(archive.admission==='unsigned-explicit'){console.log('Using explicitly admitted unsigned Windows installer '+archive.sha256);releaseArgs.push('--managed-release-allow-unsigned-windows');}
     await run(process.execPath,['scripts/deploy/with-heavy-deploy-lease.js','--label','pipeline-deploy-'+job.id,'--wait-ms','240000','--',process.execPath,...releaseArgs],{cwd:c.source,env});results.push(await deviceInventory(id));
    }
   }
  }else for(const id of job.deviceIds){await authorize();results.push(await deviceInventory(id,job));}
  if (results.length) {
   for (let i=0;i<results.length;i++) results[i]=await deviceInventory(results[i].deviceId);
  }
  await api({action:'complete',jobId:job.id,lease:job.lease,success:true,results,...(build?{build}: {})});
 }catch(error){
  // A command may have changed serving state before failing. Preserve observed partial results.
  if(!lostLease)await api({action:'complete',jobId:job.id,lease:job.lease,success:false,results,...(maintenance.length?{maintenance}:{}),error:String(error.message||'Runner command failed').slice(0,500)}).catch(()=>{});
  throw error;
 }finally{executionFinished=true;clearInterval(heartbeat);clearInterval(leaseDeadline);}
}
(async()=>{
 if(inspecting){console.log(JSON.stringify(await deviceInventory(process.argv[3])));return;}
 fs.mkdirSync(config.stateDirectory,{recursive:true});
 const lock=path.join(config.stateDirectory,buildMode?'build-runner.lock':watching?'inventory-runner.lock':'command-runner.lock');
 const fd=fs.openSync(lock,'wx');fs.writeSync(fd,String(process.pid));
 try{
  if(buildMode&&!buildPlatform)throw Error('A supported native build platform is required');
  if(buildMode&&!listeningBuilds){const {job}=await api({action:'claim-build',platform:buildPlatform,jobId:process.env.PIPELINE_JOB_ID});if(job.sha!==process.env.PIPELINE_SOURCE_SHA)throw Error('Workflow source does not match queued build');await execute(job);return;}
  if(!process.argv.includes('--once')){
   const {PipelineRunnerConnection}=require('./pipeline-runner-connection.cjs');
   runnerConnection=new PipelineRunnerConnection({endpoint,token,ingress,dependencyRoot:config.repo,channel:listeningBuilds?'builds':watching?'inventory':'commands'});
  }
  if(watching){await watchDevices();return;}
  let lastRetentionAt=0;
  const retainIdleCandidates=async()=>{
   if(process.platform!=='darwin'||Date.now()-lastRetentionAt<3600000)return;
   lastRetentionAt=Date.now();
   await run(process.execPath,['scripts/deploy/with-heavy-deploy-lease.js','--label','pipeline-retention','--wait-ms','0','--',process.execPath,'scripts/deploy/pipeline-automatic-retention.cjs'],{timeout:1100000});
  };
  const reportSource=async()=>{
   const raw=execFileSync(config.githubExecutable||'gh',['api','repos/Aglit-AI/monorepo/commits?sha=master&per_page=20'],{cwd:config.repo,encoding:'utf8',timeout:20000,maxBuffer:1000000});
   const commits=JSON.parse(raw).map(c=>({sha:c.sha,message:c.commit.message.split('\n')[0].slice(0,500),committedAt:c.commit.committer.date,url:c.html_url}));
   await api({action:'source',source:{branch:'master',headSha:commits[0].sha,checkedAt:Date.now(),commits,resourceAdapters:buildPlatform==='mac'?['public-worker','testflight','google-play']:[]}});
  };
  let sourceTimer,retentionTimer;
  let runnerBusy=false;
  if(listeningBuilds){await reportSource();sourceTimer=setInterval(()=>reportSource().catch(()=>console.error('GitHub source observation unavailable')),60000);retentionTimer=setInterval(()=>{if(!runnerBusy)void retainIdleCandidates().catch(()=>console.error('Automatic retention deferred; original owners preserved'));},3600000);}
  try{
  while(!stopping){
   if(runnerConnection)await runnerConnection.waitForWake();
   if(stopping)break;
   try{
    let claimed;do{
    const {job}=await api(listeningBuilds?{action:'claim-build',platform:buildPlatform}:{action:'claim'});claimed=Boolean(job);if(job){runnerBusy=true;try{await execute(job).catch(error=>console.error(error.message));}finally{runnerBusy=false;}}else if(listeningBuilds)await retainIdleCandidates().catch(()=>console.error('Automatic retention deferred; original owners preserved'));
    }while(claimed&&!stopping&&!process.argv.includes('--once'));
   }catch(error){console.error(String(error.message).slice(0,500));}
   if(process.argv.includes('--once'))break;
  }
  }finally{clearInterval(sourceTimer);clearInterval(retentionTimer);runnerConnection?.close();}
 }finally{runnerConnection?.close();fs.closeSync(fd);fs.unlinkSync(lock);}
})().catch(error=>{console.error(error.message);process.exitCode=1;});
