'use strict';
// Read-only recovery of a native Windows producer which failed before recording
// its output plan. The original failed manifest and all source/output bytes stay put.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {readHeld,admitWindowsFiles,boundedChild}=require('./pipeline-windows-runtime-publisher.cjs');
const {parseHandoff,windowsHandoffPairReady,verifyWindowsInspectorProfile}=require('./pipeline-windows-listener-handoff.cjs');
const {buildWorkspace}=require('./pipeline-build-workspace.cjs');
const {pipelineRoot}=require('./pipeline-build-lane.cjs');
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
function closed(v,keys){if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join(',')!==keys.slice().sort().join(','))throw Error('Closed original Windows build input required');}
async function inspect(config,configPath,job){
 if(process.platform!=='win32'||process.arch!=='x64'||process.versions.node.split('.')[0]!=='24'||job.action!=='reconcile'||job.reconciliationTargetAction!=='build'||job.deploymentTarget!=='host-controller'||job.listenerPlatform!=='win'||!Array.isArray(job.deviceIds)||job.deviceIds.length||!/^[a-f0-9-]{36}$/.test(job.targetJobId)||!/^[a-f0-9]{40}$/.test(job.sha)||!Number.isSafeInteger(job.expectedUpdatedAt)||job.expectedUpdatedAt<1)throw Error('Exact native Windows build inspection required');
 const root=path.resolve(__dirname,'../..'),source=await verifyWindowsInspectorProfile({root,config,configPath}),held=[];
 try{
  const file=process.env.AGLIT_PIPELINE_WINDOWS_LISTENER_HANDOFF;
  if(!file||!windowsHandoffPairReady())throw Error('Verified original Windows listener pair required');
  const handoff=readHeld(file,65536);held.push(handoff);const h=parseHandoff(handoff.bytes),p=h.plan;
  if(h.phase!=='verified'||p.listenerKind!=='build'||p.source!==source||p.sourceRoot!==root||p.newScript!==path.join(__dirname,'pipeline-runner.cjs')||p.configurationPath!==configPath||file!==path.join(config.stateDirectory,'windows-listener-handoffs',p.jobId+'-build.json'))throw Error('Original Windows build listener binding changed');
  const profile=readHeld(configPath,65536);held.push(profile);
  if(profile.digest!==p.configurationDigest||JSON.stringify(JSON.parse(profile.bytes))!==JSON.stringify(config))throw Error('Original Windows configuration changed');
  const workspace=buildWorkspace(config,job.targetJobId),manifest=readHeld(workspace.manifest,65536);held.push(manifest);const m=JSON.parse(manifest.bytes);
  closed(m,['version','jobId','source','state','buildMode','outputs','createdAt','ownerPid','children','finished']);
  if(m.version!==2||m.jobId!==job.targetJobId||m.source!==job.sha||m.state!=='failed'||m.buildMode!=='host-controller'||m.outputs!==workspace.outputs||m.finished!==true||!Array.isArray(m.children)||m.children.length||!Number.isSafeInteger(m.ownerPid)||m.ownerPid<2||!Number.isSafeInteger(m.createdAt)||m.createdAt<1||m.createdAt>job.expectedUpdatedAt)throw Error('Original finished pre-output Windows build required');
  await admitWindowsFiles([handoff,manifest]);await admitWindowsFiles([profile],{configurationPath:configPath});
  const probe=readHeld(path.join(__dirname,'pipeline-windows-host-build-native.ps1'),1048576);held.push(probe);await admitWindowsFiles([probe],{privateFiles:false});
  const native=readHeld(path.join(__dirname,'pipeline-windows-listener-native.ps1'),1048576);held.push(native);await admitWindowsFiles([native],{privateFiles:false});
  const env={SystemRoot:'C:\\Windows',WINDIR:'C:\\Windows',PATH:'C:\\Windows\\System32',PSModulePath:'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules'};
  for(const name of ['TEMP','TMP'])if(process.env[name])env[name]=process.env[name];
  const powershell=(row,input)=>{const literal=row.file.replaceAll("'","''"),launcher=`$ErrorActionPreference='Stop';$f='${literal}';$h=[IO.File]::Open($f,'Open','Read','Read');try{$s=[Security.Cryptography.SHA256]::Create();try{$v=([BitConverter]::ToString($s.ComputeHash($h))).Replace('-','').ToLowerInvariant()}finally{$s.Dispose()};if($v-cne'${row.digest}'){throw 'Native source changed'};& $f}finally{$h.Dispose()}`;return boundedChild('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(launcher,'utf16le').toString('base64')],{input:JSON.stringify(input),env,timeout:90000,maximum:4096});};
  const request={requesterPid:process.pid,listenerPid:process.ppid,script:p.newScript,ownerPid:m.ownerPid,jobId:job.targetJobId,pipelineRoot:pipelineRoot(config),workspace:workspace.root,stateDirectory:config.stateDirectory,source:job.sha};
  const check=async()=>{const result=JSON.parse(await powershell(probe,request));closed(result,['closed','checkedAt']);if(result.closed!==true||!Number.isSafeInteger(result.checkedAt)||Math.abs(Date.now()-result.checkedAt)>10000)throw Error('Original native Windows closure unavailable');for(const row of held)row.assert();if(!windowsHandoffPairReady())throw Error('Original Windows pair changed');};
  await check();
  const snapshot=JSON.parse(await powershell(native,{requesterPid:process.pid,targetPid:process.ppid,listenerKind:'build',taskXmlSha256:p.nextTaskXmlSha256,nodeExecutable:p.nodeExecutable,nodeSha256:p.nodeSha256,script:p.newScript,scriptSha256:p.newScriptSha256,requireIdle:false}));
  closed(snapshot,['pid','birthDigest','taskXmlSha256','nodeSha256','runtimeSid','physicalHardwareId','checkedAt']);
  if(snapshot.pid!==process.ppid||snapshot.runtimeSid!==p.runtimeSid||snapshot.physicalHardwareId!==p.physicalHardwareId||snapshot.taskXmlSha256!==p.nextTaskXmlSha256||snapshot.nodeSha256!==p.nodeSha256||!/^[a-f0-9]{64}$/.test(snapshot.birthDigest)||Math.abs(Date.now()-snapshot.checkedAt)>10000)throw Error('Original qualified Windows listener occurrence changed');
  await check();
  return{targetJobId:job.targetJobId,expectedUpdatedAt:job.expectedUpdatedAt,checkedAt:Date.now(),runnerState:'idle',devices:[],hostBuild:{source:job.sha,manifestSha256:manifest.digest,outputPlanSha256:null,preOutputFailure:true,ownerPid:m.ownerPid,manifestFinished:true,childrenClosed:true,outputsAbsent:true,releaseAbsent:true,nativeListener:{jobId:p.jobId,source:p.source,planDigest:h.planDigest,pid:snapshot.pid,birthDigest:snapshot.birthDigest,ticket:h.ticket}}};
 }finally{for(const row of held){row.bytes.fill(0);fs.closeSync(row.fd);}}
}
module.exports={inspect};
