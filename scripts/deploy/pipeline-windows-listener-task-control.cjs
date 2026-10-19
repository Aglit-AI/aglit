'use strict';
// Elevated original-owner read/guard and exact stopped-lock archival only.
// Never writes a handoff, lease, receipt, credential, key, config or selector.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const [mode,jobId,source,planSha,kind]=process.argv.slice(2),state='C:\\Users\\shiki\\.aglit-ai\\pipeline';
if(process.platform!=='win32'||process.arch!=='x64'||process.argv.length!==7||!['--authorize','--observe-live-lock','--archive-lock','--authorize-stopped'].includes(mode)||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(jobId||'')||!/^[a-f0-9]{40}$/.test(source||'')||!/^[a-f0-9]{64}$/.test(planSha||'')||!['build','commands'].includes(kind))throw Error('Exact original native control required');
const op=path.join(state,'windows-listener-operations',jobId),file=path.join(op,'original-custody-plan.json');
const bytes=fs.readFileSync(file);if(hash(bytes)!==planSha)throw Error('Exact original plan digest required');const plan=JSON.parse(bytes),root=plan.sourceRoot;
if(root!==path.resolve(__dirname,'../..')||plan.jobId!==jobId||plan.source!==source||plan.configPath!==path.join(state,'config.json')||!root.startsWith(path.join(state,'windows-listener-sources')+'\\'))throw Error('Original Windows plan binding changed');
const handoffModule=require(path.join(root,'scripts/deploy/pipeline-windows-listener-handoff.cjs')),native=require(path.join(root,'scripts/deploy/pipeline-windows-runtime-publisher.cjs')),custody=require(path.join(root,'scripts/deploy/customer-controller-windows-custody.cjs'));
const entry=plan.listeners.find(x=>x.kind===kind);if(!entry||hash(entry.oldXml)!==entry.taskXmlSha256||hash(entry.nextXml)!==entry.nextTaskXmlSha256)throw Error('Frozen original task bytes differ');
const stamp=s=>[s.dev,s.ino,s.nlink,s.size,s.mtimeNs,s.birthtimeNs].map(String).join(':');
async function waitNativeIdle(executable,args,options){const deadline=Date.now()+90000;while(true){try{return await native.boundedChild(executable,args,{...options,timeout:Math.max(1,deadline-Date.now()),busyExitCode:75});}catch(error){if(error.code!=='AGLIT_WINDOWS_CHILD_BUSY'||Date.now()+1000>=deadline)throw error;await new Promise(resolve=>setTimeout(resolve,1000));}}}
function lockSnapshot(closed){const lock=path.join(state,kind==='build'?'build-runner.lock':'command-runner.lock');if(!fs.existsSync(lock))return{file:lock,absent:true};const st=fs.lstatSync(lock,{bigint:true});if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1n||st.size>32n||fs.realpathSync(lock)!==lock)throw Error('Original lock occurrence unavailable');let held;const b=closed?custody.heldBytes(lock,32):(held=native.readHeld(lock,32)).bytes;try{if(held)held.assert();if(b.toString()!==String(entry.oldPid)||stamp(fs.lstatSync(lock,{bigint:true}))!==stamp(st))throw Error('Original singleton occurrence changed');return{file:lock,stamp:stamp(st),sha256:hash(b),pid:entry.oldPid};}finally{b.fill(0);if(held)fs.closeSync(held.fd);}}
(async()=>{
 const actual=custody.heldPrivateWindowsBytes(file,65536);if(!actual.equals(bytes))throw Error('Original private plan differs');actual.fill(0);
 // Called only while the parent controller holds/rechecks the original process
 // occurrences. This bounded live PID observation grants no task authority; the
 // unchanged strict native immutable-file admission is mandatory after closure.
 if(mode==='--observe-live-lock'){const lock=lockSnapshot(false);if(lock.absent)throw Error('Actual original live singleton unavailable');console.log(JSON.stringify({observationOnly:true,jobId,source,kind,oldPid:entry.oldPid,lock}));return;}
 process.env.AGLIT_PIPELINE_RUNNER_CONFIG=plan.configPath;process.env.AGLIT_PIPELINE_RESOURCE_JOB_ID=jobId;process.env.AGLIT_PIPELINE_RELEASE_AUTHORIZATION=path.join(op,'release-authorization.json');
 const handoffFile=path.join(state,'windows-listener-handoffs',jobId+'-'+kind+'.json'),handoffBytes=custody.heldPrivateWindowsBytes(handoffFile,65536),h=handoffModule.parseHandoff(handoffBytes),p=h.plan;
 if(h.phase!=='attempted'||p.jobId!==jobId||p.source!==source||p.sourceRoot!==root||p.configurationDigest!==plan.configurationDigest||p.oldPid!==entry.oldPid||p.oldBirthDigest!==entry.oldBirthDigest||p.taskXmlSha256!==entry.taskXmlSha256||p.nextTaskXmlSha256!==entry.nextTaskXmlSha256||p.listenerKind!==kind)throw Error('Actual attempted native handoff differs');
 const status=async()=>{const r=await handoffModule.windowsListenerHandoffStatus(handoffBytes),u=r.listenerUpdate;if(u?.version!==3||u.source!==source||u.state!==(kind==='build'?'handoff-build':'handoff')||Object.entries(plan.profile).some(([k,v])=>u.profile?.[k]!==v))throw Error('Actual original lease/stage/profile unconfirmed');return u;};
 if(mode==='--archive-lock'){
  let raw='';for await(const b of process.stdin){raw+=b;if(raw.length>8192)throw Error('Bounded stopped-lock expectation required');}const expected=JSON.parse(raw);
  if(expected.jobId!==jobId||expected.source!==source||expected.kind!==kind||expected.oldPid!==entry.oldPid||!expected.lock)throw Error('Original stopped-lock guard differs');
  await status();try{process.kill(entry.oldPid,0);throw Error('Original listener PID still exists');}catch(e){if(e.code!=='ESRCH')throw e;}
  const observed=lockSnapshot(true);if(observed.absent){console.log(JSON.stringify({archived:false,absentAfterStop:true,kind,oldPid:entry.oldPid}));return;}
  if(JSON.stringify(observed)!==JSON.stringify(expected.lock))throw Error('Original stopped singleton changed');
  const destination=path.join(op,kind+'-stopped-runner.lock');if(fs.existsSync(destination))throw Error('Original stopped singleton archive retained');fs.renameSync(observed.file,destination);
  if(stamp(fs.lstatSync(destination,{bigint:true}))!==observed.stamp||hash(fs.readFileSync(destination))!==observed.sha256)throw Error('Archived original lock differs');console.log(JSON.stringify({archived:true,kind,oldPid:entry.oldPid,sha256:observed.sha256}));return;
 }
 const current=custody.heldPrivateWindowsBytes(path.join(op,'native-owner-status.json'),65536),owner=JSON.parse(current);current.fill(0);
 if(owner.jobId!==jobId||owner.source!==source||owner.planSha256!==planSha||owner.phase!=='awaiting-'+kind+'-task-replacement'||owner.kind!==kind||Date.now()-owner.lastConfirmedLeaseAt>30000)throw Error('Actual native owner/lease checkpoint is not fresh');
 const config=JSON.parse(custody.heldProtectedWindowsFileBytes(plan.configPath,65536));
 const actualProfile=await handoffModule.captureWindowsListenerProfile({configurationPath:plan.configPath});for(const [key,value]of Object.entries(plan.profile))if(actualProfile[key]!==value)throw Error('Actual original publisher/profile changed before control');
 if(await handoffModule.verifyWindowsInspectorProfile({root,config,configPath:plan.configPath})!==source)throw Error('Original reviewed native source unavailable');
 await status();
 if(mode==='--authorize-stopped'){
  // Only refresh the canonical lease/profile/source authority. The parent still
  // holds the exact process handles, closed engine and unchanged Ready task.
  console.log(JSON.stringify({closureAuthorizationOnly:true,jobId,source,kind,planSha256:planSha,checkedAt:Date.now()}));return;
 }
 let snapshot;if(kind==='build'&&p.detachedOriginal){snapshot=await handoffModule.observeDetachedWindowsPredecessor(p);}else{
 const probeFile=path.join(root,'scripts/deploy/pipeline-windows-listener-native.ps1'),probe=native.readHeld(probeFile,1048576);
 try{
  await native.admitWindowsFiles([probe],{privateFiles:false});
  const literal=probeFile.replaceAll("'","''"),program=`$ErrorActionPreference='Stop';$file='${literal}';$held=[IO.File]::Open($file,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read);try{$s=[Security.Cryptography.SHA256]::Create();try{$d=([BitConverter]::ToString($s.ComputeHash($held))).Replace('-','').ToLowerInvariant()}finally{$s.Dispose()};if($d-cne'${probe.digest}'){throw 'Frozen original native probe required'};& $file}finally{$held.Dispose()};if($LASTEXITCODE-eq75){exit 75}`;
  const request={requesterPid:process.pid,targetPid:entry.oldPid,listenerKind:kind,taskXmlSha256:entry.taskXmlSha256,nodeExecutable:plan.nodeExecutable,nodeSha256:plan.nodeSha256,script:plan.oldScript,scriptSha256:plan.oldScriptSha256,requireIdle:true};
  snapshot=JSON.parse(await waitNativeIdle('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(program,'utf16le').toString('base64')],{input:JSON.stringify(request),env:{SystemRoot:'C:\\Windows',WINDIR:'C:\\Windows',PATH:'C:\\Windows\\System32',PSModulePath:'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules',TEMP:process.env.TEMP,TMP:process.env.TMP},timeout:90000,maximum:4096}));probe.assert();
 }finally{probe.bytes.fill(0);fs.closeSync(probe.fd);}
 }
 if(snapshot.pid!==entry.oldPid||snapshot.birthDigest!==entry.oldBirthDigest||snapshot.taskXmlSha256!==entry.taskXmlSha256||snapshot.physicalHardwareId!==plan.profile.physicalHardwareId||snapshot.runtimeSid!==plan.profile.runtimeSid||snapshot.nodeSha256!==plan.nodeSha256||Math.abs(Date.now()-snapshot.checkedAt)>10000)throw Error('Actual original idle occurrence differs');
 await status();
 if(Math.abs(Date.now()-snapshot.checkedAt)>10000)throw Error('Actual original native proof expired before control');
 console.log(JSON.stringify({jobId,source,kind,planSha256:planSha,entry,...(kind==='build'&&p.detachedOriginal?{detachedOriginal:p.detachedOriginal}:{}),profile:plan.profile,configurationDigest:plan.configurationDigest,nodeExecutable:plan.nodeExecutable,nodeSha256:plan.nodeSha256,newScript:plan.newScript,newScriptSha256:plan.newScriptSha256,oldScript:plan.oldScript,oldScriptSha256:plan.oldScriptSha256,nativeCheckedAt:snapshot.checkedAt}));
})().catch(e=>{console.error(e.message);process.exitCode=1;});
