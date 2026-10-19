'use strict';
// Original Windows owner plan only: never claims, stops or starts a task.
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),crypto=require('node:crypto');
const [jobId,source,predecessorJobId]=process.argv.slice(2),uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
if(process.platform!=='win32'||process.arch!=='x64'||process.argv.length!==5||!uuid.test(jobId||'')||!uuid.test(predecessorJobId||'')||jobId===predecessorJobId||!/^[a-f0-9]{40}$/.test(source||''))throw Error('Exact original Windows plan scope required');
const state='C:\\Users\\shiki\\.aglit-ai\\pipeline',configPath=path.join(state,'config.json'),root=path.resolve(__dirname,'../..');
const node='C:\\Program Files\\nodejs\\node.exe',powershell='C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',newScript=path.join(root,'scripts/deploy/pipeline-runner.cjs');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex'),quoted=s=>"'"+s.replaceAll("'","''")+"'";
const cleanEnv={SystemRoot:'C:\\Windows',WINDIR:'C:\\Windows',PATH:'C:\\Windows\\System32',PSModulePath:'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules',TEMP:process.env.TEMP,TMP:process.env.TMP};
const nativeModule=require('./pipeline-windows-runtime-publisher.cjs'),handoffModule=require('./pipeline-windows-listener-handoff.cjs'),privateFiles=require('./pipeline-windows-private.cjs');
let phase='preflight';
const native=async(program,input,timeout=30000)=>{const deadline=Date.now()+timeout;while(true){try{return await nativeModule.boundedChild(powershell,['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(program,'utf16le').toString('base64')],{input:JSON.stringify(input),env:cleanEnv,timeout:Math.max(1,deadline-Date.now()),maximum:262144,...(input.requireIdle?{busyExitCode:75}:{})});}catch(error){if(!input.requireIdle||error.code!=='AGLIT_WINDOWS_CHILD_BUSY'||Date.now()+1000>=deadline)throw error;await new Promise(resolve=>setTimeout(resolve,1000));}}};
async function admitted(file,maximum=65536){const row=nativeModule.readHeld(file,maximum);try{await nativeModule.admitWindowsFiles([row]);return Buffer.from(row.bytes);}finally{row.bytes.fill(0);fs.closeSync(row.fd);}}
(async()=>{
 process.env.AGLIT_PIPELINE_RUNNER_CONFIG=configPath;
 const config=JSON.parse(fs.readFileSync(configPath)),configurationDigest=hash(fs.readFileSync(configPath));
 if(await handoffModule.verifyWindowsInspectorProfile({root,config,configPath})!==source)throw Error('Exact reviewed canonical owner source required');
 const observed=await handoffModule.captureWindowsListenerProfile({configurationPath:configPath});
 if(observed.configurationDigest!==configurationDigest)throw Error('Original configuration changed');
 const oldOperation=path.join(state,'windows-listener-operations',predecessorJobId),expected={};let oldScript=null;
 for(const kind of ['build','commands']){
  const receipt=JSON.parse(await admitted(path.join(oldOperation,kind+'-verified.json'))),wrapper=handoffModule.parseHandoff(await admitted(path.join(state,'windows-listener-handoffs',predecessorJobId+'-'+kind+'.json')));
  if(wrapper.phase!=='verified'||wrapper.plan.jobId!==predecessorJobId||wrapper.plan.listenerKind!==kind||receipt.jobId!==predecessorJobId||receipt.kind!==kind||receipt.source!==wrapper.plan.source||receipt.planDigest!==wrapper.planDigest||!Number.isInteger(receipt.pid)||receipt.pid<2||!/^[a-f0-9]{64}$/.test(receipt.birthDigest)||receipt.taskXmlSha256!==wrapper.plan.nextTaskXmlSha256||oldScript!==null&&oldScript!==wrapper.plan.newScript)throw Error('Original verified predecessor pair unavailable');
  oldScript=wrapper.plan.newScript;expected[kind]={pid:receipt.pid,birthDigest:receipt.birthDigest,taskXmlSha256:receipt.taskXmlSha256};
 }
 const nodeSha256=hash(fs.readFileSync(node)),newScriptSha256=hash(fs.readFileSync(newScript)),oldScriptSha256=hash(fs.readFileSync(oldScript));
 const definitions=[];
 for(const kind of ['build','commands']){
  const handoff=path.join(state,'windows-listener-handoffs',jobId+'-'+kind+'.json');
  const guard=`$ErrorActionPreference='Stop';if((Get-FileHash -LiteralPath ${quoted(configPath)} -Algorithm SHA256).Hash.ToLowerInvariant()-cne'${configurationDigest}'-or(Get-FileHash -LiteralPath ${quoted(newScript)} -Algorithm SHA256).Hash.ToLowerInvariant()-cne'${newScriptSha256}'-or(Get-FileHash -LiteralPath ${quoted(node)} -Algorithm SHA256).Hash.ToLowerInvariant()-cne'${nodeSha256}'){throw 'Frozen original native task required'};$env:AGLIT_PIPELINE_RUNNER_CONFIG=${quoted(configPath)};$env:AGLIT_PIPELINE_WINDOWS_LISTENER_HANDOFF=${quoted(handoff)};Remove-Item Env:\\NODE_OPTIONS,Env:\\NODE_PATH,Env:\\PIPELINE_BUILD_TOKEN,Env:\\PIPELINE_RUNNER_TOKEN -ErrorAction SilentlyContinue;$ErrorActionPreference='Continue';& ${quoted(node)} ${quoted(newScript)}${kind==='build'?' listen-builds':''};exit $LASTEXITCODE`;
  definitions.push({kind,name:kind==='build'?'Aglit-Pipeline-Windows-Build':'Aglit-Pipeline-Windows-Commands',args:'-NoLogo -NoProfile -NonInteractive -EncodedCommand '+Buffer.from(guard,'utf16le').toString('base64'),workingDirectory:path.dirname(newScript)});
 }
 const taskProgram="$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;$s=New-Object -ComObject 'Schedule.Service';$s.Connect();$f=$s.GetFolder('\\');$out=@();foreach($x in $r.definitions){$t=$f.GetTask($x.name);$old=[string]$t.Xml;$d=$s.NewTask(0);$d.XmlText=$old;if($d.Actions.Count-ne1-or$d.Actions.Item(1).Path-cne'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'-or$d.Principal.RunLevel-ne0-or$d.Principal.LogonType-ne3-or$t.GetInstances(0).Count-ne1){throw 'Original limited interactive task required'};$d.Actions.Item(1).Arguments=$x.args;$d.Actions.Item(1).WorkingDirectory=$x.workingDirectory;$out+=@{kind=$x.kind;name=$x.name;oldXml=$old;nextXml=[string]$d.XmlText;state=[int]$t.State;enginePid=[int]$t.GetInstances(0).Item(1).EnginePID;securityDescriptor=[string]$t.GetSecurityDescriptor(7)}};ConvertTo-Json -InputObject @($out) -Compress";
 phase='task-definitions';const tasks=JSON.parse(await native(taskProgram,{definitions}));
 const probeFile=path.join(root,'scripts/deploy/pipeline-windows-listener-native.ps1'),probeHash=hash(fs.readFileSync(probeFile));
 const probeProgram=`$ErrorActionPreference='Stop';$file=${quoted(probeFile)};$held=[IO.File]::Open($file,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read);try{$digest=[Security.Cryptography.SHA256]::Create();try{$actual=([BitConverter]::ToString($digest.ComputeHash($held))).Replace('-','').ToLowerInvariant()}finally{$digest.Dispose()};if($actual-cne'${probeHash}'){throw 'Exact held native listener source required'};& $file}finally{$held.Dispose()};if($LASTEXITCODE-eq75){exit 75}`;
 const plan={version:1,kind:'aglit-original-windows-listener-review-plan-v1',jobId,source,predecessorJobId,sourceRoot:root,configPath,configurationDigest,nodeExecutable:node,nodeSha256,newScript,newScriptSha256,oldScript,oldScriptSha256,profile:Object.fromEntries(['configurationDigest','publisherKeyId','physicalHardwareId','runtimeSid'].map(k=>[k,observed[k]])),createdAt:Date.now(),listeners:[]};
 for(const t of tasks){
  const e=expected[t.kind];if(!e||t.state!==4||!Number.isInteger(t.enginePid)||t.enginePid<2||hash(t.oldXml)!==e.taskXmlSha256)throw Error('Original verified task checkpoint changed');
  phase='native-'+t.kind;const snapshot=JSON.parse(await native(probeProgram,{requesterPid:process.pid,targetPid:e.pid,listenerKind:t.kind,taskXmlSha256:e.taskXmlSha256,nodeExecutable:node,nodeSha256,script:oldScript,scriptSha256:oldScriptSha256,requireIdle:true},90000));
  if(snapshot.pid!==e.pid||snapshot.birthDigest!==e.birthDigest||snapshot.physicalHardwareId!==observed.physicalHardwareId||snapshot.runtimeSid!==observed.runtimeSid)throw Error('Original verified native occurrence changed');
  plan.listeners.push({...t,oldPid:e.pid,oldBirthDigest:e.birthDigest,taskXmlSha256:e.taskXmlSha256,nextTaskXmlSha256:hash(t.nextXml),nativeCheckedAt:snapshot.checkedAt});
 }
 const directory=path.join(state,'windows-listener-operations',jobId);if(fs.existsSync(directory))throw Error('Existing original operation retained');await privateFiles.ensurePrivateDirectory(directory);
 const file=path.join(directory,'original-custody-plan.json'),bytes=Buffer.from(JSON.stringify(plan)+'\n'),fd=fs.openSync(file,'wx',0o600);try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}const actual=await admitted(file);if(!actual.equals(bytes))throw Error('Original private plan differs');actual.fill(0);
 console.log(JSON.stringify({prepared:true,jobId,source,planFile:file,planSha256:hash(bytes),listenerExecutionAttempted:false,listeners:plan.listeners.map(p=>({kind:p.kind,oldPid:p.oldPid,oldBirthDigest:p.oldBirthDigest,taskXmlSha256:p.taskXmlSha256,nextTaskXmlSha256:p.nextTaskXmlSha256}))}));
})().catch(e=>{console.error('Original Windows plan failed ['+phase+']: '+e.message);process.exitCode=1;});
