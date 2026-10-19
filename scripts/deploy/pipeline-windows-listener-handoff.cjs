'use strict';
// Windows-only one-shot handoff protocol. This module never creates/starts a
// scheduled task, changes its selector or provisions a publisher/credential.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {readHeld,admitWindowsFiles,admitWindowsExecutable,boundedChild,windowsPath,inspectWindowsRuntimePublisher}=require('./pipeline-windows-runtime-publisher.cjs');
const schema=require('./pipeline-windows-listener-handoff.schema.json');
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const original=Object.freeze({deviceId:'ecc0ab8810cb1ebf',physicalHost:'allens-windows.tailnet.ts.net',physicalHardwareId:'89a8789a-a446-7914-ad3d-d843ae4e4089',runtimeSid:'S-1-5-21-1778931381-4266543411-850914771-1001'});
const tasks={build:'Aglit-Pipeline-Windows-Build',commands:'Aglit-Pipeline-Windows-Commands'};
let acknowledged=null;
function validate(value,rule){
 if(rule.const!==undefined&&value!==rule.const||rule.enum&&!rule.enum.includes(value))throw Error('Invalid Windows handoff constant');
 const type=value===null?'null':Array.isArray(value)?'array':Number.isSafeInteger(value)?'integer':typeof value;
 if(rule.type&&!(Array.isArray(rule.type)?rule.type:[rule.type]).includes(type))throw Error('Invalid Windows handoff type');
 if(type==='integer'&&(rule.minimum!==undefined&&value<rule.minimum||rule.maximum!==undefined&&value>rule.maximum))throw Error('Invalid Windows handoff integer');
 if(type==='string'&&(rule.pattern&&!new RegExp(rule.pattern).test(value)||rule.maxLength&&value.length>rule.maxLength||rule.minLength&&value.length<rule.minLength))throw Error('Invalid Windows handoff string');
 if(type==='array'){if(value.length<(rule.minItems??0)||value.length>(rule.maxItems??Infinity))throw Error('Invalid Windows handoff collection');for(const item of value)validate(item,rule.items);}
 if(type==='object'){if((rule.required||[]).some(k=>!Object.hasOwn(value,k))||Object.keys(value).some(k=>!Object.hasOwn(rule.properties,k)))throw Error('Unknown Windows handoff input');for(const[k,v]of Object.entries(value))validate(v,rule.properties[k]);}
}
function closed(v,keys){if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join(',')!==[...keys].sort().join(','))throw Error('Closed Windows listener input required');}
function nativeOnly(){if(process.platform!=='win32'||process.arch!=='x64')throw Error('Original native Windows listener required');}
function dispose(rows){for(const r of rows){r.bytes.fill(0);fs.closeSync(r.fd);}}
function parseHandoff(bytes){
 const h=JSON.parse(bytes);validate(h,schema);const p=h.plan;
 if(sha(Buffer.from(JSON.stringify(p)))!==h.planDigest||p.taskName!==tasks[p.listenerKind]||p.initialCommandListener&&p.listenerKind!=='commands')throw Error('Original Windows handoff scope changed');
 for(const k of ['configurationPath','nodeExecutable','sourceRoot','newScript'])windowsPath(p[k]);
 if(p.newScript!==path.win32.join(p.sourceRoot,'scripts','deploy','pipeline-runner.cjs')||p.preparedAt>Date.now()+5000||h.phase!=='verified'&&Date.now()-p.preparedAt>86400000)throw Error('Original Windows handoff source/freshness changed');
 for(const k of ['oldPid','oldBirthDigest','oldScript','oldScriptSha256','taskXmlSha256'])if(p.initialCommandListener?p[k]!==null:p[k]===null)throw Error('Initial Windows command listener shape changed');
 if(p.oldScript!==null)windowsPath(p.oldScript);
 if(p.credentials.map(c=>c.role).join(',')!=='build,commands,ingress'||new Set(p.credentials.map(c=>c.file.toLowerCase())).size!==3)throw Error('Original Windows listener credential roles changed');
 p.credentials.forEach(c=>windowsPath(c.file));return h;
}
function expectedFile(config,p){windowsPath(config.stateDirectory);return path.win32.join(config.stateDirectory,'windows-listener-handoffs',p.jobId+'-'+p.listenerKind+'.json');}
async function heldPrivate(files,fn,configurationPath=null){const rows=[];try{for(const file of files)rows.push(readHeld(file,65536));await admitWindowsFiles(rows,{configurationPath});const value=await fn(rows);for(const r of rows)r.assert();return value;}finally{dispose(rows);}}
function cleanEnv(){const env={SystemRoot:'C:\\Windows',WINDIR:'C:\\Windows',PATH:'C:\\Windows\\System32',PSModulePath:'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules'};for(const name of ['TEMP','TMP'])if(process.env[name])env[name]=windowsPath(process.env[name]);return env;}
async function sourceIdentity(config,p){
 const marker=path.win32.join(path.win32.dirname(p.sourceRoot),'source-owner.json');
 return heldPrivate([marker],async rows=>{
  const input={config,sourceRoot:p.sourceRoot,source:p.source,owner:JSON.parse(rows[0].bytes)};
  const program=`'use strict';const {execFileSync}=require('node:child_process'),m=require(${JSON.stringify(path.join(__dirname,'pipeline-source-owner.cjs'))});let s='';process.stdin.on('data',b=>{s+=b;if(s.length>65536)process.exit(1)});process.stdin.on('end',()=>{try{const r=JSON.parse(s);if(!m.sourceOwnerMatches(r.config,r.sourceRoot,r.owner))throw 0;const g=a=>execFileSync('C:\\\\Program Files\\\\Git\\\\cmd\\\\git.exe',['-c','core.hooksPath=NUL','--no-optional-locks','-C',r.sourceRoot,...a],{encoding:'utf8',timeout:5000,stdio:['ignore','pipe','ignore']}).trim();if(g(['rev-parse','HEAD'])!==r.source||g(['status','--porcelain','--untracked-files=all']))throw 0;const tree=g(['rev-parse','HEAD^{tree}']);if(!/^[a-f0-9]{40}$/.test(tree))throw 0;process.stdout.write(tree);}catch{process.stderr.write('Original Windows source custody unavailable');process.exitCode=1;}});`;
  // source-owner uses the original installed Git, whose canonical directory is
  // the existing Windows build prerequisite; no hook/config/source mutation.
  const env=cleanEnv();env.PATH='C:\\Program Files\\Git\\cmd;'+env.PATH;
  return boundedChild(process.execPath,['-e',program],{input:JSON.stringify(input),env,timeout:170000,maximum:128});
 });
}
async function nativeSnapshot(p,{successor=false,requireIdle=false,inspectionEnginePid=null}={}){
 nativeOnly();const script=successor?p.newScript:p.oldScript,rows=[];
 try{
  const probe=readHeld(path.join(__dirname,'pipeline-windows-listener-native.ps1'),1048576);rows.push(probe);
  if(script!==null){rows.push(readHeld(script,1048576));if(rows[1].digest!==(successor?p.newScriptSha256:p.oldScriptSha256))throw Error('Frozen Windows listener script changed');}await admitWindowsFiles(rows,{privateFiles:false});
  await admitWindowsExecutable(p.nodeExecutable,p.nodeSha256);
  const request={requesterPid:process.pid,targetPid:successor?process.pid:p.oldPid,listenerKind:p.listenerKind,taskXmlSha256:successor?p.nextTaskXmlSha256:p.taskXmlSha256,nodeExecutable:p.nodeExecutable,nodeSha256:p.nodeSha256,script:script??p.newScript,scriptSha256:successor||script===null?p.newScriptSha256:p.oldScriptSha256,requireIdle,...(inspectionEnginePid!==null?{inspectionEnginePid}:{})};
  // Keep the exact canonical program under a native no-write/delete handle
  // throughout invocation, without encoding its full body into the command line.
  const fileLiteral=probe.file.replaceAll("'","''"),launcher=`$ErrorActionPreference='Stop';$file='${fileLiteral}';$held=[IO.File]::Open($file,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read);try{if($held.Length-lt1-or$held.Length-gt1048576){throw 'Bounded native listener source required'};$digest=[Security.Cryptography.SHA256]::Create();try{$actual=([BitConverter]::ToString($digest.ComputeHash($held))).Replace('-','').ToLowerInvariant()}finally{$digest.Dispose()};if($actual-cne'${probe.digest}'){throw 'Exact held native listener source required'};& $file}finally{$held.Dispose()};if($LASTEXITCODE-eq75){exit 75}`;
  const deadline=Date.now()+90000;let output;
  while(true){
   for(const row of rows)row.assert();
   try{output=await boundedChild('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(launcher,'utf16le').toString('base64')],{input:JSON.stringify(request),env:cleanEnv(),timeout:Math.max(1,deadline-Date.now()),maximum:4096,...(requireIdle?{busyExitCode:75}:{})});break;}
   catch(error){if(!requireIdle||error.code!=='AGLIT_WINDOWS_CHILD_BUSY'||Date.now()+1000>=deadline)throw error;await new Promise(resolve=>setTimeout(resolve,1000));}
  }
  for(const row of rows)row.assert();const result=JSON.parse(output);
  if(p.initialCommandListener&&!successor){closed(result,['absent','physicalHardwareId','runtimeSid','checkedAt']);if(result.absent!==true||result.physicalHardwareId!==p.physicalHardwareId||result.runtimeSid!==p.runtimeSid||!Number.isSafeInteger(result.checkedAt)||Math.abs(Date.now()-result.checkedAt)>10000)throw Error('Initial command listener absence unconfirmed');return result;}
  if(result.stoppedOriginal===true){
   closed(result,['stoppedOriginal','oldPid','oldEnginePid','taskXmlSha256','taskDaclSha256','taskOwnerSid','nodeSha256','runtimeSid','physicalHardwareId','checkedAt']);
   if(inspectionEnginePid===null||successor||!requireIdle||result.oldPid!==p.oldPid||result.oldEnginePid!==inspectionEnginePid||result.taskXmlSha256!==p.taskXmlSha256||!/^[a-f0-9]{64}$/.test(result.taskDaclSha256)||!/^S-1-/.test(result.taskOwnerSid)||result.nodeSha256!==p.nodeSha256||result.runtimeSid!==p.runtimeSid||result.physicalHardwareId!==p.physicalHardwareId||!Number.isSafeInteger(result.checkedAt)||Math.abs(Date.now()-result.checkedAt)>10000)throw Error('Closed original Windows listener proof differs');return result;
  }
  closed(result,['pid','birthDigest','taskXmlSha256','nodeSha256','runtimeSid','physicalHardwareId','checkedAt']);
  if(result.pid!==request.targetPid||!/^[a-f0-9]{64}$/.test(result.birthDigest)||!successor&&result.birthDigest!==p.oldBirthDigest||result.taskXmlSha256!==request.taskXmlSha256||result.nodeSha256!==p.nodeSha256||result.runtimeSid!==p.runtimeSid||result.physicalHardwareId!==p.physicalHardwareId||!Number.isSafeInteger(result.checkedAt)||Math.abs(Date.now()-result.checkedAt)>10000)throw Error('Actual original Windows listener proof differs');return result;
 }finally{dispose(rows);}
}
async function bindProfile(h,{successor=false,requireIdle=false,inspectionEnginePid=null}={}){
 const p=h.plan,files=[p.configurationPath,...p.credentials.map(c=>c.file)];
 return heldPrivate(files,async rows=>{
  if(rows[0].digest!==p.configurationDigest||p.credentials.some((c,i)=>rows[i+1].digest!==c.sha256))throw Error('Original Windows profile bytes changed');
  const config=JSON.parse(rows[0].bytes);
  if(files.slice(1).some((f,i)=>f!==config[['buildCredentialPath','commandCredentialPath','ingressCredentialPath'][i]])||process.env.AGLIT_PIPELINE_RUNNER_CONFIG!==p.configurationPath||expectedFile(config,p)!==process.env.AGLIT_PIPELINE_WINDOWS_LISTENER_HANDOFF&&successor)throw Error('Original Windows profile/path changed');
  if(await sourceIdentity(config,p)!==p.sourceTree)throw Error('Original Windows source tree changed');
  const script=readHeld(p.newScript,1048576);try{
   await admitWindowsFiles([script],{privateFiles:false});if(script.digest!==p.newScriptSha256)throw Error('Original Windows successor source changed');
   const publisher=await inspectWindowsRuntimePublisher({configurationPath:p.configurationPath,configurationDigest:p.configurationDigest});if(publisher.proof.keyId!==p.publisherKeyId)throw Error('Original Windows publisher changed');
   await publisher.assertUnchanged();if(await sourceIdentity(config,p)!==p.sourceTree)throw Error('Original Windows source changed after publisher custody');
   script.assert();const snapshot=await nativeSnapshot(p,{successor,requireIdle,inspectionEnginePid});script.assert();for(const r of rows)r.assert();
   if(!Number.isSafeInteger(snapshot.checkedAt)||Math.abs(Date.now()-snapshot.checkedAt)>10000)throw Error('Actual Windows snapshot is no longer fresh');return{config,snapshot};
  }finally{dispose([script]);}
 },p.configurationPath);
}
async function operation(op,p){
 const configurationPath=p.configurationPath;
 const ready=op.action==='listener-ready',prepare=op.action==='listener-prepare';
 const keys=prepare?['action','jobId','listenerKind','planDigest','oldPid','profile',...(op.initialCommandListener===true?['initialCommandListener']:[])]:ready?['action','listenerKind','jobId','ticket','planDigest','source','pid','birthDigest']:['action','jobId','listenerKind','planDigest','ticket'];closed(op,keys);
 if(!['listener-prepare','listener-attempt','listener-status','listener-ready'].includes(op.action))throw Error('Unknown Windows listener operation');
 const files=[configurationPath];if(!ready)files.unshift(process.env.AGLIT_PIPELINE_RELEASE_AUTHORIZATION);
 return heldPrivate(files,async rows=>{
  let lease;const configuration=rows[ready?0:1];if(configuration.digest!==p.configurationDigest||op.jobId!==p.jobId)throw Error('Frozen Windows operation configuration/job changed');
  if(!ready){const authorization=JSON.parse(rows[0].bytes);closed(authorization,['jobId','lease','configPath']);
   if(authorization.jobId!==process.env.AGLIT_PIPELINE_RESOURCE_JOB_ID||authorization.jobId!==op.jobId||typeof authorization.lease!=='string'||!/^[A-Za-z0-9._-]{1,128}$/.test(authorization.lease)||authorization.configPath!==configurationPath)throw Error('Original Windows listener job authorization changed');lease=authorization.lease;}
  const config=JSON.parse(configuration.bytes),role=ready&&op.listenerKind==='commands'?'commandCredentialPath':'buildCredentialPath';
  return heldPrivate([config[role],config.ingressCredentialPath],async credentials=>{
   const expectedRole=role==='commandCredentialPath'?'commands':'build';for(const[entry,expected]of [[credentials[0],p.credentials.find(c=>c.role===expectedRole)],[credentials[1],p.credentials.find(c=>c.role==='ingress')]])if(!expected||entry.file!==expected.file||entry.digest!==expected.sha256)throw Error('Frozen Windows operation credential changed');
   const token=credentials[0].bytes.toString('utf8').trim(),ingress=credentials[1].bytes.toString('utf8').trim();if(!/^[\x21-\x7e]{16,8192}$/.test(token)||!/^[\x21-\x7e]{16,8192}$/.test(ingress))throw Error('Original Windows listener role credentials unavailable');
   let response;try{response=await fetch(require('./pipeline-runner-endpoint.cjs').pipelineRunnerEndpoint(config),{method:'POST',headers:{Authorization:'Bearer '+token,'x-aglit-pipeline-ingress':ingress,'Content-Type':'application/json'},body:JSON.stringify({...op,...(!ready?{lease}:{})}),redirect:'error',signal:AbortSignal.timeout(20000)});}catch{throw Error('Windows listener operation uncertain; inspect status, never replay');}
   if(!response.ok)throw Error('Windows listener operation denied or uncertain');const text=await boundedResponse(response,32768);return JSON.parse(text);
  });
 },configurationPath);
}
async function boundedResponse(response,maximum){const reader=response.body.getReader();let size=0;const chunks=[];try{while(true){const r=await reader.read();if(r.done)break;size+=r.value.length;if(size>maximum)throw Error('Windows listener response exceeds bound');chunks.push(r.value);}return Buffer.concat(chunks).toString('utf8');}finally{await reader.cancel().catch(()=>{});}}
function validateUpdate(result,p,states){const u=result?.listenerUpdate;if(u?.version!==3||u.source!==p.source||u.deviceId!==p.deviceId||u.physicalHost!==p.physicalHost||!states.includes(u.state)||!u.profile||Object.keys(u.profile).length!==4||Object.entries(profile(p)).some(([k,v])=>u.profile[k]!==v))throw Error('Original version3 Windows listener stage unconfirmed');return u;}
function profile(p){return{configurationDigest:p.configurationDigest,publisherKeyId:p.publisherKeyId,physicalHardwareId:p.physicalHardwareId,runtimeSid:p.runtimeSid};}
async function captureWindowsListenerProfile(input){
 closed(input,['configurationPath']);nativeOnly();return heldPrivate([input.configurationPath],async rows=>{
  const program=`$ErrorActionPreference='Stop';$env:PSModulePath='C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules';Import-Module 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules\\CimCmdlets\\CimCmdlets.psd1' -ErrorAction Stop;$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;if(@($r.PSObject.Properties).Count -ne 1 -or $r.requesterPid -isnot [int] -or $r.requesterPid -le 0){throw 'Closed native identity input required'};$self=Get-CimInstance -ClassName Win32_Process -Filter ('ProcessId='+$PID) -OperationTimeoutSec 5;$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;$hw=(Get-CimInstance -ClassName Win32_ComputerSystemProduct -OperationTimeoutSec 5).UUID.ToLowerInvariant();if($self.ParentProcessId -ne $r.requesterPid -or $sid -cne '${original.runtimeSid}' -or $hw -cne '${original.physicalHardwareId}'){throw 'Original native identity required'};@{physicalHardwareId=$hw;runtimeSid=$sid}|ConvertTo-Json -Compress`;
  const observed=JSON.parse(await boundedChild('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(program,'utf16le').toString('base64')],{input:JSON.stringify({requesterPid:process.pid}),env:cleanEnv(),timeout:15000,maximum:512}));
  closed(observed,['physicalHardwareId','runtimeSid']);if(observed.runtimeSid!==original.runtimeSid||observed.physicalHardwareId!==original.physicalHardwareId)throw Error('Original observed native identity required');
  const publisher=await inspectWindowsRuntimePublisher({configurationPath:input.configurationPath,configurationDigest:rows[0].digest});return Object.freeze({configurationDigest:rows[0].digest,publisherKeyId:publisher.proof.keyId,...observed,publisher:publisher.proof});
 },input.configurationPath);
}
async function prepareWindowsListenerHandoff(input){
 closed(input,['configurationPath','listenerKind','jobId','source','sourceRoot','nextTaskXmlSha256','oldPid','oldBirthDigest','oldScript','taskXmlSha256','nodeExecutable','nodeSha256','initialCommandListener']);nativeOnly();
 const rows=[];try{
  rows.push(readHeld(input.configurationPath,65536));await admitWindowsFiles(rows,{configurationPath:input.configurationPath});const config=JSON.parse(rows[0].bytes);
  const credentials=[];for(const[role,key]of [['build','buildCredentialPath'],['commands','commandCredentialPath'],['ingress','ingressCredentialPath']]){const r=readHeld(config[key],32768);rows.push(r);credentials.push({role,file:r.file,sha256:r.digest});}await admitWindowsFiles(rows,{configurationPath:input.configurationPath});
  const publisher=await inspectWindowsRuntimePublisher({configurationPath:input.configurationPath,configurationDigest:rows[0].digest});
  let oldScriptSha256=null;if(input.oldScript!==null){const old=readHeld(input.oldScript,1048576);try{await admitWindowsFiles([old],{privateFiles:false});oldScriptSha256=old.digest;}finally{dispose([old]);}}
  const newScript=path.win32.join(input.sourceRoot,'scripts','deploy','pipeline-runner.cjs'),script=readHeld(newScript,1048576);let scriptHash;try{await admitWindowsFiles([script],{privateFiles:false});scriptHash=script.digest;}finally{dispose([script]);}
  const p={version:1,kind:'aglit-private-windows-listener-handoff-v1',...original,listenerKind:input.listenerKind,jobId:input.jobId,source:input.source,sourceTree:'0'.repeat(40),configurationPath:input.configurationPath,configurationDigest:rows[0].digest,publisherKeyId:publisher.proof.keyId,credentials,oldPid:input.oldPid,oldBirthDigest:input.oldBirthDigest,oldScript:input.oldScript,oldScriptSha256,nodeExecutable:input.nodeExecutable,nodeSha256:input.nodeSha256,sourceRoot:input.sourceRoot,newScript,newScriptSha256:scriptHash,taskName:tasks[input.listenerKind],taskXmlSha256:input.taskXmlSha256,nextTaskXmlSha256:input.nextTaskXmlSha256,initialCommandListener:input.initialCommandListener,preparedAt:Date.now()};
  // Closed validation precedes source/native/API effects; placeholder is a valid
  // tree only until the actual clean source read supplies its immutable value.
  validate(p,schema.properties.plan);p.sourceTree=await sourceIdentity(config,p);const h={plan:p,planDigest:sha(Buffer.from(JSON.stringify(p))),ticket:'00000000-0000-0000-0000-000000000000',phase:'prepared'};parseHandoff(Buffer.from(JSON.stringify(h)));
  const {snapshot}=await bindProfile(h,{requireIdle:true});if(!p.initialCommandListener&&snapshot.birthDigest!==p.oldBirthDigest)throw Error('Original Windows listener occurrence changed');
  const result=await operation({action:'listener-prepare',jobId:p.jobId,listenerKind:p.listenerKind,planDigest:h.planDigest,oldPid:p.oldPid,profile:profile(p),...(p.initialCommandListener?{initialCommandListener:true}:{})},p);
  const u=validateUpdate(result,p,[p.listenerKind==='build'?'staging-build':'staging']);if((p.listenerKind==='build'?u.buildOldPid:u.oldPid)!==p.oldPid||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(result.ticket))throw Error('Original predecessor/private Windows stage ticket unconfirmed');h.ticket=result.ticket;await publisher.assertUnchanged();for(const row of rows)row.assert();return Object.freeze({handoff:h,file:expectedFile(config,p)});
 }finally{dispose(rows);}
}
async function attemptWindowsListenerHandoff(bytes){const h=parseHandoff(bytes);if(h.phase!=='prepared')throw Error('Prepared Windows handoff required');await bindProfile(h,{requireIdle:true});const result=await operation({action:'listener-attempt',jobId:h.plan.jobId,listenerKind:h.plan.listenerKind,planDigest:h.planDigest,ticket:h.ticket},h.plan);validateUpdate(result,h.plan,[h.plan.listenerKind==='build'?'handoff-build':'handoff']);return{...h,phase:'attempted'};}
async function windowsListenerHandoffStatus(bytes){const h=parseHandoff(bytes);return operation({action:'listener-status',jobId:h.plan.jobId,listenerKind:h.plan.listenerKind,planDigest:h.planDigest,ticket:h.ticket},h.plan);}
async function verifyWindowsInspectorProfile({root,config,configPath}){
 nativeOnly();windowsPath(root);windowsPath(configPath);
 if(root!==path.resolve(__dirname,'../..')||process.env.AGLIT_PIPELINE_RUNNER_CONFIG!==configPath)throw Error('Original selected Windows inspector source required');
 return heldPrivate([configPath],async rows=>{
  const actual=JSON.parse(rows[0].bytes);if(actual.repo!==config.repo||actual.stateDirectory!==config.stateDirectory)throw Error('Original Windows inspector configuration differs');
  const profile=await captureWindowsListenerProfile({configurationPath:configPath});
  if(profile.configurationDigest!==rows[0].digest)throw Error('Original Windows inspector profile changed');
  const publisher=await inspectWindowsRuntimePublisher({configurationPath:configPath,configurationDigest:rows[0].digest});
  return heldPrivate([actual.buildCredentialPath,actual.commandCredentialPath,actual.ingressCredentialPath],async()=>{
   const program=`'use strict';let s='';process.stdin.on('data',b=>{s+=b;if(s.length>8192)process.exit(1)});process.stdin.on('end',()=>{try{const r=JSON.parse(s);process.stdout.write(require('node:child_process').execFileSync('C:\\\\Program Files\\\\Git\\\\cmd\\\\git.exe',['-c','core.hooksPath=NUL','--no-optional-locks','-C',r.root,'rev-parse','HEAD'],{encoding:'utf8',timeout:5000,stdio:['ignore','pipe','ignore']}).trim());}catch{process.exitCode=1;}});`;
   const source=await boundedChild(process.execPath,['-e',program],{input:JSON.stringify({root}),env:cleanEnv(),timeout:15000,maximum:64});
   if(!/^[a-f0-9]{40}$/.test(source))throw Error('Reviewed Windows inspector commit required');
   await sourceIdentity(actual,{sourceRoot:root,source});await publisher.assertUnchanged();rows[0].assert();return source;
  });
 },configPath);
}
// Original-pair owner plans predate their command-stage metadata boundary. Such
// metadata is not an ACK: admit it only against the frozen private plan and the
// actual verified predecessor, with both original listeners still live/idle.
async function inspectPlannedOriginalWindowsPair({config,configPath,job,authorize,started}){
 const root=path.resolve(__dirname,'../..'),directory=path.win32.join(config.stateDirectory,'windows-listener-handoffs'),operation=path.win32.join(config.stateDirectory,'windows-listener-operations',job.targetJobId),planFile=path.win32.join(operation,'original-custody-plan.json');
 return heldPrivate([planFile],async planRows=>{
  const plan=JSON.parse(planRows[0].bytes);
  closed(plan,['version','kind','jobId','source','predecessorJobId','sourceRoot','configPath','configurationDigest','nodeExecutable','nodeSha256','newScript','newScriptSha256','oldScript','oldScriptSha256','profile','createdAt','listeners']);
  closed(plan.profile,['configurationDigest','publisherKeyId','physicalHardwareId','runtimeSid']);
  if(plan.version!==1||plan.kind!=='aglit-original-windows-listener-review-plan-v1'||plan.jobId!==job.targetJobId||plan.configPath!==configPath||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(plan.predecessorJobId)||plan.predecessorJobId===plan.jobId||!Array.isArray(plan.listeners)||plan.listeners.map(x=>x.kind).join(',')!=='build,commands')throw Error('Exact retained original-pair plan required');
  const nextCommand=path.win32.join(operation,'commands-next-task.json'),hasNextCommand=fs.existsSync(nextCommand);
  const files=[path.win32.join(directory,job.targetJobId+'-build.json'),configPath,path.win32.join(operation,'original-build-task.json'),path.win32.join(operation,'bootstrap-original-task.json'),path.win32.join(operation,'build-next-task.json'),path.win32.join(operation,'original-commands-task.json'),path.win32.join(directory,plan.predecessorJobId+'-commands.json'),path.win32.join(config.stateDirectory,'windows-listener-operations',plan.predecessorJobId,'commands-verified.json'),path.win32.join(operation,'native-owner-status.json'),...(hasNextCommand?[nextCommand]:[])];
  return heldPrivate(files,async rows=>{
   const handoff=parseHandoff(rows[0].bytes),p=handoff.plan,originalBuild=JSON.parse(rows[2].bytes),bootstrap=JSON.parse(rows[3].bytes),nextBuild=JSON.parse(rows[4].bytes),originalCommands=JSON.parse(rows[5].bytes),predecessor=parseHandoff(rows[6].bytes),receipt=JSON.parse(rows[7].bytes),owner=JSON.parse(rows[8].bytes),protectedConfig=JSON.parse(rows[1].bytes);
   if(handoff.phase!=='attempted'||p.listenerKind!=='build'||p.initialCommandListener||p.jobId!==job.targetJobId||p.configurationPath!==configPath||p.configurationDigest!==rows[1].digest||expectedFile(protectedConfig,p)!==files[0]||p.oldPid===process.pid||p.source===job.sha||!Number.isSafeInteger(plan.createdAt)||plan.createdAt>p.preparedAt)throw Error('Exact preserved original-pair build attempt required');
   for(const key of ['source','sourceRoot','configurationDigest','nodeExecutable','nodeSha256','newScript','newScriptSha256','oldScript','oldScriptSha256'])if(plan[key]!==p[key])throw Error('Original-pair plan/source binding changed');
   for(const[key,value]of Object.entries(profile(p)))if(plan.profile[key]!==value)throw Error('Original-pair publisher/profile changed');
   for(const entry of plan.listeners){
    closed(entry,['kind','name','oldXml','nextXml','state','enginePid','securityDescriptor','oldPid','oldBirthDigest','taskXmlSha256','nextTaskXmlSha256','nativeCheckedAt']);
    const originalTask=entry.kind==='build'?originalBuild:originalCommands;closed(originalTask,['xml','xmlSha256','dacl','daclSha256']);
    if(entry.name!==tasks[entry.kind]||entry.state!==4||!Number.isInteger(entry.enginePid)||entry.enginePid<2||!Number.isInteger(entry.oldPid)||entry.oldPid<2||entry.oldPid===process.pid||!/^[a-f0-9]{64}$/.test(entry.oldBirthDigest)||sha(Buffer.from(entry.oldXml))!==entry.taskXmlSha256||sha(Buffer.from(entry.nextXml))!==entry.nextTaskXmlSha256||entry.taskXmlSha256===entry.nextTaskXmlSha256||originalTask.xml!==entry.oldXml||originalTask.xmlSha256!==entry.taskXmlSha256||originalTask.dacl!==entry.securityDescriptor||originalTask.daclSha256!==sha(Buffer.from(entry.securityDescriptor)))throw Error('Original-pair frozen task metadata changed');
   }
   const [build,commands]=plan.listeners;closed(nextBuild,['xml','sha256']);
   if(p.oldPid!==build.oldPid||p.oldBirthDigest!==build.oldBirthDigest||p.taskXmlSha256!==build.taskXmlSha256||p.nextTaskXmlSha256!==build.nextTaskXmlSha256||nextBuild.xml!==build.nextXml||nextBuild.sha256!==build.nextTaskXmlSha256||bootstrap.bootstrapXml!==build.oldXml||bootstrap.originalXml!==build.oldXml||bootstrap.enginePid!==build.enginePid||bootstrap.actualPredecessor?.pid!==build.oldPid||bootstrap.actualPredecessor.birthDigest!==build.oldBirthDigest||bootstrap.actualPredecessor.taskXmlSha256!==build.taskXmlSha256)throw Error('Original-pair build checkpoint changed');
   if(hasNextCommand){const next=JSON.parse(rows[9].bytes);closed(next,['xml','sha256']);if(next.xml!==commands.nextXml||next.sha256!==commands.nextTaskXmlSha256)throw Error('Original planned command metadata differs');}
   const prior=predecessor.plan;closed(receipt,['jobId','source','kind','pid','birthDigest','taskXmlSha256','planDigest','serverUpdatedAt']);
   if(predecessor.phase!=='verified'||prior.listenerKind!=='commands'||prior.jobId!==plan.predecessorJobId||prior.configurationPath!==configPath||prior.configurationDigest!==p.configurationDigest||prior.publisherKeyId!==p.publisherKeyId||prior.physicalHardwareId!==p.physicalHardwareId||prior.runtimeSid!==p.runtimeSid||prior.nodeExecutable!==p.nodeExecutable||prior.nodeSha256!==p.nodeSha256||prior.newScript!==p.oldScript||prior.newScriptSha256!==p.oldScriptSha256||JSON.stringify(prior.credentials)!==JSON.stringify(p.credentials)||receipt.jobId!==prior.jobId||receipt.source!==prior.source||receipt.kind!=='commands'||receipt.planDigest!==predecessor.planDigest||receipt.pid!==commands.oldPid||receipt.birthDigest!==commands.oldBirthDigest||receipt.taskXmlSha256!==commands.taskXmlSha256||prior.nextTaskXmlSha256!==commands.taskXmlSha256)throw Error('Actual verified original command predecessor unavailable');
   if(owner.jobId!==p.jobId||owner.source!==p.source||owner.planSha256!==planRows[0].digest||owner.kind!=='build'||!Number.isInteger(owner.driverPid)||owner.driverPid<2||!Number.isSafeInteger(owner.lastConfirmedLeaseAt)||Date.now()-owner.lastConfirmedLeaseAt<90000)throw Error('Closed original-pair owner checkpoint required');
   const assertUnmutated=()=>{
    for(const leaf of ['build-adopted.json','build-verified.json','commands-adopted.json','commands-verified.json','resource-receipt.json','build-stopped-runner.lock','commands-stopped-runner.lock'])if(fs.existsSync(path.win32.join(operation,leaf)))throw Error('Original-pair adoption remains unresolved');
    if(fs.existsSync(path.win32.join(directory,job.targetJobId+'-commands.json'))||fs.existsSync(nextCommand)!==hasNextCommand)throw Error('Original-pair command stage changed');
    try{process.kill(owner.driverPid,0);throw Error('Original-pair owner PID still exists');}catch(error){if(error.code!=='ESRCH')throw error;}
    for(const row of [...planRows,...rows])row.assert();
   };
   const inspectorTree=await sourceIdentity(protectedConfig,{...p,sourceRoot:root,source:job.sha});
   const ancestryProgram=`'use strict';let s='';process.stdin.on('data',b=>{s+=b;if(s.length>16384)process.exit(1)});process.stdin.on('end',()=>{try{const r=JSON.parse(s);require('node:child_process').execFileSync('C:\\\\Program Files\\\\Git\\\\cmd\\\\git.exe',['-c','core.hooksPath=NUL','--no-optional-locks','-C',r.root,'merge-base','--is-ancestor',r.target,r.inspector],{timeout:5000,stdio:['ignore','ignore','ignore']});process.stdout.write('ancestor');}catch{process.exitCode=1;}});`;
   if(await boundedChild(process.execPath,['-e',ancestryProgram],{input:JSON.stringify({root,target:p.source,inspector:job.sha}),env:cleanEnv(),timeout:15000,maximum:16})!=='ancestor')throw Error('Original-pair inspector ancestry unavailable');
   const nativePairProgram=String.raw`$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$env:PSModulePath='C:\Windows\System32\WindowsPowerShell\v1.0\Modules'
Import-Module 'C:\Windows\System32\WindowsPowerShell\v1.0\Modules\CimCmdlets\CimCmdlets.psd1' -ErrorAction Stop
function Need([bool]$ok){if(-not$ok){throw 'Final original Windows pair proof unavailable'}}
function Hash([byte[]]$b){$h=[Security.Cryptography.SHA256]::Create();try{([BitConverter]::ToString($h.ComputeHash($b))).Replace('-','').ToLowerInvariant()}finally{$h.Dispose()}}
function Closed($v,[string[]]$keys){Need ($null-ne$v-and(@($v.PSObject.Properties.Name|Sort-Object)-join',')-ceq(@($keys|Sort-Object)-join','))}
$raw=[Console]::In.ReadToEnd();Need ($raw.Length-ge1-and$raw.Length-le32768);$r=$raw|ConvertFrom-Json
Closed $r @('requesterPid','nodeExecutable','nodeSha256','script','scriptSha256','newScript','entries')
Need ($r.requesterPid-is[int]-and$r.requesterPid-gt1-and$r.nodeExecutable-ceq'C:\Program Files\nodejs\node.exe'-and$r.nodeSha256-cmatch'^[a-f0-9]{64}$'-and$r.scriptSha256-cmatch'^[a-f0-9]{64}$')
foreach($key in @('script','newScript')){Need ($r.$key-is[string]-and$r.$key.Length-le4096-and$r.$key.StartsWith('C:\Users\shiki\.aglit-ai\pipeline\windows-listener-sources\',[StringComparison]::Ordinal)-and$r.$key.EndsWith('\source\scripts\deploy\pipeline-runner.cjs',[StringComparison]::Ordinal)-and$r.$key-notmatch'[\x00-\x1f\x7f"<>|?*]'-and[IO.Path]::GetFullPath($r.$key)-ceq$r.$key)}
Need ($r.script-cne$r.newScript-and@($r.entries).Count-eq2-and$r.entries[0].kind-ceq'build'-and$r.entries[1].kind-ceq'commands')
foreach($e in $r.entries){Closed $e @('kind','oldPid','oldBirthDigest','enginePid','taskXmlSha256','securityDescriptor');Need ($e.oldPid-is[int]-and$e.oldPid-gt1-and$e.enginePid-is[int]-and$e.enginePid-gt1-and$e.oldPid-ne$e.enginePid-and$e.oldPid-ne$r.requesterPid-and$e.oldBirthDigest-cmatch'^[a-f0-9]{64}$'-and$e.taskXmlSha256-cmatch'^[a-f0-9]{64}$'-and$e.securityDescriptor-is[string]-and$e.securityDescriptor.Length-ge1-and$e.securityDescriptor.Length-le8192)}
Need ($r.entries[0].oldPid-ne$r.entries[1].oldPid-and$r.entries[0].enginePid-ne$r.entries[1].enginePid)
$sid='S-1-5-21-1778931381-4266543411-850914771-1001';$hw='89a8789a-a446-7914-ad3d-d843ae4e4089'
Need ([Security.Principal.WindowsIdentity]::GetCurrent().User.Value-ceq$sid)
Need ((Get-CimInstance Win32_Process -Filter ('ProcessId='+$PID) -OperationTimeoutSec 5).ParentProcessId-eq$r.requesterPid)
Need ((Get-CimInstance Win32_ComputerSystemProduct -OperationTimeoutSec 5).UUID.ToLowerInvariant()-ceq$hw)
$childFilter='ParentProcessId='+$r.entries[0].oldPid+' OR ParentProcessId='+$r.entries[1].oldPid
function ChildFree([string]$stage){$children=@(Get-CimInstance Win32_Process -Filter $childFilter -OperationTimeoutSec 5);if($children.Count-gt0){foreach($e in $r.entries){$count=@($children|Where-Object{[int]$_.ParentProcessId-eq$e.oldPid}).Count;if($count-gt0){[Console]::Error.WriteLine('AGLIT_PAIR_BUSY='+$stage+':'+$e.kind+':'+$count)}};exit 75}}
# This fast exit never supplies a proof and never ignores or stops a child.
ChildFree 'early'
Add-Type -TypeDefinition @'
using System;using System.IO;using System.Text;using System.ComponentModel;using System.Runtime.InteropServices;using System.Security.Principal;using Microsoft.Win32.SafeHandles;
public sealed class AglitPairProcess:IDisposable {
 [DllImport("kernel32.dll",SetLastError=true)] static extern IntPtr OpenProcess(uint a,bool inherit,int pid);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool CloseHandle(IntPtr h);
 [DllImport("kernel32.dll",SetLastError=true,CharSet=CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr p,uint flags,StringBuilder text,ref int length);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetProcessTimes(IntPtr p,out long creation,out long exit,out long kernel,out long user);
 [DllImport("advapi32.dll",SetLastError=true)] static extern bool OpenProcessToken(IntPtr p,uint access,out IntPtr token);
 [DllImport("shell32.dll",SetLastError=true,CharSet=CharSet.Unicode)] static extern IntPtr CommandLineToArgvW(string value,out int count);
 [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr p);
 IntPtr handle;public readonly string Image,Sid,Birth;
 public AglitPairProcess(int pid){handle=OpenProcess(0x1000,false,pid);if(handle==IntPtr.Zero)throw new Win32Exception();try{int n=32768;var b=new StringBuilder(n);long c,e,k,u;IntPtr t;if(!QueryFullProcessImageName(handle,0,b,ref n)||!GetProcessTimes(handle,out c,out e,out k,out u)||e!=0||!OpenProcessToken(handle,8,out t))throw new Win32Exception();Image=b.ToString();Birth=c.ToString(System.Globalization.CultureInfo.InvariantCulture);try{Sid=new WindowsIdentity(t).User.Value;}finally{CloseHandle(t);}}catch{Dispose();throw;}}
 public static bool Closed(int pid){IntPtr p=OpenProcess(0x1000,false,pid);if(p==IntPtr.Zero){if(Marshal.GetLastWin32Error()!=87)throw new Win32Exception();return true;}try{long c,e,k,u;if(!GetProcessTimes(p,out c,out e,out k,out u))throw new Win32Exception();return e!=0;}finally{CloseHandle(p);}}
 public static string[] Args(string value){int n;IntPtr p=CommandLineToArgvW(value,out n);if(p==IntPtr.Zero||n<1||n>16)throw new InvalidOperationException();try{string[] a=new string[n];for(int i=0;i<n;i++)a[i]=Marshal.PtrToStringUni(Marshal.ReadIntPtr(p,i*IntPtr.Size));return a;}finally{LocalFree(p);}}
 public void Assert(){long c,e,k,u;if(handle==IntPtr.Zero||!GetProcessTimes(handle,out c,out e,out k,out u)||e!=0||c.ToString(System.Globalization.CultureInfo.InvariantCulture)!=Birth)throw new InvalidOperationException();}
 public void Dispose(){if(handle!=IntPtr.Zero){CloseHandle(handle);handle=IntPtr.Zero;}}
}
'@ -ErrorAction Stop
$handles=@();$streams=@();$targets=@{};$engines=@{}
try{
 # Keep selected executable/source handles closed to writes/deletes through the
 # final paired observation. Their hashes are part of the admitted private plan.
 foreach($item in @(@{file=$r.nodeExecutable;digest=$r.nodeSha256;maximum=134217728},@{file=$r.script;digest=$r.scriptSha256;maximum=1048576})){
  $stream=[IO.File]::Open($item.file,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read);$streams+=$stream;Need ($stream.Length-ge1-and$stream.Length-le$item.maximum);$h=[Security.Cryptography.SHA256]::Create();try{$digest=([BitConverter]::ToString($h.ComputeHash($stream))).Replace('-','').ToLowerInvariant()}finally{$h.Dispose()};Need ($digest-ceq$item.digest)
 }
 foreach($e in $r.entries){
  $target=New-Object AglitPairProcess -ArgumentList ([int]$e.oldPid);$handles+=$target;$targets[$e.kind]=$target
  $engine=New-Object AglitPairProcess -ArgumentList ([int]$e.enginePid);$handles+=$engine;$engines[$e.kind]=$engine
  Need ($target.Sid-ceq$sid-and$target.Image-ieq$r.nodeExecutable-and$engine.Sid-ceq$sid-and[long]$engine.Birth-le[long]$target.Birth-and(Hash ([Text.Encoding]::UTF8.GetBytes($target.Birth)))-ceq$e.oldBirthDigest)
  $proc=Get-CimInstance Win32_Process -Filter ('ProcessId='+$e.oldPid) -OperationTimeoutSec 5;Need ($null-ne$proc)
  $actualArgs=[AglitPairProcess]::Args($proc.CommandLine);$count=2;if($e.kind-ceq'build'){$count=3}
  Need ($actualArgs.Count-eq$count-and$actualArgs[0]-ieq$r.nodeExecutable-and$actualArgs[1]-ceq$r.script);if($count-eq3){Need ($actualArgs[2]-ceq'listen-builds')}
 }
 $service=New-Object -ComObject 'Schedule.Service';$service.Connect();$folder=$service.GetFolder('\')
 function TaskExact($e){
  $name='Aglit-Pipeline-Windows-Commands';if($e.kind-ceq'build'){$name='Aglit-Pipeline-Windows-Build'};$task=$folder.GetTask($name)
  Need ([int]$task.State-eq4-and$task.GetInstances(0).Count-eq1-and[int]$task.GetInstances(0).Item(1).EnginePID-eq$e.enginePid-and(Hash ([Text.Encoding]::UTF8.GetBytes([string]$task.Xml)))-ceq$e.taskXmlSha256-and[string]$task.GetSecurityDescriptor(7)-ceq$e.securityDescriptor)
  Need ($task.Definition.Principal.LogonType-eq3-and$task.Definition.Principal.RunLevel-eq0-and$task.Definition.Actions.Count-eq1-and$task.Definition.Actions.Item(1).Type-eq0)
  return $task
 }
 foreach($e in $r.entries){
  $task=TaskExact $e;$action=$task.Definition.Actions.Item(1);Need ($action.Path-ieq'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe'-or$action.Path-ieq$r.nodeExecutable)
  $expected=[AglitPairProcess]::Args(('"'+$action.Path+'" '+$action.Arguments));$seen=@{};$cursor=[int]$e.oldPid;$matched=$false;$actionMatched=$false
  for($i=0;$i-lt8-and$cursor-gt0;$i++){
   Need (-not$seen.ContainsKey($cursor));$seen[$cursor]=$true;$ancestor=Get-CimInstance Win32_Process -Filter ('ProcessId='+$cursor) -OperationTimeoutSec 5;Need ($null-ne$ancestor)
   if($cursor-eq$e.oldPid){$held=$targets[$e.kind]}elseif($cursor-eq$e.enginePid){$held=$engines[$e.kind]}else{$held=New-Object AglitPairProcess -ArgumentList $cursor;$handles+=$held}
   Need ($held.Sid-ceq$sid-and[long]$held.Birth-le[long]($targets[$e.kind].Birth));$held.Assert()
   if($held.Image-ieq$action.Path){$actual=[AglitPairProcess]::Args($ancestor.CommandLine);$same=$actual.Count-eq$expected.Count;for($j=0;$same-and$j-lt$actual.Count;$j++){if($j-eq0){$same=$actual[$j]-ieq$expected[$j]}else{$same=$actual[$j]-ceq$expected[$j]}};if($same){$actionMatched=$true}}
   if($cursor-eq$e.enginePid){$matched=$true;break};$cursor=[int]$ancestor.ParentProcessId
  }
  Need ($matched-and$actionMatched)
 }
 # Both original process and engine occurrences remain held during the whole
 # final task/security/source/absence check, not just during each sequential probe.
 foreach($h in $handles){$h.Assert()};foreach($e in $r.entries){$null=TaskExact $e}
 $nodes=@(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -OperationTimeoutSec 5);Need ($nodes.Count-le64)
 Need (@($nodes|Where-Object{([string]$_.CommandLine).IndexOf([string]$r.newScript,[StringComparison]::OrdinalIgnoreCase)-ge0}).Count-eq0)
 # This single final native query covers BOTH listener roots. No source, lease,
 # ancestry or authorization await follows this successful paired observation.
 ChildFree 'final'
 foreach($h in $handles){$h.Assert()}
 $checkedAt=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds();$occurrences=@()
 foreach($e in $r.entries){$occurrences+=@{kind=$e.kind;pid=[int]$e.oldPid;birthDigest=(Hash ([Text.Encoding]::UTF8.GetBytes($targets[$e.kind].Birth)));enginePid=[int]$e.enginePid;engineBirthDigest=(Hash ([Text.Encoding]::UTF8.GetBytes($engines[$e.kind].Birth)));taskXmlSha256=$e.taskXmlSha256;taskDaclSha256=(Hash ([Text.Encoding]::UTF8.GetBytes($e.securityDescriptor)))}}
 @{originalPair=$true;noSuccessor=$true;ownedWorkIdle=$true;physicalHardwareId=$hw;runtimeSid=$sid;nodeSha256=$r.nodeSha256;scriptSha256=$r.scriptSha256;listeners=$occurrences;checkedAt=$checkedAt}|ConvertTo-Json -Depth 5 -Compress
}finally{foreach($h in $handles){$h.Dispose()};foreach($s in $streams){$s.Dispose()}}
`;
   const finalPair=async()=>{
    const request={requesterPid:process.pid,nodeExecutable:p.nodeExecutable,nodeSha256:p.nodeSha256,script:p.oldScript,scriptSha256:p.oldScriptSha256,newScript:p.newScript,entries:plan.listeners.map(({kind,oldPid,oldBirthDigest,enginePid,taskXmlSha256,securityDescriptor})=>({kind,oldPid,oldBirthDigest,enginePid,taskXmlSha256,securityDescriptor}))},deadline=Date.now()+90000;
    let actual;while(true){try{actual=JSON.parse(await boundedChild('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(nativePairProgram,'utf16le').toString('base64')],{input:JSON.stringify(request),env:cleanEnv(),timeout:Math.max(1,deadline-Date.now()),maximum:4096,busyExitCode:75}));break;}catch(error){if(error.code!=='AGLIT_WINDOWS_CHILD_BUSY'||Date.now()+1000>=deadline)throw error;await new Promise(resolve=>setTimeout(resolve,1000));}}
    closed(actual,['originalPair','noSuccessor','ownedWorkIdle','physicalHardwareId','runtimeSid','nodeSha256','scriptSha256','listeners','checkedAt']);
    if(actual.originalPair!==true||actual.noSuccessor!==true||actual.ownedWorkIdle!==true||actual.physicalHardwareId!==p.physicalHardwareId||actual.runtimeSid!==p.runtimeSid||actual.nodeSha256!==p.nodeSha256||actual.scriptSha256!==p.oldScriptSha256||!Number.isSafeInteger(actual.checkedAt)||Math.abs(Date.now()-actual.checkedAt)>5000||!Array.isArray(actual.listeners)||actual.listeners.length!==2)throw Error('Fresh final original-pair proof unavailable');
    for(let i=0;i<2;i++){const a=actual.listeners[i],e=plan.listeners[i];closed(a,['kind','pid','birthDigest','enginePid','engineBirthDigest','taskXmlSha256','taskDaclSha256']);if(a.kind!==e.kind||a.pid!==e.oldPid||a.birthDigest!==e.oldBirthDigest||a.enginePid!==e.enginePid||!/^[a-f0-9]{64}$/.test(a.engineBirthDigest)||a.taskXmlSha256!==e.taskXmlSha256||a.taskDaclSha256!==sha(Buffer.from(e.securityDescriptor)))throw Error('Final paired original occurrence changed');}
    return actual;
   };
   const assertActual=async()=>{
    // Intermediate observations prove profile/source/build identity only. The
    // final held-both-occurrences gate alone supplies the paired idle proof.
    assertUnmutated();const {snapshot}=await bindProfile(handoff);if(snapshot.stoppedOriginal||snapshot.pid!==build.oldPid||snapshot.birthDigest!==build.oldBirthDigest)throw Error('Original build occurrence is no longer live');
    assertUnmutated();
   };
   await assertActual();await authorize();await assertActual();
   if(await sourceIdentity(protectedConfig,{...p,sourceRoot:root,source:job.sha})!==inspectorTree)throw Error('Original-pair inspection source changed');assertUnmutated();
   // Every asynchronous source/profile/ancestry/authorization check precedes
   // this final held-both-occurrences observation. Only synchronous unchanged
   // input/freshness checks and receipt construction may follow it.
   const final=await finalPair();assertUnmutated();
   if(process.hrtime.bigint()-started>110000000000n||Math.abs(Date.now()-final.checkedAt)>5000)throw Error('Final original-pair inspection window expired');
   return{kind:'aglit-listener-handoff-unmutated-v1',targetJobId:job.targetJobId,targetUpdatedAt:job.expectedUpdatedAt,source:p.source,listenerKind:'build',planDigest:handoff.planDigest,ticketSha256:sha(Buffer.from(handoff.ticket)),oldPid:p.oldPid,oldBirthDigest:p.oldBirthDigest,selectorSha256:p.taskXmlSha256,configurationSha256:p.configurationDigest,newScriptSha256:p.newScriptSha256,originalSelectorUnchanged:true,originalListenerLive:true,noSuccessor:true,ownedWorkIdle:true,checkedAt:final.checkedAt};
  },configPath);
 });
}

// Reconcile only a provably unmutated attempted BUILD stage. No selector,
// process, ticket, source, credential or configuration is changed here.
async function inspectUnmutatedWindowsListenerHandoff({config,configPath,job,authorize}){
 nativeOnly();const started=process.hrtime.bigint(),inspectorRoot=path.resolve(__dirname,'../..');
 if(job.listenerInspectionOnly!==true||job.listenerUpdateOnly===true||job.listenerPlatform!=='win'||job.action!=='reconcile'||job.reconciliationTargetAction!=='resource-release'||job.flowId!=='public-api'||job.resourceId!=='public-worker'||job.channel!=='production'||!Array.isArray(job.deviceIds)||job.deviceIds.length||!/^[a-f0-9]{40}$/.test(job.sha)||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(job.targetJobId)||job.id===job.targetJobId||!Number.isSafeInteger(job.expectedUpdatedAt)||job.expectedUpdatedAt<1)throw Error('Exact native Windows listener inspection required');
 await authorize();
 const directory=path.win32.join(config.stateDirectory,'windows-listener-handoffs'),operation=path.win32.join(config.stateDirectory,'windows-listener-operations',job.targetJobId),file=path.win32.join(directory,job.targetJobId+'-build.json');
 if(fs.existsSync(path.win32.join(operation,'original-custody-plan.json')))return inspectPlannedOriginalWindowsPair({config,configPath,job,authorize,started});
 const files=[file,configPath,path.win32.join(operation,'original-build-task.json'),path.win32.join(operation,'bootstrap-original-task.json'),path.win32.join(operation,'build-next-task.json')];
 return heldPrivate(files,async rows=>{
  const handoff=parseHandoff(rows[0].bytes),p=handoff.plan,originalTask=JSON.parse(rows[2].bytes),bootstrap=JSON.parse(rows[3].bytes),next=JSON.parse(rows[4].bytes),protectedConfig=JSON.parse(rows[1].bytes);
  if(handoff.phase!=='attempted'||p.listenerKind!=='build'||p.initialCommandListener||p.jobId!==job.targetJobId||p.configurationPath!==configPath||p.configurationDigest!==rows[1].digest||expectedFile(protectedConfig,p)!==file||p.oldPid===process.pid||p.source===job.sha||sha(Buffer.from(bootstrap.bootstrapXml))!==p.taskXmlSha256||bootstrap.originalXml!==originalTask.xml||sha(Buffer.from(originalTask.xml))!==originalTask.xmlSha256||sha(Buffer.from(originalTask.dacl))!==originalTask.daclSha256||bootstrap.actualPredecessor?.pid!==p.oldPid||bootstrap.actualPredecessor.birthDigest!==p.oldBirthDigest||bootstrap.actualPredecessor.taskXmlSha256!==p.taskXmlSha256||next.sha256!==p.nextTaskXmlSha256||sha(Buffer.from(next.xml))!==p.nextTaskXmlSha256||next.sha256===p.taskXmlSha256)throw Error('Exact preserved original Windows attempt required');
  closed(next,['xml','sha256']);if(!Number.isSafeInteger(bootstrap.enginePid)||bootstrap.enginePid<2||bootstrap.enginePid===p.oldPid)throw Error('Original Windows task engine binding unavailable');
  const inspectorTree=await sourceIdentity(protectedConfig,{...p,sourceRoot:inspectorRoot,source:job.sha});
  const ancestryProgram=`'use strict';let s='';process.stdin.on('data',b=>{s+=b;if(s.length>16384)process.exit(1)});process.stdin.on('end',()=>{try{const r=JSON.parse(s);require('node:child_process').execFileSync('C:\\\\Program Files\\\\Git\\\\cmd\\\\git.exe',['-c','core.hooksPath=NUL','--no-optional-locks','-C',r.root,'merge-base','--is-ancestor',r.target,r.inspector],{timeout:5000,stdio:['ignore','ignore','ignore']});process.stdout.write('ancestor');}catch{process.exitCode=1;}});`;
  if(await boundedChild(process.execPath,['-e',ancestryProgram],{input:JSON.stringify({root:inspectorRoot,target:p.source,inspector:job.sha}),env:cleanEnv(),timeout:15000,maximum:16})!=='ancestor')throw Error('Original Windows inspector ancestry unavailable');
  const assertNoAdoption=()=>{
   for(const leaf of ['build-adopted.json','build-verified.json','commands-next-task.json','commands-adopted.json','commands-verified.json','resource-receipt.json'])if(fs.existsSync(path.win32.join(operation,leaf)))throw Error('Original Windows adoption evidence remains unresolved');
   if(fs.existsSync(path.win32.join(directory,job.targetJobId+'-commands.json'))||fs.existsSync(path.win32.join(config.stateDirectory,'command-runner.lock')))throw Error('Original Windows command stage remains unresolved');
  };
  let stoppedOriginal=null;
  const noSuccessorProgram=`$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;Import-Module 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules\\CimCmdlets\\CimCmdlets.psd1' -ErrorAction Stop;$self=Get-CimInstance Win32_Process -Filter ('ProcessId='+$PID) -OperationTimeoutSec 5;if($self.ParentProcessId-ne$r.requesterPid-or[Security.Principal.WindowsIdentity]::GetCurrent().User.Value-cne'${original.runtimeSid}'-or(Get-CimInstance Win32_ComputerSystemProduct -OperationTimeoutSec 5).UUID.ToLowerInvariant()-cne'${original.physicalHardwareId}'){throw 'Original native Windows inspector identity required'};$nodes=@(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -OperationTimeoutSec 5);if($nodes.Count-gt64){throw 'Bounded native Windows listener occurrences required'};$matching=@($nodes|Where-Object{([string]$_.CommandLine).IndexOf([string]$r.script,[StringComparison]::OrdinalIgnoreCase)-ge0-or($r.stopped-and([string]$_.CommandLine).IndexOf([string]$r.oldScript,[StringComparison]::OrdinalIgnoreCase)-ge0)});if($matching.Count-ne$r.expectedCount-or($r.expectedCount-eq1-and[uint32]$matching[0].ProcessId-ne[uint32]$r.oldPid)){throw 'Original Windows successor absence unconfirmed'};@{noSuccessor=$true}|ConvertTo-Json -Compress`;
  const assertActual=async()=>{
   assertNoAdoption();const bound=await bindProfile(handoff,{requireIdle:true,inspectionEnginePid:bootstrap.enginePid});
   const stopped=bound.snapshot.stoppedOriginal===true;if(stoppedOriginal!==null&&stoppedOriginal!==stopped)throw Error('Original Windows task state changed during inspection');stoppedOriginal=stopped;
   if(stopped&&(bound.snapshot.taskDaclSha256!==originalTask.daclSha256||bound.snapshot.taskOwnerSid!==originalTask.ownerSid))throw Error('Original stopped Windows task security changed');
   const absent=await nativeSnapshot({...p,listenerKind:'commands',initialCommandListener:true,oldPid:null,oldBirthDigest:null,oldScript:null,oldScriptSha256:null,taskXmlSha256:null},{requireIdle:true});
   if(absent.absent!==true||(stopped?bound.snapshot.oldPid!==p.oldPid:bound.snapshot.pid!==p.oldPid||bound.snapshot.birthDigest!==p.oldBirthDigest))throw Error('Original Windows listener or command absence changed');
   const actual=JSON.parse(await boundedChild('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(noSuccessorProgram,'utf16le').toString('base64')],{input:JSON.stringify({requesterPid:process.pid,script:p.newScript,oldPid:p.oldPid,oldScript:p.oldScript,stopped,expectedCount:!stopped&&p.oldScript.toLowerCase()===p.newScript.toLowerCase()?1:0}),env:cleanEnv(),timeout:15000,maximum:128}));
   closed(actual,['noSuccessor']);if(actual.noSuccessor!==true)throw Error('Original Windows successor remains unresolved');
   const final=await nativeSnapshot(p,{requireIdle:true,inspectionEnginePid:bootstrap.enginePid});if((final.stoppedOriginal===true)!==stopped||stopped&&(final.taskDaclSha256!==originalTask.daclSha256||final.taskOwnerSid!==originalTask.ownerSid))throw Error('Original Windows final task state/security changed');for(const row of rows)row.assert();assertNoAdoption();
  };
  await assertActual();await authorize();await assertActual();
  if(await sourceIdentity(protectedConfig,{...p,sourceRoot:inspectorRoot,source:job.sha})!==inspectorTree)throw Error('Reviewed Windows inspector source changed');
  if(process.hrtime.bigint()-started>110000000000n)throw Error('Original Windows inspection exceeded its bounded proof window');
  return{kind:stoppedOriginal?'aglit-windows-listener-handoff-stopped-v1':'aglit-listener-handoff-unmutated-v1',targetJobId:job.targetJobId,targetUpdatedAt:job.expectedUpdatedAt,source:p.source,listenerKind:'build',planDigest:handoff.planDigest,ticketSha256:sha(Buffer.from(handoff.ticket)),oldPid:p.oldPid,oldBirthDigest:p.oldBirthDigest,selectorSha256:p.taskXmlSha256,configurationSha256:p.configurationDigest,newScriptSha256:p.newScriptSha256,originalSelectorUnchanged:true,originalListenerLive:!stoppedOriginal,...(stoppedOriginal?{originalListenerClosed:true,originalTaskStopped:true,originalEngineClosed:true,oldEnginePid:bootstrap.enginePid}:{}),noSuccessor:true,ownedWorkIdle:true,checkedAt:Date.now()};
 },configPath);
}
// The native owner must atomically persist each returned wrapper using existing
// protected writer BEFORE changing its actual task. This API never changes tasks.
async function acknowledgeWindowsListenerStartup(){
 nativeOnly();const file=process.env.AGLIT_PIPELINE_WINDOWS_LISTENER_HANDOFF;if(!file)return false;
 return heldPrivate([file],async rows=>{
  const h=parseHandoff(rows[0].bytes),p=h.plan;if(h.phase!=='attempted'||p.newScript!==process.argv[1]||p.newScript!==path.win32.join(__dirname,'pipeline-runner.cjs')||p.oldPid===process.pid)throw Error('Actual original Windows successor required');
  const {snapshot}=await bindProfile(h,{successor:true});
  const result=await operation({action:'listener-ready',listenerKind:p.listenerKind,jobId:p.jobId,ticket:h.ticket,planDigest:h.planDigest,source:p.source,pid:process.pid,birthDigest:snapshot.birthDigest},p);
  const u=validateUpdate(result,p,[p.listenerKind==='build'?'build-ready':'verified']);
  if((p.listenerKind==='build'?u.buildNewPid:u.newPid)!==process.pid||(p.listenerKind==='build'?u.buildBirthDigest:u.newBirthDigest)!==snapshot.birthDigest)throw Error('Actual Windows successor receipt unconfirmed');
  const after=await nativeSnapshot(p,{successor:true});if(after.birthDigest!==snapshot.birthDigest)throw Error('Actual Windows successor occurrence changed');
  rows[0].assert();acknowledged={file,planDigest:h.planDigest,pid:process.pid,birthDigest:snapshot.birthDigest,ticket:h.ticket};return{...h,phase:'verified'};
 });
}
// Bootstrap polling is filesystem-only: do not spawn native/Git children until
// BOTH protected wrappers show the same completed pair. Re-admit NTFS thereafter.
function windowsHandoffPairReady(){
 const file=process.env.AGLIT_PIPELINE_WINDOWS_LISTENER_HANDOFF;if(!file)return false;const rows=[];try{
  rows.push(readHeld(file,65536));const h=parseHandoff(rows[0].bytes),p=h.plan,config=readHeld(p.configurationPath,65536);rows.push(config);if(config.digest!==p.configurationDigest||expectedFile(JSON.parse(config.bytes),p)!==file)throw Error('Original Windows handoff location changed');
  if(h.phase!=='verified')return false;const sibling=path.win32.join(path.win32.dirname(file),p.jobId+'-'+(p.listenerKind==='build'?'commands':'build')+'.json');
  try{rows.push(readHeld(sibling,65536));}catch(error){if(error.code==='ENOENT')return false;throw error;}
  const other=parseHandoff(rows[2].bytes);if(other.phase!=='verified')return false;
  for(const k of ['jobId','source','sourceTree','deviceId','physicalHost','physicalHardwareId','runtimeSid','configurationPath','configurationDigest','publisherKeyId','nodeExecutable','nodeSha256','sourceRoot','newScript','newScriptSha256'])if(other.plan[k]!==p[k])throw Error('Original Windows listener pair differs');
  if(other.plan.listenerKind===p.listenerKind||JSON.stringify(other.plan.credentials)!==JSON.stringify(p.credentials))throw Error('Original Windows listener pair credential/scope differs');return true;
 }finally{dispose(rows);}
}
async function nativeWindowsDesktopQualification(channel,options){
 closed(options,['supportedVersion']);if(options.supportedVersion!==2||process.platform!=='win32'||process.arch!=='x64'||!['builds','commands'].includes(channel))return null;
 if(!acknowledged||acknowledged.pid!==process.pid||!windowsHandoffPairReady())return null;
 const file=process.env.AGLIT_PIPELINE_WINDOWS_LISTENER_HANDOFF;return heldPrivate([file],async rows=>{
  const h=parseHandoff(rows[0].bytes),p=h.plan,kind=channel==='builds'?'build':'commands';if(h.phase!=='verified'||p.listenerKind!==kind||acknowledged.file!==file||acknowledged.planDigest!==h.planDigest||acknowledged.ticket!==h.ticket)throw Error('Actual Windows acknowledged stage changed');
  const sibling=path.win32.join(path.win32.dirname(file),p.jobId+'-'+(kind==='build'?'commands':'build')+'.json');await heldPrivate([sibling],async siblingRows=>{const other=parseHandoff(siblingRows[0].bytes);if(other.phase!=='verified'||!windowsHandoffPairReady())throw Error('Actual Windows verified pair changed');});
  const {snapshot}=await bindProfile(h,{successor:true});if(snapshot.birthDigest!==acknowledged.birthDigest)throw Error('Later Windows process is unqualified');
  return{ticket:h.ticket,proof:{version:2,platform:'win',producer:'managed-shell-v1',jobId:p.jobId,source:p.source,configurationDigest:p.configurationDigest,planDigest:h.planDigest,pid:process.pid,birthDigest:snapshot.birthDigest,checkedAt:snapshot.checkedAt,...original,publisherKeyId:p.publisherKeyId}};
 });
}
module.exports={verifyWindowsInspectorProfile,inspectUnmutatedWindowsListenerHandoff,captureWindowsListenerProfile,prepareWindowsListenerHandoff,attemptWindowsListenerHandoff,windowsListenerHandoffStatus,acknowledgeWindowsListenerStartup,windowsHandoffPairReady,nativeWindowsDesktopQualification,parseHandoff};
