#!/usr/bin/env node
'use strict';
// Source-only retirement: installed pinned workers and their records remain untouched.
// Keep explicit observations and original reconciliation inspections available.
let retainedBuildInput, publicDesktopOneShot = false;
if (require.main === module) {
 const retire = () => {
  console.error('Legacy Pipeline build/deploy starts are retired. Use pnpm --filter @aglit-ai/<package> run build, then run deploy (or deploy:<stage>).');
  process.exit(1);
 };
 const mode = process.argv[2];
 const publicDesktopStart = job => require('../../packages/pipeline-app/scripts/pipeline-public-desktop-producer.cjs').admitStart({mode,configPath:process.env.AGLIT_PIPELINE_RUNNER_CONFIG,job,source:process.env.PIPELINE_SOURCE_SHA});
 if (mode === 'build') {
  // Only this protected public producer may use an authenticated exact-ID job.
  // Listener, command, resource and legacy build starts remain retired.
  publicDesktopOneShot = publicDesktopStart();
 } else if (!['watch', 'inspect', 'inspect-listeners', 'execute-build'].includes(mode)) retire();
 if (mode === 'execute-build') {
  retainedBuildInput = require('node:fs').readFileSync(0, 'utf8');
  if (Buffer.byteLength(retainedBuildInput) > 128000) throw Error('Build assignment exceeds limit');
  let job; try { job = JSON.parse(retainedBuildInput); } catch { retire(); }
  if (job?.action !== 'reconcile') publicDesktopOneShot = publicDesktopStart(job);
 }
}
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawn,spawnSync,execFileSync}=require('node:child_process');
const {control}=require('./pipeline-guest-control.cjs');
const {collectFeatureAcceptance,classifyFeatureFailure}=require('./pipeline-feature-acceptance.cjs');
const {maintenanceBundle}=require('./pipeline-maintenance-bundle.cjs');
const {digestPath}=require('./pipeline-artifacts.cjs');
const {readAdmittedRelease}=require('./pipeline-release-admission.cjs');
const {buildWorkspace,artifactRoot}=require('./pipeline-build-workspace.cjs');
const {saveManifest,pinRelease}=require('./pipeline-artifact-retention.cjs');
const {beginResourceLifecycle,recordResourceLane,recordResourceChild,markResourcePublicationPending,acknowledgeResourceCompletion,finishResourceLifecycle}=require('./pipeline-resource-lifecycle.cjs');
const {publicationSettlement}=require('./pipeline-public-worker-publication.cjs');
const {boundedLog}=require('./pipeline-bounded-log.cjs');
const {classifyPipelineCommandFailure}=require('./pipeline-command-failure.cjs');
const configPath=process.env.AGLIT_PIPELINE_RUNNER_CONFIG;
if(!configPath)throw Error('Set AGLIT_PIPELINE_RUNNER_CONFIG to the operator-owned runner config');
const config=JSON.parse(fs.readFileSync(configPath,'utf8'));
if(!path.isAbsolute(config.repo)||!path.isAbsolute(config.stateDirectory)||!config.devices||typeof config.devices!=='object')throw Error('Invalid runner config');
if(config.preferDeltaTransfers!==undefined&&typeof config.preferDeltaTransfers!=='boolean')throw Error('Invalid delta transfer preference');
if(config.allowUnsignedWindows!==undefined&&typeof config.allowUnsignedWindows!=='boolean')throw Error('Invalid Windows installer signing policy');
if(config.runnerDependencyRoot!==undefined&&!path.isAbsolute(config.runnerDependencyRoot))throw Error('Invalid runner dependency root');
if(config.buildDirectory!==undefined&&(typeof config.buildDirectory!=='string'||!path.isAbsolute(config.buildDirectory)))throw Error('Invalid build directory');
const artifacts=artifactRoot(config);
const role=process.argv[2]==='watch'?'inventory':process.argv[2]==='inspect'?'inspect':['build','listen-builds','execute-build','update-listeners','inspect-listeners'].includes(process.argv[2])?'build':'commands';
const runnerLog=role==='inspect'?process.stderr:boundedLog(path.join(artifacts,'logs',role+'.log'));
if(role!=='inspect')runnerLog.on('error',()=>{stop();process.exitCode=1;});
const logger=role==='inspect'?console:new (require('node:console').Console)({stdout:runnerLog,stderr:runnerLog});
let activeBuild,activeResource,pipelineCache,pipelineLane,hostNativeCustody;
const { acquireLane, installDependencies, pipelineRoot } = require('./pipeline-build-lane.cjs');
const diskBudget = require('./pipeline-disk-budget.cjs');
function recordChild(pid,add){
 if(!activeBuild)return;
 const manifest=JSON.parse(fs.readFileSync(activeBuild.manifest,'utf8'));
 manifest.children=add?[...manifest.children,pid]:manifest.children.filter(p=>p!==pid);
 saveManifest(activeBuild,manifest);
}
function releaseState(releaseId){return fs.existsSync(path.join(artifacts,'candidates',releaseId))?artifacts:config.stateDirectory;}
const updatingListeners=process.argv[2]==='update-listeners';
const inspectingListeners=process.argv[2]==='inspect-listeners';
const oneShotBuild=process.argv[2]==='build';
const executingBuild=process.argv[2]==='execute-build'||oneShotBuild;
const executingCommand=process.argv[2]==='execute-command';
const buildMode=['build','listen-builds','execute-build','update-listeners','inspect-listeners'].includes(process.argv[2]);
const listeningBuilds=process.argv[2]==='listen-builds';
const buildPlatform=process.platform==='darwin'&&process.arch==='arm64'?'mac':process.platform==='win32'&&process.arch==='x64'?'win':null;
const watching=process.argv[2]==='watch';
const inspecting=process.argv[2]==='inspect';
const credentialPath=buildMode?config.buildCredentialPath:config.commandCredentialPath;
const token=inspecting?'':(!updatingListeners&&!inspectingListeners&&(buildMode?process.env.PIPELINE_BUILD_TOKEN:process.env.PIPELINE_RUNNER_TOKEN))||(credentialPath&&fs.readFileSync(credentialPath,'utf8').trim());
if(!token&&!inspecting)throw Error('Pipeline credential is unavailable');
const endpoint=require('./pipeline-runner-endpoint.cjs').pipelineRunnerEndpoint(config);
const ingress=inspecting?'':config.ingressCredentialPath&&fs.readFileSync(config.ingressCredentialPath,'utf8').trim();
if(!inspecting&&!ingress)throw Error('Private pipeline ingress credential unavailable');
let runnerConnection;
let stopping=false,diskWatchActive=false;const ownedChildren=new Set(),idleWaiters=new Set();
process.on('SIGINT',stop);process.on('SIGTERM',stop);process.on('SIGHUP',stop);
function stop(){stopping=true;runnerConnection?.close();for(const resume of idleWaiters)resume();for(const child of ownedChildren){
 if((executingBuild||diskWatchActive)&&process.platform!=='win32'&&child.pid){
  const pid=child.pid;
  try{process.kill(-pid,'SIGTERM');}catch(error){if(error.code!=='ESRCH')child.kill('SIGTERM');}
  // The worker owns this native group, including direct pnpm/compiler children.
  // A wrapper may use its own supervised group and receives the same signal.
  setTimeout(()=>{try{process.kill(-pid,'SIGKILL');}catch{}},10000);
 }else child.kill('SIGTERM');
}}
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
function completeNativeDownload(job,body){
 const nativeBuild=runnerConnection?.qualifiedNativeBuild;
 if(!nativeBuild||!['customer-download-mac','customer-download-win'].includes(job.resourceId)||body.action!=='complete'||body.jobId!==job.id||body.lease!==job.lease)throw Error('Original qualified native completion socket required');
 if(body.resourceReceipt)body={...body,resourceReceipt:{...body.resourceReceipt,customerDownload:{...body.resourceReceipt.customerDownload,nativeBuild}}};
 const inspection=body.reconciliation?.resource?.downloadInspection;
 if(inspection?.completionProof)body={...body,reconciliation:{...body.reconciliation,resource:{...body.reconciliation.resource,downloadInspection:{...inspection,completionProof:{...inspection.completionProof,nativeBuild}}}}};
 return runnerConnection.request(body);
}
function run(exe,args,options={}){
 return new Promise((resolve,reject)=>{
  if(stopping&&!options.allowStopping)return reject(Error('Runner stopped'));
  const env={...process.env,...options.env,...pipelineLane?.env,...pipelineCache?.env,...(options.env?.NX_SKIP_NX_CACHE!==undefined?{NX_SKIP_NX_CACHE:options.env.NX_SKIP_NX_CACHE}:{})};delete env.PIPELINE_RUNNER_TOKEN;delete env.PIPELINE_BUILD_TOKEN;delete env.PIPELINE_GITHUB_TOKEN;
  if(options.input!==undefined&&(typeof options.input!=='string'||Buffer.byteLength(options.input)>(options.runtimeTransfer===true?180*1024*1024:128000)))return reject(Error('Guest transport input exceeds limit'));
  if(options.inputFile){const stat=fs.lstatSync(options.inputFile);if(options.input!==undefined||!stat.isFile()||stat.isSymbolicLink()||stat.size>128*1024*1024)return reject(Error('Invalid runtime transfer'));}
  const outputArtifact=options.outputArtifact===undefined?null:require('./pipeline-host-artifact-stream.cjs').createArtifactOutput(options.outputArtifact);
  if(options.superviseLease)env.AGLIT_PIPELINE_LEASE_SUPERVISOR_PID=String(process.pid);else delete env.AGLIT_PIPELINE_LEASE_SUPERVISOR_PID;
  let child;try{child=spawn(exe,args,{cwd:options.cwd||config.repo,env,stdio:[options.input===undefined&&!options.inputFile?'ignore':'pipe','pipe','pipe',...(options.superviseLease?['ipc']:[])],shell:false,detached:(executingBuild||diskWatchActive)&&process.platform!=='win32'});}catch(error){outputArtifact?.abort();return reject(error);}ownedChildren.add(child);
  const leaseSupervisor=options.superviseLease?require('./pipeline-build-lease-supervisor.cjs').superviseBuildLease({child,job:options.superviseLease,api,completeNative:body=>completeNativeDownload(options.superviseLease,body),config,onCapacityPressure:error=>logger.error(error.message)}):null;
  const hostCustody=hostNativeCustody,hostClosures=hostCustody?.closures;
  if(hostClosures){
   const closed=new Promise(resolve=>child.once('close',(exitCode,signal)=>{if(!Number.isInteger(exitCode)||signal)hostCustody.uncertain=true;ownedChildren.delete(child);hostClosures.delete(closed);resolve();}));
   hostClosures.add(closed);
  }
  if(child.pid)recordChild(child.pid,true);
  // Keep the exact ChildProcess occurrence until its native close event. An
  // error event or recycled PID cannot settle resource custody.
  const resource=activeResource;
  if(resource&&child.pid){
   const pid=child.pid;let occurrenceId;
   const closed=new Promise(resolve=>child.once('close',(exitCode,signal)=>{
    try{if(occurrenceId)recordResourceChild(resource.workspace,pid,false,{kind:'native-child-close',occurrenceId,pid,exitCode,signal});}
    catch{resource.trackingFailed=true;logger.error('Resource child close evidence deferred; original artifacts preserved');}
    finally{resource.childClosures.delete(closed);resolve();}
   }));
   resource.childClosures.add(closed);
   try{occurrenceId=recordResourceChild(resource.workspace,pid,true);}
   catch{resource.trackingFailed=true;logger.error('Resource child custody unavailable; original artifacts preserved');}
  }
  if(options.input!==undefined){child.stdin.on('error',()=>{});child.stdin.end(options.input);}
  if(options.inputFile){const stream=fs.createReadStream(options.inputFile);stream.on('error',()=>child.kill());child.stdin.on('error',()=>stream.destroy());stream.pipe(child.stdin);}
  let output='',diagnostic='',size=0,timedOut=false,artifactFailure=false,killTimer,childError=false;
  child.stderr.on('data',data=>{if(!options.capture)runnerLog.write(data);diagnostic=(diagnostic+data.toString().replace(/_x([0-9A-Fa-f]{4})_/g,(_,hex)=>String.fromCharCode(parseInt(hex,16)))).slice(-8000);});const timer=setTimeout(()=>{timedOut=true;if(hostCustody)hostCustody.uncertain=true;child.kill('SIGTERM');killTimer=setTimeout(()=>child.kill('SIGKILL'),5000);},options.timeout||7200000);
  const cancelArtifact=()=>{if(artifactFailure)return;artifactFailure=true;child.kill('SIGTERM');clearTimeout(killTimer);killTimer=setTimeout(()=>child.kill('SIGKILL'),5000);};
  if(outputArtifact){outputArtifact.onPressure(cancelArtifact);child.stdout.on('data',data=>{if(!outputArtifact.write(data))cancelArtifact();});}
  else if(!options.capture)child.stdout.on('data',data=>runnerLog.write(data));
  else child.stdout.on('data',data=>{size+=data.length;if(size>256000){child.kill();return;}output+=data;});
  child.on('error',error=>{outputArtifact?.abort();if(hostCustody)hostCustody.uncertain=true;clearTimeout(timer);clearTimeout(killTimer);if(leaseSupervisor){childError=true;return;}ownedChildren.delete(child);if(child.pid)recordChild(child.pid,false);reject(error);});
  child.on('close',async code=>{const outputAdmitted=!outputArtifact||outputArtifact.finish(code===0&&!timedOut&&!artifactFailure);clearTimeout(timer);clearTimeout(killTimer);try{await leaseSupervisor?.settled;}catch{stop();reject(Error('Original build capacity monitor close unconfirmed; outputs preserved'));return;}ownedChildren.delete(child);if(child.pid)recordChild(child.pid,false);diagnostic+=(output||'').replace(/_x([0-9A-Fa-f]{4})_/g,(_,hex)=>String.fromCharCode(parseInt(hex,16)));const commandFailure=classifyPipelineCommandFailure(diagnostic);const nativeReason=['windows-vm-not-running','windows-vm-integration-unavailable','windows-vm-preflight-unavailable'].find(reason=>diagnostic.split(/[^a-z-]+/).includes(reason));code===0&&!childError&&!timedOut&&size<=256000&&outputAdmitted?resolve(output):reject(Error('Runner command failed ('+code+')'+(!outputAdmitted?' — artifact byte bounds or digest mismatch':commandFailure?' — '+commandFailure.message:nativeReason?' — '+nativeReason:/Managed Mac\/Windows installation requires --managed-release-archive/.test(diagnostic)?' — standard release archive required':/Managed extension versioning requires complete Git history/.test(diagnostic)?' — complete Git history required':/Insufficient disk headroom/.test(diagnostic)?' — insufficient disk headroom':/browser-profile-tool\.ts.*(?:Cannot find module|unresolved)|Cannot find module.*(?:agent-management-service|codex-browser-registry-service)/s.test(diagnostic)?' — frozen source import failure':/Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED/.test(diagnostic)?' — registered host key verification failed':/Permission denied/.test(diagnostic)?' — SSH authentication failed':/Could not resolve hostname/.test(diagnostic)?' — registered guest address unavailable':/Argument list too long|File name too long/.test(diagnostic)?' — transport command exceeded size limit':/Supervisor inventory failed: 404/.test(diagnostic)?' — supervisor inventory endpoint unavailable':/Device identity mismatch/.test(diagnostic)?' — device identity mismatch':/Get-Command|node.exe.*not recognized|Packaged guest Node runtime unavailable/.test(diagnostic)?' — guest Node executable unavailable':/Guest device binding mismatch/.test(diagnostic)?' — supervisor device binding mismatch':/Guest pipeline control failed/.test(diagnostic)?' — guest control execution failed':/Supervisor [a-z/0-9._-]+ failed: [0-9]{3}/.test(diagnostic)?' — supervisor request failed':/ParserError|Unexpected token/.test(diagnostic)?' — guest transport syntax failed':/NativeCommandError/.test(diagnostic)?' — guest runtime command failed':/Cannot bind|Cannot convert/.test(diagnostic)?' — guest transport argument failed':'')));});
 });
}
function trustedDevices(){
 // Signing/environment settings may remain in an older private operator root.
 // Managed metadata belongs to the reviewed Pipeline package independently.
 const configurationRoot=config.managedConfigurationRoot||path.resolve(__dirname,'../..');
 if(!path.isAbsolute(configurationRoot))throw Error('Invalid Pipeline configuration root');
 const registry=JSON.parse(fs.readFileSync(path.join(require('./pipeline-package-root.cjs').pipelinePackageRoot(configurationRoot),'data/managed-device-registry.json'),'utf8'));
 const workspaces=JSON.parse(fs.readFileSync(path.join(require('./pipeline-package-root.cjs').pipelinePackageRoot(configurationRoot),'data/generated-enterprise-workspaces.json'),'utf8'));
 const teams=workspaces.workspaces.filter(w=>w.companyId==='aglit.ai').flatMap(w=>w.employeeTeams||[]).filter(t=>['aglit-squad','demo-team','family-assistant'].includes(t.id));
 if(teams.length!==3||new Set(teams.map(t=>t.id)).size!==3)throw Error('Team catalog mismatch');
 const result={};for(const id of teams.flatMap(t=>[t.managerDeviceId,...t.icDeviceIds])){
  const matches=registry.filter(d=>d.deviceId===id&&d.rolloutEnabled===true&&d.runtimeTarget!=='host');
  if(matches.length!==1||!matches[0].dns||!matches[0].deviceIdentity?.publicKeyFingerprint)throw Error('Managed device binding missing');
  const registered=matches[0],connection=(watching||inspecting?config.inventoryDevices?.[id]:undefined)||config.devices[id];
  if(connection&&(connection.physicalHost!==(registered.rolloutHostDns||registered.dns)||!connection.nodeExecutable||['tart','hyper-v'].includes(connection.transport)&&((connection.transport==='tart'?registered.platform!=='mac':registered.platform!=='win')||connection.vmName!==registered.vmName)||!['tart','hyper-v'].includes(connection.transport)&&(!connection.guestDns||connection.guestDns===(registered.rolloutHostDns||registered.dns))))throw Error('Runner connection does not match original registered host for '+id);
  result[id]={...registered,connection};
 }return result;
}
function managedWindowsCredential(id){
 const root=config.operatorConfigRoot||config.repo;
 const configured=process.env.AGLIT_MANAGED_DEVICES_SECRETS_ROOT;
 const roots=configured?[configured]:['packages/pipeline-app/secrets','packages/pipeline/secrets','packages/managed-devices/secrets'].map(p=>path.join(root,p)).filter(p=>fs.existsSync(p));
 if(roots.length>1)throw Error('Select the existing managed device secret root explicitly');
 if(!roots.length)return null;
 const filename=path.join(roots[0],'accounts',id,'accounts.json');
 if(!fs.existsSync(filename))return null;
 const stat=fs.lstatSync(filename);
 if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size>1048576||process.platform!=='win32'&&(stat.mode&0o077))throw Error('Protected assigned Windows credential required');
 const value=JSON.parse(fs.readFileSync(filename,'utf8')),system=value.accounts?._localSystem?.providers?.system;
 if(value.deviceId!==id||!system||typeof system.username!=='string'||!system.username.trim()||typeof system.password!=='string'||!system.password||system.password.length>16000)throw Error('Assigned Windows credential binding unavailable');
 return {username:system.username.trim(),password:system.password};
}
async function deviceInventory(id,job){
 const device=trustedDevices()[id];if(!device?.connection)throw Error('Guest control is not configured for '+id);
 if(job?.action==='runtime-update')throw Error('GitHub runtime updates are retired; deploy an admitted native installer');
 const input={action:['feature-check','host-feature-check'].includes(job?.action)?job.action:job?.action==='managed-runtime'?'managed-runtime':job?.action==='maintenance'?'maintenance':job?.action==='maintenance-status'?'maintenance-status':job?.action==='metrics'?'metrics':job?.action==='rollback'?'rollback':job?.action==='sanity'?'sanity':job?.action==='permission-reset'?'permission-reset':job?.action==='reconcile'&&job.verifyLegacyController?'verify-legacy-controller':'inventory',deviceId:id,fingerprint:device.deviceIdentity.publicKeyFingerprint,
  ...(['feature-check','host-feature-check'].includes(job?.action)?{check:job.check,context:config.featureAcceptanceContexts?.[id]??null,step:job.step??null,packageSha256:job.packageSha256,physicalHost:device.rolloutHostDns||device.dns}:{}),
  ...(job?.action==='managed-runtime'?{jobId:job.id,source:job.sha,archiveSha256:job.runtimeArtifact.sha256,baselineFingerprint:job.runtimeArtifact.baseline.fingerprint}:{}),
  ...(['maintenance','maintenance-status'].includes(job?.action)?{jobId:job.id,physicalHost:device.rolloutHostDns||device.dns,context:config.featureAcceptanceContexts?.[id]?Object.fromEntries(['agentId','taskId','sessionId'].map(key=>[key,config.featureAcceptanceContexts[id][key]])):null}:{}),
  ...(job?.action==='maintenance'?{buildsOnly:!job.workflowForDeploy,maintenanceBundle:maintenanceBundle(path.resolve(__dirname,'../..'))}:{}),
  ...(job?.action==='permission-reset'?{expectedActiveGenerationId:job.expectedActiveGenerationId}:{}),
  ...(job?.action==='rollback'?{generationId:job.generationId,expectedActiveGenerationId:job.expectedActiveGenerationId,force:job.force===true}:{})};
 if(input.action==='feature-check'){input.expectedExtensionTree=git(['rev-parse',job.check.sourceCommit+':packages/chrome-extension']);if(!/^[0-9a-f]{40}$/.test(input.expectedExtensionTree))throw Error('Frozen extension source tree unavailable');}
 const safeGuestErrors=['Original SDK transport unavailable','Original SDK endpoint unavailable','Original SDK authentication denied','Original serving generation changed','Device identity mismatch','Explicit bounded original source fixture required','Canonical bounded search fixture required','Existing cleanup run is paused; preserve it','Existing cleanup owner is unconfirmed; preserve it','Existing cleanup run is busy or unconfirmed','Existing cleanup session is unavailable; preserve the run','Build cleanup follow-up was not confirmed','Existing cleanup tools changed','Unsafe cleanup tools directory','Pipeline cleanup task is paused, changed or outside this device'];
 const proofCollection=['feature-check','host-feature-check'].includes(input.action);
 const collector=input.action==='host-feature-check'?require('./pipeline-host-guest-evidence.cjs').collectHostGuestEvidence:input.action==='feature-check'?collectFeatureAcceptance:control;
 const guestScript=()=>proofCollection?'('+collector.toString()+')('+JSON.stringify(input)+',('+require('./pipeline-guest-authority.cjs').openGuestAuthority.toString()+')'+(input.action==='feature-check'?',('+require('./pipeline-feature-proxy.cjs').probeProxyEvidence.toString()+'),('+require('./pipeline-feature-delegation.cjs').probeDelegationEvidence.toString()+'),('+require('./pipeline-feature-product-chat.cjs').probeProductChat.toString()+'),('+require('./pipeline-feature-managed-extension.cjs').probeManagedExtension.toString()+'),('+require('../../packages/chrome-extension/managed-unpacked.cjs').inspectManagedExtensionNative.toString()+')':'')+').then(r=>process.stdout.write(JSON.stringify(r))).catch(error=>process.stdout.write(JSON.stringify({deviceId:'+JSON.stringify(id)+',featureFailure:('+classifyFeatureFailure.toString()+')(String(error.message))})))':'('+collector.toString()+')('+JSON.stringify(input)+').then(r=>process.stdout.write(JSON.stringify(r))).catch(error=>{const message=String(error.message);process.stderr.write(('+JSON.stringify(safeGuestErrors)+').includes(message)||/^(Device identity mismatch|Guest SDK credential unavailable|SDK control must remain loopback|Supervisor [a-z/0-9._-]+ failed: [0-9]{3}|Guest device binding mismatch)$/.test(message)?message:"Guest pipeline control failed");process.exitCode=1;})';
 if(process.platform==='win32'&&device.connection.transport==='hyper-v'){
  const local=require('./pipeline-local-windows-guest.cjs'),scope=await local.captureLocalWindowsGuest(id,device);
  try{
   if(input.action==='managed-runtime')await local.transferLocalWindowsRuntime(scope,job,run);
   const text=await local.executeLocalWindowsGuest(scope,guestScript(),run,{timeout:proofCollection?180000:['managed-runtime','rollback','maintenance'].includes(input.action)?240000:45000});
   let result;try{result=JSON.parse(text);}catch{throw Error('Guest transport returned an invalid control result');}
   if(result.deviceId!==id)throw Error('Device result mismatch');if(result.featureFailure){const error=Error('Original feature collection blocked');error.featureReason=result.featureFailure;throw error;}return proofCollection?result:verifyPublicAlias(id,result);
  }finally{scope.close();}
 }
 const script=guestScript();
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
  if(input.action==='managed-runtime')input.localArchive=job.runtimeArtifact.archive;
  const result=await collector(input);if(result.deviceId!==id)throw Error('Device result mismatch');if(result.featureFailure){const error=Error('Original feature collection blocked');error.featureReason=result.featureFailure;throw error;}return proofCollection?result:verifyPublicAlias(id,result);
 }
 if(device.connection.transport==='hyper-v'){
  const probe=fs.readFileSync(path.join(__dirname,'probe-managed-windows-guest.ps1'),'utf8').split('if ($CandidateReadiness)')[0];
  if(!probe.includes('$PipelineControlBase64'))throw Error('Hyper-V pipeline transport unavailable');
  if(!/^[A-Za-z0-9._-]+$/.test(device.connection.vmName))throw Error('Invalid registered VM name');
  // The guest executes an owned temporary file, not a native -e argument.
  // The six-file cleanup bundle exceeds the former 64 KB argv-era ingress
  // limit. Bound both the expanded script and its encoded transport instead.
  const controlBytes=Buffer.from(script,'utf8');
  if(controlBytes.length>1048576)throw Error('Windows guest control expanded payload exceeds bound');
  const innerCompressed=require('node:zlib').gzipSync(controlBytes).toString('base64');
  const transportEncoded=Buffer.from("eval(require('node:zlib').gunzipSync(Buffer.from('"+innerCompressed+"','base64'),{maxOutputLength:1048576}).toString())").toString('base64');
  if(transportEncoded.length>512000)throw Error('Windows guest control encoded payload exceeds bound');
  const assigned=managedWindowsCredential(id);
  let hostScript='& { '+probe+' } -VmName '+"'"+device.connection.vmName+"' -GuestUser $pipelineScope.guestUser "+(assigned?"-GuestPassword $pipelineScope.guestPassword":"-ManagedInstallConfigPath (Join-Path $env:USERPROFILE 'managed-install-config.json')")+" -ExpectedDeviceId '"+id+"' -PipelineControlBase64 '"+transportEncoded+"'";
  // Carry trusted code on encrypted SSH stdin. Putting the growing native
  // control service in argv exceeded Windows' shell limit before execution.
  // The sender supplies one JSON line. Windows OpenSSH can retain stdin after
  // its original client closes; waiting for EOF leaks remote control shells.
  const bootstrap="& { try { $pipelineLine=[Console]::In.ReadLine();if($null -eq $pipelineLine -or $pipelineLine.Length -gt 128000){throw 'Bounded Windows control frame required'};$pipelineScope=$pipelineLine|ConvertFrom-Json; & ([scriptblock]::Create($pipelineScope.script)) } catch { $reason=[string]$_.Exception.Message; if(@('windows-vm-not-running','windows-vm-integration-unavailable','windows-vm-preflight-unavailable') -contains $reason){[Console]::Error.Write($reason)}else{[Console]::Error.Write('Registered Windows guest control failed')}; exit 1 } }";
  command='powershell.exe -NoProfile -NonInteractive -EncodedCommand '+Buffer.from(bootstrap,'utf16le').toString('base64');
  if(input.action==='managed-runtime'){
   // The existing PowerShell Direct adapter carries private artifact bytes on
   // encrypted SSH stdin, then copies them into the original guest session.
   await deviceInventory(id);
   const archive=job.runtimeArtifact.archive,stat=fs.lstatSync(archive);
   if(!stat.isFile()||stat.isSymbolicLink()||stat.size>128*1024*1024)throw Error('Invalid Windows runtime transfer');
   const prefix="$ErrorActionPreference='Stop'; $root=Join-Path ([IO.Path]::GetTempPath()) 'aglit-pipeline-runtime-"+job.id+"'; if(Test-Path -LiteralPath $root){throw 'Runtime transfer already exists'}; $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User; $acl=New-Object Security.AccessControl.DirectorySecurity; $acl.SetOwner($sid); $acl.SetAccessRuleProtection($true,$false); $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))); [IO.Directory]::CreateDirectory($root,$acl)|Out-Null; $archive=Join-Path $root 'release.runtime.gz'; [IO.File]::WriteAllBytes($archive,[Convert]::FromBase64String('";
   hostScript=prefix+fs.readFileSync(archive).toString('base64')+"')); "+hostScript+" -PipelineRuntimeArchivePath $archive -PipelineRuntimeJobId '"+job.id+"' -PipelineRuntimeSha256 '"+input.archiveSha256+"'";
  }
  transportInput=JSON.stringify({script:hostScript,guestUser:assigned?.username||'User',...(assigned?{guestPassword:assigned.password}:{})})+'\n';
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
 const text=await run('ssh',['-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=10',destination,command],{capture:true,input:transportInput,runtimeTransfer:input.action==='managed-runtime'&&device.connection.transport==='hyper-v',...(input.action==='managed-runtime'&&device.connection.transport==='tart'?{inputFile:job.runtimeArtifact.archive}:{}),timeout:proofCollection?180000:['managed-runtime','rollback','maintenance'].includes(input.action)?240000:45000});
 if(!text.trim())throw Error('Guest transport returned no control result');
 let result;try{result=JSON.parse(text);}catch{throw Error('Guest transport returned an invalid control result');}
 if(result.deviceId!==id)throw Error('Device result mismatch');if(result.featureFailure){const error=Error('Original feature collection blocked');error.featureReason=result.featureFailure;throw error;}return proofCollection?result:verifyPublicAlias(id,result);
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
 for(const reason of ['windows-vm-not-running','windows-vm-integration-unavailable','windows-vm-preflight-unavailable'])if(message.includes(reason))return reason;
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
 if(!inventory)logger.error('Inventory '+observation.status+' for '+id+' — '+reason);
 return inventory;
}
const ownedFeatureChecks=new Map();
async function observeFeatureAcceptance(){
 const {checks}=await api({action:'feature-pending',...(process.platform==='win32'?{platform:'win',nativeDeviceId:'ecc0ab8810cb1ebf'}:{})});
 if(!Array.isArray(checks)||checks.length>20)throw Error('Invalid pending feature workflow list');
 const devices=trustedDevices(),steps=['terminal-open','terminal-view','search-paths','search-content','search-unknown','terminal-close','aide-hello','recent-chats','aide-work','proxy-response','delegation-check'];
 for(const proposed of checks.slice(0,4)){
  if(stopping)break;
  const device=devices[proposed.deviceId];
  if(!device?.connection||proposed.physicalHost!==(device.rolloutHostDns||device.dns)||proposed.deviceFingerprint!==device.deviceIdentity.publicKeyFingerprint)throw Error('Original feature device route changed');
  // Claim is durable before dispatch; an unconfirmed claim is never replayed.
  let check;
  const key=proposed.deploymentId+':'+proposed.deviceId,cached=ownedFeatureChecks.get(key);
  try{
   const claimed=cached&&cached.revision===proposed.revision&&cached.leaseExpiresAt>Date.now()?{check:cached}:await api({action:'feature-claim',deploymentId:proposed.deploymentId,deviceId:proposed.deviceId,expectedRevision:proposed.revision});
   check=claimed.check;
   let receipt;
   if(check.buildMode==='managed-runtime'){
    const baseline=check.runtimeBaseline;if(!baseline)throw Error('Original feature runtime baseline required');
    receipt=await require('./pipeline-managed-runtime.cjs').readManagedRuntime(path.join(releaseState(check.releaseId),'candidates',check.releaseId,'payload'),{buildMode:'managed-runtime',sha:check.sourceCommit,receiptDigest:check.releaseReceiptDigest,baselineReleaseId:baseline.releaseId,baselineSource:baseline.source,baselineBuildMode:baseline.buildMode,baselineReceiptDigest:baseline.receiptDigest},device.platform,config);
   }else receipt=await readAdmittedRelease({stateDirectory:releaseState(check.releaseId),releaseId:check.releaseId,platform:device.platform,source:check.sourceCommit,parentReceiptDigest:check.releaseReceiptDigest,allowUnsignedWindows:device.platform==='win'&&config.allowUnsignedWindows===true,allowUnnotarizedManagedMac:device.platform==='mac'&&check.buildMode==='managed-shell'});
   const inspect=await deviceInventory(check.deviceId,{action:'feature-check',check,packageSha256:receipt.sha256});
   const unresolved=inspect.records?.some(r=>r.approvalPending||r.state==='pending');
   const missingAttempt=steps.some(step=>check.steps[step].phase!=='prepared'&&inspect.records?.find(r=>r.executionId===check.steps[step].executionId)?.state==='absent');
   const step=!unresolved&&!missingAttempt&&inspect.scopeState==='ready'?steps.find(step=>check.steps[step].phase==='prepared'):undefined;
   const admittedStep=step&&!inspect.blockedSteps?.includes(step)?step:undefined;
   let observation=inspect;
   if(admittedStep){
    const step=admittedStep;
    const admitted=await api({action:'feature-attempt',deploymentId:check.deploymentId,deviceId:check.deviceId,lease:check.lease,expectedRevision:check.revision,step});check=admitted.check;
    observation=await deviceInventory(check.deviceId,{action:'feature-check',check,step,packageSha256:receipt.sha256});
   }
   const observed=await api({action:'feature-observe',deploymentId:check.deploymentId,deviceId:check.deviceId,lease:check.lease,expectedRevision:check.revision,observation});
   if(observed.check.lease)ownedFeatureChecks.set(key,observed.check);else ownedFeatureChecks.delete(key);
  }catch(error){
   ownedFeatureChecks.delete(key);
   if(!check){logger.error('Original feature owner busy or changed for '+proposed.deviceId);continue;}
   const reason=error.featureReason??classifyFeatureFailure(String(error.message));
   try{await api({action:'feature-block',deploymentId:check.deploymentId,deviceId:check.deviceId,lease:check.lease,expectedRevision:check.revision,reason});}catch{/* Original lease/revision is authoritative; no replay. */}
   logger.error('Feature workflow blocked or outcome unconfirmed; original execution IDs retained for '+proposed.deviceId);
  }
 }
}
const hostAcceptanceArtifacts=new Map();
async function observeHostAcceptance(){
 const {checks}=await api({action:'host-feature-pending',...(process.platform==='win32'?{platform:'win',nativeDeviceId:'ecc0ab8810cb1ebf'}:{})});if(!Array.isArray(checks)||checks.length>4)throw Error('Invalid host acceptance list');const devices=trustedDevices();
 for(const proposed of checks){let check;try{
  const device=devices[proposed.deviceId];if(!device?.connection||proposed.physicalHost!==(device.rolloutHostDns||device.dns)||proposed.deviceFingerprint!==device.deviceIdentity.publicKeyFingerprint)throw Error('Original host acceptance identity differs');
  check=(await api({action:'host-feature-claim',deploymentId:proposed.deploymentId,deviceId:proposed.deviceId,expectedRevision:proposed.revision})).check;
  const host=require('./pipeline-host-controller-update.cjs'),binding=host.selectHostControllerAcceptance(config,check,devices,config.stateDirectory);
  const windowsUnsignedAdmission=host.unsignedHostControllerAcceptance(config,check,devices,binding,config.stateDirectory);
  const artifactKey=check.releaseId+':'+device.platform+':'+check.releaseReceiptDigest;let artifact=hostAcceptanceArtifacts.get(artifactKey);if(!artifact){artifact=await host.admitHostControllerInstaller(binding,device.platform,windowsUnsignedAdmission!==null);if(hostAcceptanceArtifacts.size>=16)hostAcceptanceArtifacts.delete(hostAcceptanceArtifacts.keys().next().value);hostAcceptanceArtifacts.set(artifactKey,artifact);}artifact.assertUnchanged();
  if(artifact.manifest.sha256!==check.installerSha256||artifact.manifest.sourceCommit!==check.hostSource)throw Error('Exact installed package binding differs');
  const guest=await deviceInventory(check.deviceId,{action:'host-feature-check',check,packageSha256:null});
  const executable=config.hostAcceptanceNodeExecutables?.[check.deviceId];
  const physicalUser=require('./pipeline-host-controller-transport.cjs').hostSshUser(device.connection),input={deviceId:check.deviceId,physicalHost:check.physicalHost,deviceFingerprint:check.deviceFingerprint,hostSource:check.hostSource,installerSha256:check.installerSha256,windowsPublisher:artifact.windowsPublisher??null,windowsUnsignedAdmission,executionIds:Object.values(check.steps).map(s=>s.executionId)};
  const script='Promise.resolve(('+require('./pipeline-host-bridge-evidence.cjs').collectHostBridgeEvidence.toString()+')('+JSON.stringify(input)+')).then(r=>process.stdout.write(JSON.stringify(r))).catch(()=>{process.stderr.write("Original host bridge evidence unavailable");process.exitCode=1;})';
  const runtime=require('./pipeline-host-bridge-runtime.cjs'),command=process.platform==='win32'?null:runtime.hostBridgeCommand({platform:device.platform,executable,hostSource:check.hostSource,script});
  artifact.assertUnchanged();let text;
  if(process.platform==='win32'){
   const scope=await require('./pipeline-local-windows-guest.cjs').captureLocalWindowsGuest(check.deviceId,device);
   try{text=await run(process.execPath,['-'],{capture:true,input:script,timeout:120000});scope.assert();}finally{scope.close();}
  }else text=await run('ssh',['-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ForwardAgent=no','-o','ConnectTimeout=10',physicalUser+'@'+check.physicalHost,command],{capture:true,input:runtime.hostBridgeInput({platform:device.platform,script}),timeout:120000});const observed=JSON.parse(text);
  // Re-read current authenticated guest after physical host inspection; an old
  // generation snapshot cannot be returned with a fresh host timestamp.
  const fresh=await deviceInventory(check.deviceId,{action:'host-feature-check',check,packageSha256:null});if(fresh.pid!==guest.pid||fresh.sourceCommit!==guest.sourceCommit||fresh.generationId!==guest.generationId)throw Error('Original serving generation changed');
  await api({action:'host-feature-observe',deploymentId:check.deploymentId,deviceId:check.deviceId,lease:check.lease,expectedRevision:check.revision,observation:{host:observed,guest:fresh}});
 }catch(error){if(!check)continue;try{await api({action:'host-feature-block',deploymentId:check.deploymentId,deviceId:check.deviceId,lease:check.lease,expectedRevision:check.revision,reason:String(error.message)==='Original serving generation changed'||['source-mismatch','identity-mismatch'].includes(error.featureReason)?'source-mismatch':error.featureReason?'sdk-unavailable':'host-unavailable'});}catch{}logger.error('Original host acceptance blocked; persisted execution IDs preserved for '+proposed.deviceId);}}
}
async function observeMaintenance(probe=deviceInventory){
 const {jobs}=await api({action:'maintenance-pending'});
 if(!Array.isArray(jobs)||jobs.length>20)throw Error('Invalid pending cleanup list');
 const devices=trustedDevices();
 for(const job of jobs){
  if(stopping)break;
  if(process.platform==='win32'&&Array.isArray(job?.deviceIds)&&(job.deviceIds.length!==1||job.deviceIds[0]!=='ecc0ab8810cb1ebf'))continue;
  if(!job||typeof job.id!=='string'||! /^[A-Za-z0-9._-]{1,128}$/.test(job.id)||!Array.isArray(job.deviceIds)||job.deviceIds.length>20||new Set(job.deviceIds).size!==job.deviceIds.length||job.deviceIds.some(id=>!devices[id]||!job.maintenance?.[id]))throw Error('Invalid pending cleanup binding');
  const outcomes=await Promise.allSettled(job.deviceIds.map(id=>probe(id,{action:'maintenance-status',id:job.id})));
  const completions=[];
  for(let i=0;i<outcomes.length;i++){
   const outcome=outcomes[i],receipt=job.maintenance[job.deviceIds[i]];
   if(outcome.status==='rejected'){logger.error('Cleanup completion unavailable for '+job.deviceIds[i]);continue;}
   const result=outcome.value;
   if(result.deviceId!==job.deviceIds[i]||result.taskId!==receipt.taskId||result.runId!==receipt.runId)throw Error('Cleanup completion does not match its launch receipt');
   completions.push(result);
  }
  if(completions.length)await api({action:'maintenance-observe',jobId:job.id,completions});
 }
}
async function watchDevices(){
 const deviceIds=Object.keys(trustedDevices()).filter(id=>process.platform!=='win32'||id==='ecc0ab8810cb1ebf');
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
   try{await action();}catch(error){if(!stopping)logger.error(describeError(error));}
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
 logger.log('PIPELINE_EMERGENCY_BUILD_CAPACITY_OVERRIDE '+JSON.stringify(safeAudit));
 return {audit,ledgerPath};
}
function sourceEnvironment(job, workspace, source) {
 const file=path.join(workspace.root,'source-provenance.json');
 const value={version:1,jobId:job.id,sourceRoot:source,sourceCommit:job.sha,sourceTree:git(['rev-parse',job.sha+'^{tree}'])};
 fs.mkdirSync(workspace.root,{recursive:true,mode:0o700});
 fs.writeFileSync(file,JSON.stringify(value)+'\n',{mode:0o600});
 return {AGLIT_DEPLOY_COMMITTED_SOURCE:'1',AGLIT_DEPLOY_SOURCE_COMMIT:job.sha,AGLIT_DEPLOY_SOURCE_GIT_ROOT:config.repo,AGLIT_DEPLOY_SOURCE_MANIFEST:file,AGLIT_DEPLOY_SOURCE_BRANCH:job.sourceBranch||'master',AGLIT_DEPLOY_ALLOW_PREPARED_REUSE:'1'};
}
async function enableLaneCache(job){
 if(!['build','resource-release'].includes(job.action)||pipelineCache)return;
 try{pipelineCache=await require('./pipeline-durable-cache.cjs').startPipelineCache(config,job,value=>logger.log(value),{lane:pipelineLane});}
 catch{logger.error('Lane Nx cache unavailable; persistent compiler/dependency caches remain enabled');pipelineCache={env:{NX_DAEMON:'false',NX_SKIP_NX_CACHE:'false',NX_SKIP_REMOTE_CACHE:'true'},close:async()=>{}};}
}
async function candidate(job){
 const releaseId=job.action==='build'?job.id:job.releaseId;
 if(!/^[A-Za-z0-9._-]+$/.test(releaseId)||! /^[a-f0-9]{40}$/.test(job.sha))throw Error('Invalid candidate');
 const dir=path.join(job.action==='build'?artifacts:releaseState(releaseId),'candidates',releaseId),workspace=buildWorkspace(config,releaseId),payload=path.join(dir,'payload');
 let source;
 if(job.action==='build'){
  if(!job.sourceBranch){
   await run('git',['fetch','origin','master']);
   git(['merge-base','--is-ancestor',job.sha,'origin/master']);
  }
  fs.mkdirSync(dir,{recursive:true});fs.mkdirSync(workspace.root,{recursive:true,mode:0o700});
  fs.writeFileSync(workspace.manifest,JSON.stringify({version:2,jobId:job.id,source:job.sha,state:'preparing',buildMode:job.buildMode||'native',outputs:workspace.outputs,retainedCandidate:payload,createdAt:Date.now(),ownerPid:process.pid,children:[],finished:false})+'\n',{flag:'wx',mode:0o600});
  activeBuild=workspace;
  pipelineLane=await acquireLane({config,job,run,authorize:()=>api({action:'authorize',jobId:job.id,lease:job.lease}),outputs:workspace.outputs});
  await enableLaneCache(job);
  source=pipelineLane.source;
 }
 if(job.action!=='build'){
  // Artifact identity stays release-specific; tooling and dependency links do not.
  pipelineLane=await acquireLane({config,job:{...job,resourceId:'deployment-tools'},run,authorize:()=>api({action:'authorize',jobId:job.id,lease:job.lease}),outputs:workspace.outputs});
  source=pipelineLane.source;
 }
 if(execFileSync('git',['rev-parse','HEAD'],{cwd:source,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim()!==job.sha)throw Error('Candidate tooling revision mismatch');
 if(!fs.existsSync(path.join(source,'scripts/deploy/pipeline-artifacts.cjs')))throw Error('Candidate predates pipeline artifact support');
 const receipt=path.join(payload,'receipt.json');
 if(job.action!=='build'&&(!fs.existsSync(receipt)||crypto.createHash('sha256').update(fs.readFileSync(receipt)).digest('hex')!==job.receiptDigest))throw Error('Candidate receipt mismatch');
 const provenance=sourceEnvironment(job,workspace,source);
 return {source,payload,receipt,workspace,provenance,lane:pipelineLane};
}
function admittedArchive(job,platform){
 return readAdmittedRelease({stateDirectory:releaseState(job.releaseId),releaseId:job.releaseId,platform,source:job.sha,parentReceiptDigest:job.receiptDigest,allowUnsignedWindows:platform==='win'&&config.allowUnsignedWindows===true,allowUnnotarizedManagedMac:platform==='mac'&&job.buildMode==='managed-shell'});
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
async function execute(job,supervision=null){
 const jobStartedAt=Date.now();
 const hostBuild=job.action==='build'&&job.deploymentTarget==='host-controller';
 if(hostBuild){if(hostNativeCustody?.closures.size)throw Error('Prior host native child custody unresolved');hostNativeCustody={closures:new Set(),uncertain:false};}
 let closeJobTooling,closePreparedTooling,closeDiskGuard,diskPressure,failedHostAcknowledged=false,finishedHostManifest=false;
 const completeJob=async body=>{
  const download=['customer-download-mac','customer-download-win'].includes(job.resourceId);
  const result=download?await supervision?.completeNative({success:body.success,...(body.resourceReceipt?{resourceReceipt:body.resourceReceipt}:{}),...(body.reconciliation?{reconciliation:body.reconciliation}:{}),...(body.error?{error:body.error}:{})}):await api(body);
  if(download&&!result)throw Error('Original native completion supervisor required');
  if(supervision&&body.action==='complete'&&result.job?.id===job.id&&result.job.sha===job.sha&&['succeeded','failed','uncertain'].includes(result.job.state))supervision.completed();
  if(hostBuild&&body.success===false&&result.job?.id===job.id&&result.job.sha===job.sha&&result.job.action==='build'&&result.job.deploymentTarget==='host-controller'&&result.job.state==='failed')failedHostAcknowledged=true;
  if(activeResource&&typeof body.success==='boolean'){
   try{acknowledgeResourceCompletion(activeResource.workspace,{success:body.success,resourceReceipt:body.resourceReceipt,completion:result,publicationSettlement:body.success===true?(download?require('./pipeline-customer-download-release.cjs').publicationSettlement({workspace:activeResource.workspace,job,completion:result,resourceReceipt:body.resourceReceipt}):publicationSettlement({workspace:activeResource.workspace,sourceRoot:activeResource.sourceRoot,job,completion:result,resourceReceipt:body.resourceReceipt})):null});}
   catch{activeResource.trackingFailed=true;logger.error('Resource completion evidence unconfirmed; original artifacts preserved');}
  }
  if(body.success===true&&closeJobTooling){
   try{closeJobTooling();closeJobTooling=undefined;}catch{logger.error('Completed job tooling pin retained; lifecycle finalization deferred');}
  }
  if(body.success===true&&closePreparedTooling&&result.job?.id===job.id&&result.job.sha===job.sha&&result.job.state==='succeeded'){
   try{closePreparedTooling();closePreparedTooling=undefined;}catch{logger.error('Prepared listener tooling pin retained; lifecycle finalization deferred');}
  }
  return result;
 };
 let lostLease=false,heartbeatPending=false,executionFinished=false,lastConfirmedLease=Date.now();
 supervision?.onLost(()=>{lostLease=true;stop();});
 supervision?.onCapacityPressure(error=>{diskPressure=error;logger.error(error.message);stop();});
 const heartbeat=supervision?null:setInterval(async()=>{
  if(heartbeatPending)return;heartbeatPending=true;
  const sentAt=Date.now();
  try{await api({action:'heartbeat',jobId:job.id,lease:job.lease});lastConfirmedLease=sentAt;}
  catch(error){
   if(executionFinished)return;
   // Retry transient transport errors within the confirmed lease; never run beyond it.
   if([401,403,409].includes(error.status)||Date.now()-lastConfirmedLease>=65000){lostLease=true;stop();}
   else logger.error('Heartbeat temporarily unavailable; retrying within the runner lease');
  }finally{heartbeatPending=false;}
 },15000);
 const leaseDeadline=supervision?null:setInterval(()=>{if(Date.now()-lastConfirmedLease>=60000){lostLease=true;stop();}},5000);
 const results=[],maintenance=[];let useMarker,hostControllerReceipts=[];
 const authorize=async()=>{if(diskPressure)throw diskPressure;if(lostLease||stopping)throw Error('Runner lease lost');return await api({action:'authorize',jobId:job.id,lease:job.lease});};
 try{
  if(['build','resource-release','canary','promote'].includes(job.action)&&!job.listenerUpdateOnly){diskWatchActive=true;if(!supervision?.managesCapacity)closeDiskGuard=diskBudget.watch(config,error=>{diskPressure=error;logger.error(error.message);stop();});}
  await authorize();
  closeJobTooling=require('./pipeline-tooling-retention.cjs').registerTooling(config,undefined,job.id);
  if(job.listenerInspectionOnly===true){
   const listenerHandoffInspection=await (process.platform==='win32'
     ?require('./pipeline-windows-listener-handoff.cjs').inspectUnmutatedWindowsListenerHandoff({config,configPath,job,authorize})
     :require('./pipeline-listener-update.cjs').inspectUnmutatedListenerHandoff({config,configPath,job,authorize}));
   await completeJob({action:'complete',jobId:job.id,lease:job.lease,success:true,results:[],listenerHandoffInspection});return;
  }
  if(job.action==='reconcile'&&job.reconciliationTargetAction==='build'&&job.deploymentTarget==='host-controller'){
   if(buildPlatform!==(job.listenerPlatform??'mac'))throw Error('Original qualified native build listener required');
   await authorize();
   const reconciliation=buildPlatform==='win'?await require('./pipeline-windows-host-build-recovery.cjs').inspect(config,configPath,job):JSON.parse(await run(process.execPath,[path.join(__dirname,'pipeline-host-build-recovery.cjs')],{capture:true,input:JSON.stringify(job),timeout:60000}));
   await completeJob({action:'complete',jobId:job.id,lease:job.lease,success:true,results:[],reconciliation});return;
  }
  if(job.action==='reconcile'&&job.reconciliationTargetAction==='resource-release'){
   const downloadPlatform=require('./pipeline-customer-download-producer.cjs').platformFor(job.resourceId);
   if(buildPlatform!==(downloadPlatform??'mac'))throw Error('Resource inspection requires its original native build platform');
   await authorize();
   const raw=await run(process.execPath,[path.join(__dirname,'pipeline-resource-recovery.cjs')],{capture:true,input:JSON.stringify(job),timeout:downloadPlatform?1800000:60000});
   const reconciliation=JSON.parse(raw);
   await completeJob({action:'complete',jobId:job.id,lease:job.lease,success:true,results:[],reconciliation});
   return;
  }
  if(job.action==='resource-release'){
   const downloadPlatform=require('./pipeline-customer-download-producer.cjs').platformFor(job.resourceId);
   if(buildPlatform!==(downloadPlatform??'mac')||job.deviceIds.length||!/^[a-f0-9]{40}$/.test(job.sha)||!['public-worker','testflight','google-play','website','web-app','model-proxy','customer-download-mac','customer-download-win'].includes(job.resourceId)||downloadPlatform&&job.customerDownloadProducer?.platform!==downloadPlatform)throw Error('Invalid native resource release');
   await authorize();
   const workspace=beginResourceLifecycle(config,job);
   activeResource={workspace,childClosures:new Set(),trackingFailed:false};
   let source;
   if(job.listenerUpdateOnly){
    const intent=await api({action:'authorize',jobId:job.id,lease:job.lease});
    if(job.resourceId!=='public-worker'||intent.authorized!==false||intent.listenerUpdateOnly!==true||intent.listenerPreparationAuthorized!==true||intent.sourceSha!==job.sha)throw Error('Original listener preparation intent required');
    // Prepare the intended immutable successor once, without a second full
    // per-job tooling clone or touching the public-api publication lane.
    const prepared=await require('./pipeline-listener-update.cjs').prepareListenerSource({config,source:job.sha,jobId:job.id,run});
    source=prepared.sourceRoot;closePreparedTooling=prepared.closeTooling;
   }else{
    pipelineLane=await acquireLane({config,job,run,authorize,outputs:workspace.outputs});
    await enableLaneCache(job);
    recordResourceLane(workspace,pipelineLane);
    source=pipelineLane.source;
   }
   activeResource.sourceRoot=source;
   // The exclusive lane owns its refs. Never race another worker's fetch in
   // the shared operator repository before entering this custody boundary.
   const gitEnv={AGLIT_PIPELINE_SOURCE_GITHUB_EXECUTABLE:config.githubExecutable||'gh',GIT_TERMINAL_PROMPT:'0'};
   if(!job.listenerUpdateOnly){
    await run('git',['fetch','--no-tags','--no-auto-maintenance','--no-recurse-submodules','origin','master'],{cwd:source,env:gitEnv,capture:true});
    await run('git',['merge-base','--is-ancestor',job.sha,'FETCH_HEAD'],{cwd:source,capture:true});
   }
   const authorization=path.join(workspace.root,'release-authorization.json');
   fs.writeFileSync(authorization,JSON.stringify({jobId:job.id,lease:job.lease,configPath}),{flag:'wx',mode:0o600});
   if(process.platform==='win32')await require('./pipeline-windows-private.cjs').ensurePrivateDirectory(workspace.outputs,authorize);else fs.mkdirSync(workspace.outputs,{recursive:true,mode:0o700});
   const env={...sourceEnvironment(job,workspace,source),NX_DAEMON:'false',AGLIT_DEPLOY_CONFIG_ROOT:config.operatorConfigRoot||config.repo,AGLIT_DEPLOY_SOURCE_REVISION:job.sha,...(pipelineLane?{AGLIT_DEPLOY_WORK_DIR:pipelineLane.cache}:{}),NX_CACHE_DIRECTORY:path.join(workspace.cache,'nx',process.platform+'-'+process.arch),AGLIT_PIPELINE_RESOURCE_JOB_ID:job.id,AGLIT_PIPELINE_RELEASE_AUTHORIZATION:authorization};
   try{
    if(!job.listenerUpdateOnly)markResourcePublicationPending(workspace);
    if(job.listenerUpdateOnly){
     // The selected revision repeats explicit preparation authorization before
     // private handoff; it never enters build/dependency/publication adapters.
     await run(process.execPath,[path.join(source,'scripts/deploy/pipeline-resource-release.cjs'),job.resourceId,workspace.outputs],{cwd:source,env});
    }else await run(process.execPath,['scripts/deploy/with-heavy-deploy-lease.js','--label','pipeline-resource-'+job.id,'--wait-ms','7200000','--',process.execPath,path.join(__dirname,'pipeline-build-and-run.cjs'),job.resourceId,process.execPath,'scripts/deploy/pipeline-resource-release.cjs',job.resourceId,workspace.outputs],{cwd:source,env});
    // The native child has closed. Record its actual publication outcome under
    // the original running lease even if a newer source arrived after admission.
    const receiptFile=path.join(workspace.outputs,'resource-receipt.json'),receipt=JSON.parse(fs.readFileSync(receiptFile,'utf8'));
    if(receipt.jobId!==job.id||receipt.sha!==job.sha||receipt.resourceId!==job.resourceId)throw Error('Resource receipt does not match the queued source');
    const resourceReceipt={jobId:job.id,sha:job.sha,resourceId:job.resourceId,receiptDigest:crypto.createHash('sha256').update(fs.readFileSync(receiptFile)).digest('hex'),verifiedAt:Date.now(),evidence:receipt.evidence,...(downloadPlatform?{customerDownload:receipt.customerDownload}:{})};
    await completeJob({action:'complete',jobId:job.id,lease:job.lease,success:true,resourceReceipt});
   }finally{fs.rmSync(authorization,{force:true});}
   return;
  }
  const registered=trustedDevices();if(job.deviceIds.some(id=>!registered[id]))throw Error('Job targets differ from trusted registry');
  if(job.action==='maintenance'){
   if(job.deviceIds.length!==1)throw Error('Maintenance requires one explicit registered device');
   await authorize();
   const receipt=await deviceInventory(job.deviceIds[0],job);
   if(receipt?.kind==='aglit-native-deploy-capacity-v1'){
    const fields=['kind','state','deviceId','physicalHost','deviceFingerprint','checkedAt','diskFreeBytes','minimumFreeBytes'],device=registered[job.deviceIds[0]];
    if(!job.workflowForDeploy||Object.keys(receipt).length!==fields.length||Object.keys(receipt).some(key=>!fields.includes(key))||receipt.state!=='capacity-satisfied'||receipt.deviceId!==job.deviceIds[0]||receipt.physicalHost!==(device.rolloutHostDns||device.dns)||receipt.deviceFingerprint!==device.deviceIdentity.publicKeyFingerprint||!Number.isSafeInteger(receipt.checkedAt)||receipt.checkedAt<job.createdAt-120000||Math.abs(Date.now()-receipt.checkedAt)>120000||receipt.minimumFreeBytes!==50e9||!Number.isSafeInteger(receipt.diskFreeBytes)||receipt.diskFreeBytes<50e9)throw Error('Invalid original deploy capacity receipt');
    await completeJob({action:'complete',jobId:job.id,lease:job.lease,success:true,maintenanceCapacity:[receipt]});
    return;
   }
   const fields=['deviceId','taskId','runId','sessionId','requestedAt','state','diskFreeBytesBefore','minimumFreeBytes'];
   if(!receipt||Object.keys(receipt).some(key=>!fields.includes(key))||receipt.deviceId!==job.deviceIds[0]||receipt.state!=='requested'||receipt.minimumFreeBytes!==50000000000||!Number.isSafeInteger(receipt.requestedAt)||receipt.requestedAt<job.createdAt-120000||receipt.requestedAt>Date.now()+120000||!(receipt.diskFreeBytesBefore===null||Number.isSafeInteger(receipt.diskFreeBytesBefore)&&receipt.diskFreeBytesBefore>=0))throw Error('Invalid maintenance launch receipt');
   for(const key of ['taskId','runId','sessionId'])if(!(key==='sessionId'&&receipt[key]===undefined)&&(typeof receipt[key]!=='string'||!/^[A-Za-z0-9._-]{1,128}$/.test(receipt[key])))throw Error('Invalid maintenance task binding');
   maintenance.push(receipt);
   // Acceptance records a task launch. Capacity and actual cleanup completion
   // remain independently observed; do not invent an inventory result here.
   await completeJob({action:'complete',jobId:job.id,lease:job.lease,success:true,maintenance});
   return;
  }
  if(job.action==='reconcile'&&job.deploymentTarget==='host-controller'&&['canary','promote'].includes(job.reconciliationTargetAction)){
   if(process.platform!=='darwin'||!Number.isSafeInteger(job.reconciliationTargetCreatedAt)||!job.deviceIds.length||job.deviceIds.some(id=>registered[id]?.platform!=='mac'))throw Error('Original Mac host reconciliation required');
   const host=require('./pipeline-host-controller-update.cjs'),transport=require('./pipeline-host-controller-transport.cjs');
   const originalJob={...job,id:job.targetJobId,action:job.reconciliationTargetAction,createdAt:job.reconciliationTargetCreatedAt};
   const binding=host.selectHostControllerUpdate(config,originalJob,registered,config.stateDirectory);
   const processState=()=>{const text=execFileSync('/bin/ps',['-axo','pid=,ppid=,args='],{encoding:'utf8',timeout:5000,maxBuffer:4000000});return runnerOperationState(job.targetJobId,job.reconciliationTargetAction)==='idle'&&!text.split('\n').some(line=>/install-shared-host-controller\.sh|aglit-host-installer\.[A-Za-z0-9]{8}/.test(line));};
   if(!processState())throw Error('Original host installer operation remains active or unknown');
   const receipts=[],preservedGuests=[];
   for(const id of job.deviceIds){
    await authorize();const device=registered[id],artifact=await host.admitHostControllerInstaller(binding,device.platform,false);
    const recovered=await transport.reconcileHostControllerInstallation({job,originalJob,id,device,artifact,run,authorize,stateDirectory:config.stateDirectory});
    const current=await deviceInventory(id),prior=recovered.preservedGuest;
    if(current.supervisorPid!==prior.supervisorPid||current.activeGenerationId!==prior.activeGenerationId||current.untrackedRuntimeCount!==0||!current.generations.some(g=>g.id===prior.activeGenerationId&&g.live))throw Error('Original serving guest changed; installation quarantine retained');
    receipts.push(recovered.receipt);preservedGuests.push(prior);results.push(current);
   }
   if(!processState())throw Error('Host installation process closure unconfirmed');
   await authorize();
   await completeJob({action:'complete',jobId:job.id,lease:job.lease,success:true,results,reconciliation:{targetJobId:job.targetJobId,expectedUpdatedAt:job.expectedUpdatedAt,checkedAt:Date.now(),runnerState:'idle',devices:[],hostInstallations:{releaseId:job.releaseId,releaseReceiptDigest:job.receiptDigest,nativeChildrenClosed:true,receipts,preservedGuests}}});return;
  }
  let build;
  if(job.deploymentTarget==='host-controller'){
   const host=require('./pipeline-host-controller-update.cjs');
   let binding;
   const recipeJob=Object.hasOwn(job,'hostProducerRecipeId')||Object.hasOwn(job,'hostProducerAdmission');
   if(job.action==='build'&&(recipeJob||config.hostControllerProducers!==undefined)){
    const producer=require('./pipeline-host-producer.cjs');
    const admission=recipeJob?require('./pipeline-host-producer-admission.cjs'):null;
    const selected=admission?admission.materialize({config,job,registered,platform:buildPlatform}):producer.select(config,job,registered,buildPlatform);
    await producer.admitInputs(selected);await authorize();
    const workspace=buildWorkspace(config,job.id);fs.mkdirSync(workspace.root,{recursive:true,mode:0o700});
    fs.writeFileSync(workspace.manifest,JSON.stringify({version:2,jobId:job.id,source:job.sha,state:'preparing',buildMode:'host-controller',outputs:workspace.outputs,createdAt:Date.now(),ownerPid:process.pid,children:[],finished:false})+'\n',{flag:'wx',mode:0o600});
    activeBuild=workspace;
    pipelineLane=await acquireLane({config,job:{...job,resourceId:'host-app'},run,authorize,outputs:workspace.outputs});
    await enableLaneCache(job);
    const source=pipelineLane.source;
    if(admission)admission.assertSource(job,source);
    // Record absence and exact per-job paths before any compiler/packager runs.
    // A later closed failure may capture only this original native ownership.
    {const manifest=JSON.parse(fs.readFileSync(workspace.manifest,'utf8'));saveManifest(workspace,{...manifest,hostOutputPlan:require('./pipeline-host-retention.cjs').planOutputs(config,job,source)});}
    if(!job.sourceBranch){
     await run('git',['fetch','--no-tags','--no-auto-maintenance','origin','master'],{cwd:source,capture:true});
     await run('git',['merge-base','--is-ancestor',job.sha,'FETCH_HEAD'],{cwd:source,capture:true});
    }
    await installDependencies({lane:pipelineLane,job,run,authorize,stopped:()=>stopping||lostLease,log:value=>logger.log(value)});
    binding=host.parseHostControllerUpdate({...await producer.produce({producer:selected,job,source,workspace,run,authorize,log:value=>logger.log(value),allowUnsignedWindows:config.allowUnsignedWindows===true,dependencyRoot:config.runnerDependencyRoot||config.repo}),...(admission?{hostProducerAdmission:job.hostProducerAdmission}:{})});
   }else{
    await require('./pipeline-host-artifact-import.cjs').importHostControllerRelease({config,job,registered,run,authorize});
    binding=host.selectHostControllerUpdate(config,job,registered,config.stateDirectory);
   }
   await authorize();
   // These are the same customer producer artifacts, never guest runtime ZIPs.
   // Native publisher/OS admission runs on the original host before replacement.
   const admitted={};for(const platform of Object.keys(binding.installers))admitted[platform]=await host.admitHostControllerInstaller(binding,platform,config.allowUnsignedWindows===true);
   if(job.action==='build'){
    const sealed=await host.sealHostControllerRelease(config,job,binding,admitted,registered,config.allowUnsignedWindows===true);await authorize();
    if(activeBuild){const manifest=JSON.parse(fs.readFileSync(activeBuild.manifest,'utf8'));saveManifest(activeBuild,{...manifest,state:'admitted',admittedAt:Date.now(),receiptDigest:sealed.receiptDigest,hostOwnedOutputs:require('./pipeline-host-retention.cjs').recordOutputs(config,job,pipelineLane.source)});}
    const hostControllerInstallers=Object.fromEntries(Object.entries(admitted).map(([platform,artifact])=>[platform,{sourceCommit:artifact.manifest.sourceCommit,installerSha256:artifact.manifest.sha256,installedVersion:artifact.manifest.version,...(binding.installers[platform].hostInputSha256?{requestedSourceCommit:job.sha,hostInputSha256:binding.installers[platform].hostInputSha256}:{})}]));
    build={receiptDigest:sealed.receiptDigest,...(job.hostProducerAdmission?{hostProducerAdmissionSha256:job.hostProducerAdmission.admissionSha256}:{}),packages:[],modes:Object.fromEntries(Object.keys(admitted).map(platform=>[platform,'full'])),hostControllerInstallers};
    await completeJob({action:'complete',jobId:job.id,lease:job.lease,success:true,results:[],build});return;
   }
   hostControllerReceipts=[];const originalGuests={};
   for(const id of job.deviceIds){
    await authorize();const device=registered[id];originalGuests[id]=await deviceInventory(id);
    const receipt=await require('./pipeline-host-controller-transport.cjs').installPipelineHostController({job,id,device,artifact:admitted[device.platform],run,authorize,stateDirectory:config.stateDirectory,allowUnsignedWindows:config.allowUnsignedWindows===true});
    hostControllerReceipts.push(receipt);logger.log('Installed shared host controller for '+id+' at '+receipt.sourceCommit+'; guest runtime acceptance remains separate');
   }
   // Renew every successful host observation after serial installation.
   // These are read-only native admissions, not another installation attempt.
   hostControllerReceipts=await Promise.all(hostControllerReceipts.map(receipt=>receipt.refresh()));
   const preservedGuests=await Promise.all(job.deviceIds.map(id=>deviceInventory(id)));
   for(const current of preservedGuests){const before=originalGuests[current.deviceId],oldGeneration=before.generations.find(value=>value.id===before.activeGenerationId&&value.live),newGeneration=current.generations.find(value=>value.id===current.activeGenerationId&&value.live);if(current.supervisorPid!==before.supervisorPid||current.activeGenerationId!==before.activeGenerationId||!oldGeneration||!newGeneration||oldGeneration.gitCommit!==newGeneration.gitCommit||oldGeneration.pid!==newGeneration.pid)throw Error('Original guest runtime changed during host update; inspect retained host receipts');}
   fs.writeFileSync(path.join(config.stateDirectory,'host-controller-updates',job.id+'-guest-preservation.json'),JSON.stringify({jobId:job.id,sourceCommit:job.sha,observedAt:Date.now(),devices:preservedGuests.map(value=>({deviceId:value.deviceId,supervisorPid:value.supervisorPid,activeGenerationId:value.activeGenerationId}))}),{flag:'wx',mode:0o600});
   await authorize();
   // Never replace guest inventory with host source/version claims.
   await completeJob({action:'complete',jobId:job.id,lease:job.lease,success:true,results:[],hostControllerReceipts});return;
  }
  if(job.deploymentTarget!==undefined&&job.deploymentTarget!=='guest-desktop')throw Error('Unknown Pipeline deployment target');
  if(['canary','promote'].includes(job.action)&&releaseState(job.releaseId)===artifacts){
   await authorize();
   pinRelease(config,job.releaseId,job.id,process.pid);
   useMarker=path.join(artifacts,'uses',job.id+'.json');
  }
  if(job.action==='build'&&job.sourceBranch)throw Error('GitHub code-only builds are retired; select an integrated native installer revision');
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
    devices.push({deviceId,operationState,reason:operationState==='idle'?'verified':operationState==='active'?(job.deploymentTarget!=='host-controller'&&['canary','promote','rollback'].includes(job.reconciliationTargetAction)&&inventory.deploymentOperationState==='idle'&&inventory.generations.some(g=>g.id!==inventory.activeGenerationId&&g.status==='draining'&&g.live)?'retained-work-only':'active-operation'):inventory?(stale?'inventory-stale':inventory.legacyControllerVerification==='rejected'?'controller-guard-rejected':'operation-telemetry-missing'):'inventory-unavailable'});
   }
   // Default probes are read-only. Explicit legacy verification uses preserving controller guards; no process is terminated.
   const reconciliation={targetJobId:job.targetJobId,expectedUpdatedAt:job.expectedUpdatedAt,checkedAt:Date.now(),runnerState:initialRunnerState==='idle'?runnerOperationState(job.targetJobId,job.reconciliationTargetAction):initialRunnerState,devices};
   await completeJob({action:'complete',jobId:job.id,lease:job.lease,success:true,results,reconciliation});
   return;
  }
  if(job.action==='build'&&job.buildMode==='managed-runtime'){await authorize();pinRelease(config,job.baselineReleaseId,job.id,process.pid);useMarker=path.join(artifacts,'uses',job.id+'.json');}
  if(['build','canary','promote'].includes(job.action)){
   // Run guarded cleanup once for both builds and artifact-only deployments.
   // Collection precedes the worktree disk-headroom gate and archive dispatch.
   // Heavy lease + deploy lock protect active source caches, generations and owners.
   {
    await authorize();
    await run(process.execPath,[path.join(__dirname,'with-heavy-deploy-lease.js'),'--disk-mode','maintenance','--label','pipeline-cleanup-'+job.id,'--wait-ms','240000','--',process.execPath,'packages/desktop-app/scripts/deploy.js','--cleanup-only'],{env:{AGLIT_DEPLOY_CONFIG_ROOT:config.operatorConfigRoot||config.repo,AGLIT_DEPLOY_WORK_DIR:buildWorkspace(config,job.id).cache}});
   }
   if(job.action==='build')await run(process.execPath,[path.join(__dirname,'pipeline-artifact-retention.cjs'),configPath]);
   if(job.action!=='build'&&releaseState(job.releaseId)===artifacts&&!useMarker){
    await run(process.execPath,[path.join(__dirname,'pipeline-artifact-retention.cjs'),configPath,'--pin',job.releaseId,job.id,String(process.pid)]);
    useMarker=path.join(artifacts,'uses',job.id+'.json');
   }
   const c=await candidate(job);await authorize();
   if(job.action!=='build'){
    await installDependencies({lane:c.lane,job,run,runtime:true,deployment:true,authorize,stopped:()=>stopping});
   }
   const args=['packages/desktop-app/scripts/deploy.js','--managed-rollout','--pipeline-standard-archive','--no-pull','--no-bump','--skip-checks','--skip-public-api-remote-access-deploy','--skip-startup-cleanup'];
   const env={...c.provenance,AGLIT_DEPLOY_CONFIG_ROOT:config.operatorConfigRoot||config.repo,AGLIT_DEPLOY_SOURCE_REVISION:job.sha,AGLIT_PIPELINE_CANDIDATE_DIR:c.payload,AGLIT_DEPLOY_STARTUP_CLEANUP_DONE:'1',AGLIT_DEPLOY_WORK_DIR:c.workspace.cache,NX_CACHE_DIRECTORY:path.join(c.workspace.cache,'nx',process.platform+'-'+process.arch),AGLIT_MANAGED_PREFER_DELTA_TRANSFER:config.preferDeltaTransfers===false?'0':'1'};
   if(job.action==='build'){
    env.AGLIT_PIPELINE_BUILD_JOB_ID=job.id;
    const platforms=[...new Set(job.deviceIds.map(id=>registered[id].platform))];
    const nativePlatform=process.platform==='darwin'&&process.arch==='arm64'?'mac':process.platform==='win32'&&process.arch==='x64'?'win':null;
    if(platforms.length!==1||platforms[0]!==nativePlatform)throw Error('Standard archive Build requires a native builder for every selected platform');
    if(!fs.existsSync(path.join(c.source,'scripts/deploy/pipeline-archive-candidate.cjs')))throw Error('Selected source predates standard archive Build support');
    env.AGLIT_RELEASE_DIR=c.workspace.outputs;
    env.AGLIT_DEPLOY_WORK_DIR=pipelineLane.cache;
    // The common executor prepares dependencies under the existing heavy build lease.
    const capacityGrant=consumeEmergencyBuildCapacityGrant(job,c.workspace);
    // Honor the exact one-use Sev0 grant before the routine retention floor.
    // Collection still runs; ordinary builds retain their configured floor.
    if(!capacityGrant)await run(process.execPath,[path.join(__dirname,'pipeline-artifact-retention.cjs'),configPath,'--admission']);
    else {
     const disk=fs.statfsSync(artifacts);
     if(disk.bavail*disk.bsize<EMERGENCY_BUILD_FLOOR_BYTES)throw Error('Insufficient disk headroom for authorized emergency build');
    }
    if(capacityGrant){
     env.AGLIT_PIPELINE_BUILD_JOB_ID=job.id;
     env.AGLIT_PIPELINE_BUILD_SHA=job.sha;
     env.AGLIT_PIPELINE_BUILD_MANIFEST=c.workspace.manifest;
     env.AGLIT_PIPELINE_BUILD_OVERRIDE_LEDGER=capacityGrant.ledgerPath;
     env.AGLIT_PIPELINE_EMERGENCY_BUILD_CAPACITY_OVERRIDE=JSON.stringify(capacityGrant.audit);
    }
    if(job.buildMode==='managed-runtime'){
     const input=path.join(c.workspace.root,'runtime-build-input.json');
     fs.writeFileSync(input,JSON.stringify({job:{id:job.id,sha:job.sha,buildMode:job.buildMode,baselineReleaseId:job.baselineReleaseId,baselineSource:job.baselineSource,baselineBuildMode:job.baselineBuildMode,baselineReceiptDigest:job.baselineReceiptDigest},payload:c.payload,outputs:c.workspace.outputs}),{flag:'wx',mode:0o600});
     env.AGLIT_PIPELINE_RUNTIME_BUILD_INPUT=input;
     await run(process.execPath,['scripts/deploy/with-heavy-deploy-lease.js','--label','pipeline-runtime-build-'+job.id,'--wait-ms','7200000','--',process.execPath,path.join(__dirname,'pipeline-build-and-run.cjs'),'desktop',process.execPath,'scripts/deploy/pipeline-managed-runtime.cjs'],{cwd:c.source,env});
     await require('./pipeline-managed-runtime.cjs').readManagedRuntime(c.payload,job,nativePlatform,config);
    }else if(publicDesktopOneShot){
     const publicPackage=await require(path.join(c.source,'packages/pipeline-app/scripts/pipeline-public-desktop-producer.cjs')).produce({configPath,job,source:c.source,workspace:c.workspace,payload:c.payload,stateDirectory:artifacts,run,authorize,env});
     saveManifest(c.workspace,{...JSON.parse(fs.readFileSync(c.workspace.manifest,'utf8')),publicDesktopPackage:publicPackage});
     if(!fs.existsSync(c.receipt))throw Error('Public Desktop did not seal a standard archive candidate');
     await authorize();
     await readAdmittedRelease({stateDirectory:artifacts,releaseId:job.id,platform:'win',source:job.sha,parentReceiptDigest:crypto.createHash('sha256').update(fs.readFileSync(c.receipt)).digest('hex'),allowUnsignedWindows:config.allowUnsignedWindows===true});
    }else{
     // Enroll only a public verification key. The private key never enters native build output.
     if(config.runtimeRelease){const key=require('./pipeline-managed-runtime.cjs').releaseKey(config);env.AGLIT_RUNTIME_RELEASE_PUBLIC_KEY=key.publicKey;env.AGLIT_BUILD_RUNTIME_RELEASE='1';}
    if(job.buildMode==='managed-shell'){if(!config.runtimeRelease)throw Error('Managed VM shell requires the protected Pipeline runtime release key');args.push('--pipeline-managed-shell');}
    const unsignedWindows=nativePlatform==='win'&&config.allowUnsignedWindows===true;
    if(nativePlatform==='win'&&!unsignedWindows)env.AGLIT_FORCE_WIN_SIGN='1';
    await run(process.execPath,['scripts/deploy/with-heavy-deploy-lease.js','--label','pipeline-build-'+job.id,'--wait-ms','7200000','--',process.execPath,path.join(__dirname,'pipeline-build-and-run.cjs'),'desktop',process.execPath,...args,'--build-only','--os',nativePlatform,unsignedWindows?'--no-sign':'--sign'],{cwd:c.source,env});
    if(!fs.existsSync(c.receipt))throw Error('Build did not seal a standard archive candidate');
    await authorize();
    // Native admission ran inside the frozen child with its exact build dependencies.
    // Its asynchronous archive read keeps this runner's lease heartbeats live.
    await readAdmittedRelease({stateDirectory:artifacts,releaseId:job.id,platform:nativePlatform,source:job.sha,parentReceiptDigest:crypto.createHash('sha256').update(fs.readFileSync(c.receipt)).digest('hex'),allowUnsignedWindows:nativePlatform==='win'&&config.allowUnsignedWindows===true,allowUnnotarizedManagedMac:nativePlatform==='mac'&&job.buildMode==='managed-shell'});
    // The admitted archive is retained outside disposable build scratch.
    // Retention keeps this admitted build and disposes older or failed payloads.
    }
    saveManifest(c.workspace,{...JSON.parse(fs.readFileSync(c.workspace.manifest,'utf8')),state:'admitted',admittedAt:Date.now()});
    const baselinePath=path.join(config.stateDirectory,'last-build-sha');const baseline=fs.existsSync(baselinePath)?fs.readFileSync(baselinePath,'utf8').trim():null;
    const files=baseline&&/^[a-f0-9]{40}$/.test(baseline)?git(['diff','--name-only',baseline,job.sha,'--','packages']):git(['ls-tree','--name-only',job.sha+':packages']);
    const packages=[...new Set(files.split('\n').filter(Boolean).map(file=>file.startsWith('packages/')?file.split('/')[1]:file))].filter(name=>{try{git(['rev-parse',job.sha+':packages/'+name]);return true;}catch{return false;}});
    build={receiptDigest:crypto.createHash('sha256').update(fs.readFileSync(c.receipt)).digest('hex'),packages:packages.map(name=>({name,sourceDigest:git(['rev-parse',job.sha+':packages/'+name])})),modes:Object.fromEntries(Object.entries(JSON.parse(fs.readFileSync(c.receipt,'utf8')).payloads).map(([platform,p])=>[platform,p.mode]))};
    fs.writeFileSync(baselinePath,job.sha);
   }else{
    // Validate every target's admitted archive before the first installation.
    if(job.buildMode==='managed-runtime'){
     const runtimes=Object.fromEntries(await Promise.all([...new Set(job.deviceIds.map(id=>registered[id].platform))].map(async platform=>[platform,await require('./pipeline-managed-runtime.cjs').readManagedRuntime(c.payload,job,platform,config)])));
     for(const id of job.deviceIds){await authorize();results.push(await deviceInventory(id,{...job,action:'managed-runtime',runtimeArtifact:runtimes[registered[id].platform]}));}
    }else{
    const archives=Object.fromEntries(await Promise.all([...new Set(job.deviceIds.map(id=>registered[id].platform))].map(async platform=>[platform,await admittedArchive(job,platform)])));
    for(const id of job.deviceIds){
     await authorize();const platform=registered[id].platform,archive=archives[platform];
     const releaseArgs=['packages/desktop-app/scripts/deploy.js','--managed-rollout','--no-pull','--managed-release-archive',archive.archive,'--managed-release-sha256',archive.sha256,'--managed-release-source',job.sha,'--os',platform,'--managed-device',id];
     if(archive.admission==='signed-managed-vm')releaseArgs.push('--managed-release-signed-mac-vm');
     if(archive.admission==='unsigned-explicit'){logger.log('Using explicitly admitted unsigned Windows installer '+archive.sha256);releaseArgs.push('--managed-release-allow-unsigned-windows');}
     await run(process.execPath,['scripts/deploy/with-heavy-deploy-lease.js','--label','pipeline-deploy-'+job.id,'--wait-ms','240000','--',process.execPath,...releaseArgs],{cwd:c.source,env});results.push(await deviceInventory(id));
    }
   }
   }
  }else for(const id of job.deviceIds){await authorize();results.push(await deviceInventory(id,job));}
  if (results.length) {
   for (let i=0;i<results.length;i++) results[i]=await deviceInventory(results[i].deviceId);
  }
  await completeJob({action:'complete',jobId:job.id,lease:job.lease,success:true,results,...(build?{build}: {})});
 }catch(error){
  // A command may have changed serving state before failing. Preserve observed partial results.
  if(!lostLease)await completeJob({action:'complete',jobId:job.id,lease:job.lease,success:false,results,...(hostControllerReceipts.length?{hostControllerReceipts:hostControllerReceipts.filter(receipt=>Date.now()-receipt.checkedAt<=120000)}:{}),...(maintenance.length?{maintenance}:{}),error:String(error.message||'Runner command failed').slice(0,500)}).catch(completionError=>logger.error('Pipeline completion unconfirmed · job '+job.id+' · status '+(Number.isInteger(completionError.status)&&completionError.status>=100&&completionError.status<=599?completionError.status:'unknown')+' · Inspect the original job outcome before retrying.'));
  throw error;
 }finally{
  executionFinished=true;clearInterval(heartbeat);clearInterval(leaseDeadline);
  if(pipelineCache){const cache=pipelineCache;pipelineCache=undefined;await cache.close().catch(()=>logger.error('Job-local cache finalization deferred; durable artifacts preserved'));}
  let hostSettled=true;
  if(hostBuild&&hostNativeCustody?.closures.size){
   let timer;
   hostSettled=await Promise.race([Promise.allSettled([...hostNativeCustody.closures]).then(()=>true),new Promise(resolve=>{timer=setTimeout(()=>resolve(false),5000);})]);
   clearTimeout(timer);
  }
  if(hostBuild&&hostNativeCustody?.uncertain)hostSettled=false;
  if(!hostSettled){stop();logger.error('Host native child close unconfirmed; lane, manifest and tooling custody retained');}
  try{await closeDiskGuard?.();}catch{stop();throw Error('Original build capacity monitor close unconfirmed; outputs preserved');}
  let resourceSettled=true;
  if(activeResource?.childClosures.size){
   let timer;
   resourceSettled=await Promise.race([Promise.allSettled([...activeResource.childClosures]).then(()=>true),new Promise(resolve=>{timer=setTimeout(()=>resolve(false),5000);})]);
   clearTimeout(timer);
   if(!resourceSettled){
    stopping=true;runnerConnection?.close();
    logger.error('Resource native child close unresolved; source lane and original custody retained, further claims fenced');
   }
  }
  if(resourceSettled&&hostSettled&&pipelineLane){const lane=pipelineLane;pipelineLane=undefined;lane.close();}
  if(resourceSettled&&activeResource){
   const resource=activeResource;activeResource=undefined;
   try{if(resource.trackingFailed)throw Error('Resource lifecycle custody incomplete');finishResourceLifecycle(resource.workspace);}
   catch{logger.error('Resource finalization deferred; original outcome and artifacts preserved');}
  }
  logger.log(JSON.stringify({pipelineJobTiming:{jobId:job.id,source:job.sha,action:job.action,phase:'execution-total',elapsedMs:Date.now()-jobStartedAt}}));
  try{
  if(hostBuild&&!hostSettled)throw Error('Original host child custody remains active');
  if(useMarker)fs.unlinkSync(useMarker);
  if(activeBuild){
   const workspace=activeBuild;activeBuild=undefined;
   const manifest=JSON.parse(fs.readFileSync(workspace.manifest,'utf8'));
   const finalized={...manifest,finished:true,...(manifest.state==='admitted'?{}:{state:'failed'})};
   if(hostBuild&&manifest.state!=='admitted'&&!lostLease&&failedHostAcknowledged&&hostNativeCustody?.uncertain===false&&hostNativeCustody.closures.size===0&&manifest.hostOutputPlan){
    try{finalized.hostOwnedOutputs=require('./pipeline-host-retention.cjs').capturePlannedOutputs(config,manifest);finalized.hostOutputsClosedAt=Date.now();}
    catch{finalized.hostOutputRetentionFailure='generated-output-custody-unconfirmed';}
   }
   saveManifest(workspace,finalized);
   if(hostBuild){const finished=JSON.parse(fs.readFileSync(workspace.manifest,'utf8'));finishedHostManifest=finished.jobId===job.id&&finished.source===job.sha&&finished.ownerPid===process.pid&&finished.state==='failed'&&finished.finished===true&&Array.isArray(finished.children)&&finished.children.length===0;}
   // Keep retention out of the listener's event loop after the job lease ends.
   try{await run(process.execPath,[path.join(__dirname,'pipeline-artifact-retention.cjs'),configPath],{allowStopping:true,timeout:120000});}catch{logger.error('Artifact retention deferred; next startup/admission retries it');}
  }
  }catch{logger.error('Artifact finalization deferred; preserve unknown owners');}
  // Failed host compilation is terminal only after authenticated backend failure,
  // native ChildProcess close and the original finished manifest all agree.
  // Resource publication, uncertain work and lost leases never use this path.
  if(hostBuild&&hostSettled&&!lostLease&&failedHostAcknowledged&&finishedHostManifest&&hostNativeCustody?.uncertain===false&&hostNativeCustody.closures.size===0&&closeJobTooling){
   try{closeJobTooling();closeJobTooling=undefined;}catch{logger.error('Closed failed host tooling pin retained; finalization deferred');}
  }
  diskWatchActive=false;
  if(hostBuild&&hostNativeCustody?.uncertain)stop();
  if(hostBuild&&hostNativeCustody?.uncertain===false&&hostNativeCustody.closures.size===0)hostNativeCustody=undefined;
 }
}
(async()=>{
 if(inspecting){logger.log(JSON.stringify(await deviceInventory(process.argv[3])));return;}
 // Explicit original-profile bootstrap only: invoke the frozen selected runner
 // with `update-listeners <exact UI job UUID>` after separately authorized native
 // execution. This mode creates no daemon, credentials, config or build lane.
 if(inspectingListeners){
   const jobId=process.argv[3];if(process.argv.length!==4||!['mac','win'].includes(buildPlatform)||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(jobId||''))throw Error('Exact original listener inspection job required');
   let inspectorSource;
   if(buildPlatform==='win')inspectorSource=await require('./pipeline-windows-listener-handoff.cjs').verifyWindowsInspectorProfile({root:path.resolve(__dirname,'../..'),config,configPath});
   else await require('./pipeline-listener-update.cjs').stableListenerIdle(()=>{inspectorSource=require('./pipeline-listener-update.cjs').verifyUpdaterProfile({root:path.resolve(__dirname,'../..'),config,configPath});});
   const {job}=await api({action:'claim-build',jobId,platform:buildPlatform,listenerCapability:buildPlatform==='win'?'guarded-windows-listeners-v1':'guarded-listeners-v2',listenerSource:inspectorSource});
   if(!job||job.id!==jobId||job.sha!==inspectorSource||job.listenerInspectionOnly!==true||job.action!=='reconcile')throw Error('Original read-only listener inspection admission unconfirmed');
   await execute(job);return;
 }
 if(updatingListeners){
  const jobId=process.argv[3];if(process.argv.length!==4||buildPlatform!=='mac'||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(jobId||''))throw Error('Exact original listener job required');
  const updaterSource=require('./pipeline-listener-update.cjs').verifyUpdaterProfile({root:path.resolve(__dirname,'../..'),config,configPath});
  const {job}=await api({action:'claim-build',jobId,platform:'mac',listenerCapability:'guarded-listeners-v2',listenerSource:updaterSource});
  if(!job||job.id!==jobId||job.sha!==updaterSource||!job.listenerUpdateOnly||job.listenerUpdate?.version!==2)throw Error('Original one-shot listener admission unconfirmed');
  await execute(job);return;
 }

 // Each claimed build gets its own process, lease heartbeats and mutable build
 // state. Lane locks serialize only jobs sharing the same source/output lane.
 if(oneShotBuild){
  // Dispatch only the exact job already accepted by Pipeline. A one-shot worker
  // is not a listener and must not contend for its singleton registration lock.
  const jobId=process.env.PIPELINE_JOB_ID,source=process.env.PIPELINE_SOURCE_SHA;
  if(process.argv.length!==3||!buildPlatform||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(jobId||'')||!/^[a-f0-9]{40}$/.test(source||''))throw Error('Exact queued build job and source required');
  if(publicDesktopOneShot)await require('../../packages/pipeline-app/scripts/pipeline-public-desktop-producer.cjs').admitProfile(configPath);
  const {job}=await api({action:'claim-build',platform:buildPlatform,jobId});
  if(!job||job.id!==jobId||job.sha!==source||!['build','resource-release'].includes(job.action)||job.listenerUpdateOnly)throw Error('Queued build assignment differs; preserve its original ownership');
  if(publicDesktopOneShot)require('../../packages/pipeline-app/scripts/pipeline-public-desktop-producer.cjs').assertJob(job,config.publicDesktopProducer);
  await run(process.execPath,[__filename,'execute-build'],{input:JSON.stringify(job),superviseLease:job});return;
 }
 if(executingBuild){
  const input=retainedBuildInput??fs.readFileSync(0,'utf8');if(Buffer.byteLength(input)>128000)throw Error('Build assignment exceeds limit');
  const job=JSON.parse(input);
  // Resource inspections use the same authenticated native build claim. They
  // may need reviewed inspection code before an older listener is replaced.
  const resourceInspection=job.action==='reconcile'&&job.reconciliationTargetAction==='resource-release'&&buildPlatform===(require('./pipeline-customer-download-producer.cjs').platformFor(job.resourceId)??'mac')&&['public-worker','testflight','google-play','website','web-app','customer-download-mac','customer-download-win'].includes(job.resourceId)&&Array.isArray(job.deviceIds)&&job.deviceIds.length===0&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(job.targetJobId)&&Number.isSafeInteger(job.expectedUpdatedAt)&&job.expectedUpdatedAt>=0;
  const hostBuildInspection=job.action==='reconcile'&&job.reconciliationTargetAction==='build'&&job.deploymentTarget==='host-controller'&&buildPlatform===(job.listenerPlatform??'mac')&&Array.isArray(job.deviceIds)&&job.deviceIds.length===0&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(job.targetJobId)&&Number.isSafeInteger(job.expectedUpdatedAt)&&job.expectedUpdatedAt>=0;
  if(!['build','resource-release'].includes(job.action)&&!resourceInspection&&!hostBuildInspection||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(job.id)||!/^[a-f0-9]{40}$/.test(job.sha)||typeof job.lease!=='string')throw Error('Invalid claimed build assignment');
  const supervision=process.env.AGLIT_PIPELINE_LEASE_SUPERVISOR_PID?await require('./pipeline-build-lease-supervisor.cjs').acceptBuildLeaseSupervisor(job):null;
  if(publicDesktopOneShot&&!supervision)throw Error('Public Desktop requires its original authenticated build lease supervisor');
  try{await api({action:'authorize',jobId:job.id,lease:job.lease});await execute(job,supervision);}finally{supervision?.close();}return;
 }
 if(executingCommand){
  const input=fs.readFileSync(0,'utf8');if(Buffer.byteLength(input)>128000)throw Error('Command assignment exceeds limit');
  const job=JSON.parse(input);
  if(process.argv.length!==3||!['canary','promote'].includes(job.action)||job.listenerUpdateOnly||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(job.id)||!/^[a-f0-9]{40}$/.test(job.sha)||typeof job.lease!=='string')throw Error('Invalid claimed capacity command assignment');
  // Keep the command credential and exact claimed job; the existing private
  // guardian must admit a fresh capacity frame before this worker can act.
  const supervision=await require('./pipeline-build-lease-supervisor.cjs').acceptBuildLeaseSupervisor(job);
  try{await api({action:'authorize',jobId:job.id,lease:job.lease});await execute(job,supervision);}finally{supervision.close();}return;
 }
 fs.mkdirSync(config.stateDirectory,{recursive:true});
 const lock=path.join(config.stateDirectory,buildMode?'build-runner.lock':watching?'inventory-runner.lock':'command-runner.lock');
 const fd=fs.openSync(lock,'wx');fs.writeSync(fd,String(process.pid));
 let closeTooling=()=>{};
 try{
  closeTooling=require('./pipeline-tooling-retention.cjs').registerTooling(config);
  if(buildMode&&!buildPlatform)throw Error('A supported native build platform is required');
  if(!process.argv.includes('--once')){
   const {PipelineRunnerConnection}=require('./pipeline-runner-connection.cjs');
   runnerConnection=new PipelineRunnerConnection({endpoint,token,ingress,dependencyRoot:config.runnerDependencyRoot||config.repo,channel:listeningBuilds?'builds':watching?'inventory':'commands'});
  }
  if(watching){await watchDevices();return;}
  if(!buildMode||listeningBuilds){
   const kind=listeningBuilds?'build':'commands';
   if(process.platform==='win32'){
    const handoff=require('./pipeline-windows-listener-handoff.cjs');
    const verified=await handoff.acknowledgeWindowsListenerStartup();
    // Persist only this process's completed native/backend acknowledgement;
    // the pair gate must never depend on an operator reconstructing its result.
    if(verified)atomicPrivateJson(process.env.AGLIT_PIPELINE_WINDOWS_LISTENER_HANDOFF,verified);
    // Neither successor may claim work while its pair is incomplete.
    while(!stopping&&process.env.AGLIT_PIPELINE_WINDOWS_LISTENER_HANDOFF&&!handoff.windowsHandoffPairReady())await pause(500);
   }else{
    const handoff=require('./pipeline-listener-update.cjs');
    await handoff.acknowledgeListenerStartup({config,configPath,api,kind});
    while(!stopping&&!handoff.listenerHandoffPairReady({config,configPath,kind}))await pause(500);
   }
   if(stopping)return;
  }
  // A build successor acknowledges its original readiness before housekeeping;
  // both handoffs must then verify before retention, Git observation or claims.
  if(listeningBuilds)await run(process.execPath,[path.join(__dirname,'pipeline-artifact-retention.cjs'),configPath]);
  let lastRetentionAt=0,lastRetentionAttemptAt=0,retentionPending=false;
  const retainIdleCandidates=async()=>{
   const now=Date.now();
   if(process.platform!=='darwin'||retentionPending||now-lastRetentionAt<3600000||now-lastRetentionAttemptAt<30000)return;
   if(!require('./pipeline-retention-cadence.cjs').routineRetentionDue(config.stateDirectory))return;
   lastRetentionAttemptAt=now;retentionPending=true;
   try{
    await run(process.execPath,[path.join(__dirname,'with-heavy-deploy-lease.js'),'--disk-mode','maintenance','--label','pipeline-retention','--wait-ms','0','--',process.execPath,path.join(__dirname,'pipeline-automatic-retention.cjs')],{timeout:1100000});
    // Only an acquired routine attempt consumes shared hourly cadence; busy
    // lease acquisition stays retryable without running collector work.
    lastRetentionAt=Date.now();
    logger.log(JSON.stringify({pipelineRetention:{state:'finished-pass',finishedAt:lastRetentionAt,...diskBudget.inspect(config)}}));
   }finally{lastRetentionAttemptAt=Date.now();retentionPending=false;}
  };
  // Native custody and Git probes may block synchronously. Keep them
  // outside the listener event loop so claims, replies and heartbeats keep moving.
  const reportSource=()=>run(process.execPath,[path.join(__dirname,'pipeline-source-observer.cjs')],{capture:true,timeout:180000});
  let sourceObservation;
  const reportSourceOnce=()=>{
   if(sourceObservation)return sourceObservation;
   sourceObservation=reportSource().finally(()=>{sourceObservation=undefined;});
   return sourceObservation;
  };
  let sourceTimer,retentionTimer,featureTimer,storeWakeTimer;
  let runnerBusy=false;const buildWorkers=new Set();
  if(!listeningBuilds&&!watching&&runnerConnection)featureTimer=setInterval(()=>runnerConnection.wake(),30000);
  if(listeningBuilds){await reportSourceOnce().catch(()=>logger.error('GitHub source observation unavailable'));sourceTimer=setInterval(()=>{if(!sourceObservation)void reportSourceOnce().catch(()=>logger.error('GitHub source observation unavailable'));},60000);retentionTimer=setInterval(()=>{if(!runnerBusy&&!buildWorkers.size)void retainIdleCandidates().catch(()=>logger.error('Automatic retention deferred; original owners preserved'));},30000);}
  try{
  while(!stopping){
   if(runnerConnection)await runnerConnection.waitForWake();
   if(stopping)break;
   try{
    let claimed;do{
    if(listeningBuilds){
     // Independent target/ABI lanes may build together. Their own workers keep
     // lease heartbeats and child custody; the lane lock protects writable
     // sources/compiler outputs and a cold install alone locks the shared store.
     // A store writer must not prevent another lane's warm-cache hit.
     const capacity=diskBudget.inspect(config);
     if(!capacity.admitted){
      logger.log(JSON.stringify({pipelineBuildAdmission:{state:'queued',reason:'insufficient-disk-headroom',...capacity}}));
      if(!storeWakeTimer)storeWakeTimer=setTimeout(()=>{storeWakeTimer=undefined;runnerConnection?.wake();},30000);
      if(!buildWorkers.size)await retainIdleCandidates().catch(()=>logger.error('Capacity retention deferred; queued work preserved'));
      break;
     }
    }
    const {job}=await api(listeningBuilds?{action:'claim-build',platform:buildPlatform}:{action:'claim',...(process.platform==='win32'?{platform:'win',nativeDeviceId:'ecc0ab8810cb1ebf'}:{})});claimed=Boolean(job);
    if(job&&listeningBuilds&&(['build','resource-release'].includes(job.action)||job.action==='reconcile'&&job.reconciliationTargetAction==='build'&&job.deploymentTarget==='host-controller')){
     const worker=run(process.execPath,[__filename,'execute-build'],{input:JSON.stringify(job),superviseLease:job}).catch(()=>logger.error('Build worker stopped; job ownership and outputs retained')).finally(()=>{buildWorkers.delete(worker);runnerConnection?.wake();});
     buildWorkers.add(worker);
    }else if(job){runnerBusy=true;try{
     // Await one command worker at a time. Synchronous source/cleanup work in
     // that worker cannot pause its claimant's capacity stream or lease timer.
     if(['canary','promote'].includes(job.action)&&!job.listenerUpdateOnly)await run(process.execPath,[__filename,'execute-command'],{input:JSON.stringify(job),superviseLease:job});
     else await execute(job);
    }catch(error){logger.error(error.message);}finally{runnerBusy=false;}}
    else if(listeningBuilds&&!buildWorkers.size)await retainIdleCandidates().catch(()=>logger.error('Automatic retention deferred; original owners preserved'));
    }while(claimed&&!stopping&&!process.argv.includes('--once'));
   }catch(error){logger.error(String(error.message).slice(0,500));}
   if(!listeningBuilds&&!stopping){runnerBusy=true;try{await observeFeatureAcceptance();await observeHostAcceptance();}catch{logger.error('Feature workflow inspection unavailable; original attempts preserved');}finally{runnerBusy=false;}}
   if(process.argv.includes('--once'))break;
  }
  }finally{clearInterval(sourceTimer);clearInterval(retentionTimer);clearInterval(featureTimer);clearTimeout(storeWakeTimer);runnerConnection?.close();await Promise.allSettled([...buildWorkers,...(sourceObservation?[sourceObservation]:[])]);}
 }finally{runnerConnection?.close();try{closeTooling();}finally{fs.closeSync(fd);fs.unlinkSync(lock);}}
})().catch(error=>{logger.error(error.message);process.exitCode=1;});
